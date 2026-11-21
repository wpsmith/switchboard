// Settings → Ask detection, and the local model setup card (spec 6.4.1, Task G1). The view picks the provider and,
// for the local one, the model: what Ollama has, the recommended model, or any GGUF model on Hugging Face. The card
// shows on first launch and whenever the local model isn't ready, until "Not now"; the view keeps the same steps.
import type { HfModel, ModelSetup, OllamaState, Settings, Snapshot } from '../../shared/types';
import { defaultQuant, RECOMMENDED_MODEL, sameModel } from '../../shared/defaults';
import { esc } from '../format';
import { currentView, refresh, registerView, snapshot } from '../router';

const CHECK_MS = 5_000;
const STEP: Record<OllamaState, number> = { 'not-installed': 0, 'not-running': 1, 'no-model': 2, ready: 3 };
const PROVIDERS: [Settings['classifier']['provider'], string][] = [
  ['ollama', 'Local model (Ollama)'],
  ['bedrock', 'Amazon Bedrock'],
  ['gateway', 'Anthropic-compatible gateway'],
  ['anthropic', 'Anthropic API'],
  ['off', 'Off (rules only)']
];

// What the picker shows between Snapshots: the search, its results, and the result being chosen.
let search: { q: string; busy?: boolean; error?: string; results?: HfModel[] } = { q: '' };
let pick: { id: string; quants?: string[]; error?: string } | null = null;
let problem = ''; // the last button that failed, and why

const gb = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const fail = (e: unknown): void => {
  problem = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e);
  refresh();
};

