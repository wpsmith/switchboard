// The composer and its read-only states (prototype markers 15, 16; spec 6.5 "The composer" and "Images").
// It is built once per session and mode, so a redraw never wipes a half-typed reply or its images; a mode
// change (the machine dropping off and coming back) rebuilds it with the draft kept.
import type { ImageUpload, MachineId, MachineState, Resend, Session } from '../../shared/types';
import { esc } from '../format';
import { machineOf, navigate, online, snapshot, STATE_WORD } from '../router';
import { execute } from '../commands';
import { attachTypeahead } from './typeahead';

const CLIP = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M13.2 7.4l-5 5a3.2 3.2 0 0 1-4.6-4.6l5.4-5.4a2.1 2.1 0 0 1 3 3L6.6 10.8a1 1 0 0 1-1.4-1.4l4.8-4.8" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const HINT = 'Enter to send, Shift+Enter for a new line, @ for an agent, / for a skill or command';

let el: HTMLElement | null = null;
let state = { sessionId: '', replyTo: null as string | null, held: null as string | null, images: [] as ImageUpload[], draft: '' };
const current = () => snapshot().sessions.find((x) => x.id === state.sessionId);
// CoreApi.checkMachine comes with Task 29a; until it's on the contract, "Check again" isn't shown.
const checkMachine = (): ((m: MachineId) => Promise<MachineState>) | undefined =>
  (window.inbox as unknown as { checkMachine?: (m: MachineId) => Promise<MachineState> }).checkMachine;