/** The three steps, ticked in order; the current one says what to do. */
function steps(ms: ModelSetup, cfg: Settings['classifier']): string {
  const at = STEP[ms.state];
  const li = (i: number, title: string, body: string): string =>
    `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"${i === at ? ' aria-current="step"' : ''}>
      <span class="tick"${i < at ? ' role="img" aria-label="Done"' : ' aria-hidden="true"'}>${i < at ? '✓' : i + 1}</span>
      <div class="stepb"><b>${title}</b>${i === at ? body : ''}</div></li>`;
  return `<ol class="steps">${li(0, 'Install Ollama', `<span class="hint">Ollama runs models on this Mac. Nothing leaves it.</span><span class="line"><a href="https://ollama.com/download" data-ollama="download">Download Ollama</a></span>`)}${li(
    1,
    'Start Ollama',
    `<span class="hint">It's installed but not running.</span><span class="line"><button class="chip pri" data-ollama="app">Open Ollama</button></span>`
  )}${li(2, 'Add a model', picker(ms, cfg))}</ol>`;
}

/** The recommended model first, then what Ollama has, then a Hugging Face search; and a download in progress. */
function picker(ms: ModelSetup, cfg: Settings['classifier']): string {
  const busy = !!ms.pull && !ms.pull.error;
  const have = (n: string) => ms.models.some((m) => sameModel(m, n));
  const act = (n: string): string =>
    cfg.model && sameModel(cfg.model, n)
      ? `<span class="inuse">In use</span>`
      : have(n)
        ? `<button class="chip" data-use="${esc(n)}">Use</button>`
        : `<button class="chip pri" data-get="${esc(n)}" ${busy ? 'disabled' : ''}>Download</button>`;
  const row = (name: string, hint: string, end: string) => `<div class="mrow"><span class="mname">${esc(name)}</span>${hint ? `<span class="hint">${hint}</span>` : ''}<span class="mend">${end}</span></div>`;
  let h = row(RECOMMENDED_MODEL.model, `Recommended. ${esc(RECOMMENDED_MODEL.reason)}`, act(RECOMMENDED_MODEL.model));
  h += ms.models.filter((m) => !sameModel(m, RECOMMENDED_MODEL.model)).map((m) => row(m, 'On this Mac', act(m))).join('');
  h += `<form class="hfs" role="search"><input type="search" name="q" value="${esc(search.q)}" placeholder="Search Hugging Face for GGUF models" aria-label="Search Hugging Face for GGUF models"><button class="chip" ${search.busy ? 'disabled' : ''}>Search</button></form>`;
  if (search.error) h += `<div class="line" role="alert">Couldn't search Hugging Face: ${esc(search.error)}</div>`;
  if (search.results && !search.results.length) h += `<div class="line hint">No GGUF models match.</div>`;
  for (const m of search.results ?? []) {
    const open = pick?.id === m.id;
    let end = `<button class="chip" data-hf="${esc(m.id)}">Choose</button>`;
    if (open && pick?.error) end = `<span class="hint" role="alert">${esc(pick.error)}</span>`;
    else if (open && !pick?.quants) end = `<span class="hint">Reading files…</span>`;
    else if (open && pick?.quants?.length) {
      const q = defaultQuant(pick.quants);
      end = `<select data-quant aria-label="Quantization for ${esc(m.id)}">${pick.quants.map((x) => `<option ${x === q ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select><button class="chip pri" data-gethf="${esc(m.id)}" ${busy ? 'disabled' : ''}>Download</button>`;
    } else if (open) end = `<span class="hint">No GGUF files.</span>`;
    h += row(m.id, `${m.downloads.toLocaleString('en-US')} downloads`, end);
  }
  const p = ms.pull;
  if (p?.error) h += `<div class="pull" role="alert">Couldn't download ${esc(p.model)}: ${esc(p.error)} <button class="chip ghost" data-cancel="1">Dismiss</button></div>`;
  else if (p)
    h += `<div class="pull" role="status"><span>Downloading ${esc(p.model)}: ${p.total ? `${gb(p.done)} of ${gb(p.total)}` : 'starting…'}</span><progress max="${p.total || 1}" value="${p.done}" aria-label="Download progress"></progress><button class="chip ghost" data-cancel="1">Cancel</button></div>`;
  return `<div class="picker">${h}</div>`;
}

/** Sets `el`'s HTML only when it changed, keeping the search box's focus and caret across a redraw. */
function put(el: HTMLElement, html: string): void {
  if (el.dataset.html === html) return;
  const q = document.activeElement as HTMLInputElement | null;
  const typing = q?.name === 'q' && el.contains(q) ? q.selectionStart : null;
  el.innerHTML = html;
  el.dataset.html = html;
  if (typing === null) return;
  const again = el.querySelector<HTMLInputElement>('input[name=q]');
  again?.focus();
  again?.setSelectionRange(typing, typing);
}

const problemLine = (): string => (problem ? `<div class="line" role="alert">${esc(problem)}</div>` : '');

registerView('asks', (root) => {
  const snap = snapshot(), cfg = snap.settings.classifier, ms = snap.modelSetup;
  if (!root.querySelector('.asks-ui')) {
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Ask detection</span><span class="path">Rules catch most asks. A model checks the agent messages they don't flag.</span></div></div>
      <div class="nset asks-ui"></div>`;
    void window.inbox.checkModels().catch(console.error);
  }
  const opt = PROVIDERS.map(([v, l]) => `<option value="${v}" ${v === cfg.provider ? 'selected' : ''}>${esc(l)}</option>`).join('');
  let h = `<div><h4>Model</h4><label class="line">Ask detection uses <select data-provider aria-label="Ask detection model">${opt}</select></label>
    <span class="hint">${snap.classifierStatus === 'rules-only' ? 'Right now ask detection is rules only.' : snap.classifierModel?.includes('haiku-4-5') ? "Using Claude Haiku 4.5 (5.5 isn't available on this account)." : 'The model is answering.'} The text of agent messages goes to the model; your own messages and tool output never do.</span></div>`;
  if (cfg.provider === 'gateway')
    h += `<div><h4>Gateway</h4><label class="line">URL <input type="url" data-baseurl value="${esc(cfg.baseUrl ?? '')}" placeholder="https://gateway.example.com" aria-label="Gateway URL"></label></div>`;
  if (cfg.provider === 'ollama')
    h += `<div><h4>Local model</h4>${!ms ? `<div class="line">Checking Ollama…</div>` : ms.state === 'ready' ? `<div class="line" role="status">Ready: ${esc(cfg.model ?? '')} on this Mac.</div>${picker(ms, cfg)}` : steps(ms, cfg)}${problemLine()}</div>`;
  put(root.querySelector<HTMLElement>('.asks-ui')!, h);
});

// --- the setup card ---

const cardShown = (s: Snapshot): boolean =>
  !!s.modelSetup && s.modelSetup.state !== 'ready' && !s.settings.classifier.setupDismissed && currentView()?.kind !== 'asks';

/** Called with each redraw (from the sidebar): shows, updates or hides the card. */
export function drawSetupCard(s: Snapshot): void {
  let card = document.querySelector<HTMLElement>('.setup');
  if (!cardShown(s)) return void card?.remove();
  if (!card) {
    card = document.createElement('aside');
    card.className = 'setup asks-ui';
    card.setAttribute('aria-label', 'Set up ask detection');
    document.body.append(card);
  }
  put(
    card,
    `<div class="shead"><b>Set up a local model</b><button class="chip ghost" data-setup="later">Not now</button></div>
    <p>A model on this Mac catches the asks the rules miss. Until it's set up, ask detection is rules only.</p>
    ${steps(s.modelSetup!, s.settings.classifier)}${problemLine()}`
  );
}

// While the card or the view's steps show, check again every 5 s: the user is installing, starting or pulling.
setInterval(() => {
  const s = snapshot() as Snapshot | null; // null until the first Snapshot
  if (!s?.modelSetup || s.modelSetup.state === 'ready') return;
  if (cardShown(s) || currentView()?.kind === 'asks') void window.inbox.checkModels().catch(console.error);
}, CHECK_MS);

// --- what the controls do (in the card and the view alike) ---

async function runSearch(q: string): Promise<void> {
  search = { q, busy: true, results: search.results };
  pick = null;
  refresh();
  try {
    search = { q, results: await window.inbox.searchModels(q) };
  } catch (e) {
    search = { q, error: e instanceof Error ? e.message : String(e) };
  }
  refresh();
}

async function choose(id: string): Promise<void> {
  pick = { id };
  refresh();
  try {
    const quants = await window.inbox.modelQuants(id);
    if (pick?.id === id) pick = { id, quants };
  } catch (e) {
    if (pick?.id === id) pick = { id, error: `Couldn't read its files: ${e instanceof Error ? e.message : String(e)}` };
  }
  refresh();
}

function get(model: string): void {
  problem = '';
  void window.inbox.pullModel(model).catch(fail);
}

document.addEventListener('submit', (e) => {
  const form = (e.target as Element).closest<HTMLFormElement>('.asks-ui .hfs');
  if (!form) return;
  e.preventDefault();
  const q = (form.elements.namedItem('q') as HTMLInputElement).value.trim();
  if (q) void runSearch(q);
});

document.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.name === 'q' && el.closest('.asks-ui')) search.q = el.value; // kept across redraws
});

document.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  if (!el.closest('.asks-ui')) return;
  if (el.dataset.provider !== undefined) void window.inbox.updateSettings({ classifier: { provider: el.value as Settings['classifier']['provider'] } }).catch(fail);
  else if (el.dataset.baseurl !== undefined && el.value.trim()) void window.inbox.updateSettings({ classifier: { baseUrl: el.value.trim() } }).catch(fail);
});

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('.asks-ui [data-ollama], .asks-ui button');
  if (!b) return;
  const d = b.dataset;
  if (d.ollama) {
    e.preventDefault(); // the link opens in the browser, not in the window
    problem = '';
    void window.inbox
      .openOllama(d.ollama as 'app' | 'download')
      .then(() => window.inbox.checkModels())
      .catch(fail);
  } else if (d.setup === 'later') void window.inbox.updateSettings({ classifier: { setupDismissed: true } }).catch(fail);
  else if (d.use) void window.inbox.updateSettings({ classifier: { model: d.use } }).catch(fail);
  else if (d.get) get(d.get);
  else if (d.gethf) {
    const quant = b.parentElement?.querySelector<HTMLSelectElement>('[data-quant]')?.value;
    if (quant) get(`hf.co/${d.gethf}:${quant}`);
  } else if (d.hf) void choose(d.hf);
  else if (d.cancel) void window.inbox.cancelPull().catch(fail);
});