// Only quoted when it has to be, so the usual folder stays readable.
const shellWord = (v: string): string => (/^[\w./~-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`);

export function renderComposer(root: HTMLElement, s: Session): void {
  const M = machineOf(s);
  const mode = !online(s) ? `offline-${M?.state}` : s.target.kind === 'none' ? 'none' : 'ok';
  const key = `${s.id}|${mode}`;
  if (root !== el || root.dataset.key !== key) {
    if (state.sessionId !== s.id) state = { sessionId: s.id, replyTo: null, held: null, images: [], draft: '' };
    el = root;
    root.dataset.key = key;
    const label = esc(M?.label ?? s.machine);
    root.innerHTML =
      mode === 'ok'
        ? `<div class="replying" hidden></div><div class="resends" role="status" hidden></div><div class="held" role="status" hidden></div>
       <div class="thumbs" hidden></div>
       <div class="mentions" id="cmentions" role="listbox" hidden></div><div class="sr" id="cment-live" role="status"></div>
       <form class="crow" id="cform"><button class="attach" type="button" aria-label="Attach image" title="Attach image">${CLIP}</button><input type="file" accept="image/*" multiple hidden>
       <textarea id="cin" autocomplete="off" aria-label="Message ${esc(s.name)}" aria-describedby="chint" rows="1"></textarea><button class="send" type="submit">Send</button></form>
       <div class="chint" id="chint">${HINT}</div>`
        : mode === 'none'
          ? `<div class="notice"><div class="readonly">Read-only. This session isn't running in tmux or herdr, so the app can't type into it. Restart it with your claude function to reply from here.</div>
       <div class="acts"><button class="chip" type="button" data-term="1">Show in terminal</button><button class="chip" type="button" data-resume="1">Copy resume command</button></div></div>`
          : `<div class="notice"><div class="readonly">${label} is ${M ? STATE_WORD[M.state] : 'unknown'}. You can read what came in before it went offline. Replies are off until it reconnects.</div>
       <div class="acts">${M?.state === 'signed-out' ? '<button class="chip pri" type="button" data-signin="1">Sign in to AWS</button>' : ''}${checkMachine() ? '<button class="chip" type="button" data-check="1">Check again</button>' : ''}</div>
       <div class="chk" role="status"></div></div>`;
    if (mode === 'ok') wire(root, s.id);
    else wireNotice(root, s);
  }
  paint(s);
}

function wire(root: HTMLElement, sessionId: string): void {
  const input = root.querySelector<HTMLTextAreaElement>('#cin')!, file = root.querySelector<HTMLInputElement>('input[type=file]')!;
  root.querySelector('#cform')!.addEventListener('submit', (e) => {
    e.preventDefault();
    void submit(sessionId, root);
  });
  // First: while its list is open, it takes ↑, ↓, Enter, Tab and Esc (marked handled).
  attachTypeahead(input, root.querySelector<HTMLElement>('#cmentions')!, root.querySelector<HTMLElement>('#cment-live')!, sessionId);
  // Ruling 28: Enter sends, Shift+Enter adds a line.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !e.defaultPrevented) {
      e.preventDefault();
      void submit(sessionId, root);
    }
  });
  input.value = state.draft;
  input.addEventListener('input', () => {
    state.draft = input.value;
    grow(input);
  });
  input.addEventListener('paste', (e) => {
    const files = images(e.clipboardData?.files);
    if (!files.length) return;
    if (!e.clipboardData?.types.includes('text/plain')) e.preventDefault(); // a screenshot has no text to paste
    void add(files);
  });
  // preventDefault on both, or Electron opens a dropped file in place of the app.
  root.addEventListener('dragover', (e) => e.preventDefault());
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    void add(images(e.dataTransfer?.files));
  });
  root.querySelector('.attach')!.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    void add(images(file.files));
    file.value = '';
  });
  root.querySelector('.thumbs')!.addEventListener('click', (e) => {
    const i = (e.target as Element).closest<HTMLElement>('[data-rm]')?.dataset.rm;
    if (i === undefined) return;
    state.images = state.images.filter((_, n) => n !== Number(i));
    const s = current();
    if (s) paint(s);
  });
  grow(input);
}

function wireNotice(root: HTMLElement, s: Session): void {
  const btn = (k: string) => root.querySelector<HTMLButtonElement>(`[data-${k}]`);
  btn('term')?.addEventListener('click', () => void execute('agent.showInTerminal', { id: s.id }));
  btn('resume')?.addEventListener('click', (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    void navigator.clipboard.writeText(`cd ${shellWord(s.cwd)} && claude --resume ${s.id}`).then(() => {
      b.textContent = 'Copied';
      setTimeout(() => (b.textContent = 'Copy resume command'), 2000);
    }, console.error);
  });
  btn('signin')?.addEventListener('click', () => navigate({ kind: 'signin', machine: s.machine }));
  btn('check')?.addEventListener('click', (e) => {
    const b = e.currentTarget as HTMLButtonElement, out = root.querySelector<HTMLElement>('.chk')!;
    b.disabled = true;
    out.textContent = '';
    checkMachine()!(s.machine)
      .then((st) => (out.textContent = st === 'connected' ? '' : `Still ${STATE_WORD[st]}`), (err: unknown) => (out.textContent = String(err)))
      .finally(() => (b.disabled = false));
  });
}

/** Grows with the text, wrapped lines included, until CSS max-height (8 lines) makes it scroll. */
function grow(input: HTMLTextAreaElement): void {
  input.style.height = 'auto';
  const cs = getComputedStyle(input);
  input.style.height = `${input.scrollHeight + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth)}px`;
}

const images = (files: FileList | null | undefined): File[] => [...(files ?? [])].filter((f) => f.type.startsWith('image/'));

async function add(files: File[]): Promise<void> {
  if (!files.length) return;
  const sessionId = state.sessionId;
  const read = await Promise.all(
    files.map(
      (f) =>
        new Promise<ImageUpload>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve({ name: f.name || 'image.png', mime: f.type, dataBase64: String(r.result).replace(/^data:[^,]*,/, '') });
          r.onerror = () => reject(r.error);
          r.readAsDataURL(f);
        })
    )
  );
  if (state.sessionId !== sessionId) return; // moved to another session meanwhile
  state.images = [...state.images, ...read]; // Core holds more than 5, or one of 10 MB or more, with the reason
  const s = current();
  if (s) paint(s);
}

async function submit(sessionId: string, root: HTMLElement): Promise<void> {
  const input = root.querySelector<HTMLTextAreaElement>('#cin')!, btn = root.querySelector<HTMLButtonElement>('.send')!;
  const text = input.value, imgs = state.images;
  if ((!text.trim() && !imgs.length) || btn.disabled) return;
  const askId = state.replyTo;
  btn.disabled = true;
  let held: string | null;
  try {
    const r = imgs.length
      ? await window.inbox.send(sessionId, text, askId ?? undefined, imgs)
      : askId
        ? await window.inbox.send(sessionId, text, askId)
        : await window.inbox.send(sessionId, text);
    // Held: the text stays, with the reason. Unless it waits to be resent (send.autoResend): then it's listed above the box.
    held = r.ok || r.resend ? null : r.detail;
  } catch (err) {
    held = String(err);
  }
  btn.disabled = false;
  if (state.sessionId !== sessionId || el !== root) return; // moved to another session meanwhile
  state.held = held;
  if (!held) {
    state.draft = '';
    const box = root.querySelector<HTMLTextAreaElement>('#cin'); // rebuilt meanwhile if the mode flickered
    if (box) {
      box.value = '';
      grow(box);
    }
    state.replyTo = null;
    state.images = state.images.filter((i) => !imgs.includes(i)); // keeps any added while it was sending
  }
  const s = current();
  if (s) paint(s);
}

function paint(s: Session): void {
  if (!el) return;
  const ask = state.replyTo ? snapshot().asks.find((a) => a.id === state.replyTo && a.state === 'open') : undefined;
  if (!ask) state.replyTo = null;
  const replying = el.querySelector<HTMLElement>('.replying'), held = el.querySelector<HTMLElement>('.held');
  const input = el.querySelector<HTMLTextAreaElement>('#cin'), thumbs = el.querySelector<HTMLElement>('.thumbs');
  if (!replying || !held || !input || !thumbs) return;
  replying.hidden = !ask;
  replying.innerHTML = ask ? `Replying to: <b>${esc(ask.question)}</b><button class="linkbtn" type="button" data-cancel="1">Cancel</button>` : '';
  held.hidden = !state.held;
  held.textContent = state.held ? `Not sent: ${state.held}` : '';
  paintResends(el.querySelector<HTMLElement>('.resends'), (snapshot().resends ?? []).filter((p) => p.sessionId === s.id));
  input.placeholder = ask ? 'Your answer…' : `Message ${s.name}…`;
  const shown = state.images.map((i) => `${i.name}|${i.dataBase64.length}`).join('/');
  if (thumbs.dataset.shown !== shown) {
    thumbs.dataset.shown = shown;
    thumbs.hidden = !state.images.length;
    thumbs.innerHTML = state.images
      .map((i, n) => `<span class="thumb"><img src="data:${esc(i.mime)};base64,${i.dataBase64}" alt="${esc(i.name)}"><button class="thumb-x" type="button" data-rm="${n}" aria-label="Remove ${esc(i.name)}">×</button></span>`)
      .join('');
  }
}

/** The session's held messages: waiting to be resent, or given up on with Send again. */
function paintResends(box: HTMLElement | null, list: Resend[]): void {
  if (!box) return;
  const shown = JSON.stringify(list);
  if (box.dataset.shown === shown) return; // a redraw mustn't eat a click
  box.dataset.shown = shown;
  box.hidden = !list.length;
  const act = (k: string, id: string, label: string, cls = 'linkbtn') => `<button class="${cls}" type="button" data-${k}="${esc(id)}">${label}</button>`;
  box.innerHTML = list
    .map((p) => {
      const what =
        p.state === 'waiting'
          ? `Not sent yet — will resend when Claude's input box is back (${p.tries + 1} of ${p.of})`
          : `Still not sent — ${p.detail.replace(/\.$/, '')}. Send again?`;
      const again = p.state === 'gave-up' ? act('again', p.id, 'Send again', 'chip pri') : '';
      return `<div class="resend" data-state="${p.state}"><span class="rtext">${esc(p.text)}</span><span class="why">${esc(what)}</span>${again}${act('edit', p.id, 'Edit')}${act('drop', p.id, 'Delete')}</div>`;
    })
    .join('');
}

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>('.compose .resends button');
  if (!b) return;
  b.disabled = true;
  const { again, edit, drop } = b.dataset;
  if (again) {
    void window.inbox.sendAgain(again).then((r) => showHeld(r.ok || r.resend ? null : r.detail), (err: unknown) => showHeld(String(err)));
  } else if (edit || drop) {
    void window.inbox.cancelResend((edit ?? drop)!).then((text) => {
      if (text === null) return; // being typed right now, or gone: it can't come back to be sent twice
      if (edit) {
        const input = el?.querySelector<HTMLTextAreaElement>('#cin');
        if (!input) return;
        input.value = state.draft = state.draft.trim() ? `${state.draft}\n${text}` : text;
        grow(input);
        input.focus();
      }
    });
  }
});

/** "Answer in thread": the composer replies to this ask until it's sent or cancelled. */
export function replyTo(askId: string): void {
  state.replyTo = askId;
  const s = current();
  if (s) paint(s);
  el?.querySelector<HTMLTextAreaElement>('#cin')?.focus();
}

/** Shows why a send was held (also used by quick answers). */
export function showHeld(detail: string | null): void {
  state.held = detail;
  const s = current();
  if (s) paint(s);
}

// A file dropped anywhere else would make Electron open it in place of the app.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

document.addEventListener('click', (e) => {
  if (!(e.target as Element).closest('.compose [data-cancel]')) return;
  state.replyTo = null;
  const s = current();
  if (s) paint(s);
});
