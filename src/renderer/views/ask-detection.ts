// Settings → Model settings, and the local model setup card (spec 6.4.1, Task G1). The view picks the provider and
// sets it up: for the local one, the model (what Ollama has, the recommended model, or any GGUF model on Hugging
// Face); for Bedrock, a Bedrock API key or an AWS profile; for an OpenAI-compatible gateway, its URL, model and key.
// Providers not built yet are listed, disabled, as coming soon. Keys go to main once and never come back: the view
// only learns that one is saved. The card shows on first launch and whenever the local model isn't ready, until
// "Not now"; the view keeps the same steps.
import type { HfModel, ModelSetup, OllamaState, SecretName, Settings, Snapshot } from '../../shared/types';
import { defaultQuant, httpUrl, recommendedModel, sameModel } from '../../shared/defaults';
import { esc } from '../format';
import { currentView, refresh, registerView, snapshot } from '../router';
import { awsPlanFor, awsStatus, coversLine, forgetAws, loadPlan } from './signin-dialog';

const CHECK_MS = 5_000;
const STEP: Record<OllamaState, number> = { 'not-installed': 0, 'not-running': 1, 'no-model': 2, ready: 3 };
/** In the order an automatic choice tries them (asks/auto-provider.ts). */
const PROVIDERS: [NonNullable<Settings['classifier']['provider']>, string, string][] = [
  ['ollama', 'Local model (Ollama)', 'Runs on this Mac. Nothing leaves it.'],
  ['gateway', 'OpenAI-compatible gateway', 'Any server with a /chat/completions endpoint, such as LiteLLM, vLLM or LM Studio.'],
  ['bedrock', 'Amazon Bedrock', 'Claude Haiku, with a Bedrock API key or an AWS profile.'],
  ['off', 'Off', 'Rules only.']
];
/** Listed so they can be seen, but not built yet: disabled, with no client behind them. 'anthropic' is the one a settings file may already name. */
const SOON: [string, string, string][] = [
  ['soon:subscription', 'Anthropic subscription', 'Sign in with your claude.ai account.'],
  ['anthropic', 'Anthropic API', 'An Anthropic API key.'],
  ['soon:openai', 'OpenAI', 'An OpenAI API key.'],
  ['soon:grok', 'xAI Grok', 'An xAI API key.'],
  ['soon:gemini', 'Google Gemini', 'A Gemini API key.']
];
const replacing = new Set<SecretName>(); // keys whose Replace was clicked: their field shows again

// What the picker shows between Snapshots: the search, its results, and the result being chosen.
let search: { q: string; busy?: boolean; error?: string; results?: HfModel[] } = { q: '' };
let pick: { id: string; quants?: string[]; error?: string } | null = null;
let problem = ''; // the last button that failed, and why
let planAsked = false; // Bedrock's awsPlan asked for this visit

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
  const rec = ms.recommended ?? recommendedModel();
  let h = row(rec.model, `Recommended. ${esc(rec.reason)}`, act(rec.model));
  h += ms.models.filter((m) => !sameModel(m, rec.model)).map((m) => row(m, 'On this Mac', act(m))).join('');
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

/**
 * Sets `el`'s HTML only when it changed. Across a redraw it keeps the focused field (its text and caret), and what's
 * typed in a key field, which the HTML never holds.
 */
export function put(el: HTMLElement, html: string): void {
  if (el.dataset.html === html) return;
  const f = document.activeElement as HTMLInputElement | null;
  const had = f?.name && el.contains(f) ? { name: f.name, value: f.value, at: f instanceof HTMLInputElement ? f.selectionStart : null } : null;
  const keys = [...el.querySelectorAll<HTMLInputElement>('input[type=password]')].map((i) => [i.name, i.value] as const);
  el.innerHTML = html;
  el.dataset.html = html;
  for (const [name, value] of keys) {
    const i = el.querySelector<HTMLInputElement>(`input[type=password][name="${name}"]`);
    if (i) i.value = value;
  }
  if (!had) return;
  const again = el.querySelector<HTMLInputElement>(`[name="${had.name}"]`);
  if (!again) return;
  if (again instanceof HTMLInputElement) again.value = had.value; // a select shows the saved choice
  again.focus();
  if (had.at !== null && again instanceof HTMLInputElement) again.setSelectionRange(had.at, had.at);
}

/** A key field, or "Saved" with Replace and Clear once a key is saved. */
function keyRow(snap: Snapshot, name: SecretName, label: string, hint: string): string {
  if (snap.secrets?.[name] && !replacing.has(name))
    return `<div class="line keyrow"><span>${label}</span><span class="saved" role="status">Saved</span><button class="chip" data-key-replace="${name}" aria-label="Replace the ${label}">Replace</button><button class="chip ghost" data-key-clear="${name}" aria-label="Clear the ${label}">Clear</button></div><span class="hint">${hint}</span>`;
  return `<form class="line keyrow" data-key="${name}"><label>${label} <input type="password" name="key-${name}" autocomplete="off" spellcheck="false" placeholder="Paste the key"></label><button class="chip pri">Save</button>${
    replacing.has(name) ? `<button type="button" class="chip ghost" data-key-cancel="${name}">Cancel</button>` : ''
  }</form><span class="hint">${hint} It's kept in this Mac's keychain, not in settings.json.</span>`;
}

function bedrockPart(snap: Snapshot, cfg: Settings['classifier']): string {
  const a = snap.bedrockAuth;
  const using =
    a?.using === 'key'
      ? 'Signing in with the saved Bedrock API key.'
      : a?.using === 'profile'
        ? `Signing in with the AWS profile ${esc(a.profile)}${a.fromClaude ? ", from Claude Code's settings.json" : ''}.`
        : 'Add a Bedrock API key or an AWS profile. Until then, ask detection is rules only.';
  return `<div><h4>Amazon Bedrock</h4><div class="line ${a?.using === 'none' ? 'need' : 'using'}" role="status">${using}</div>
    ${a?.using === 'profile' ? awsPart(snap, a.profile, !!a.expired) : ''}
    ${keyRow(snap, 'bedrock', 'Bedrock API key', 'Used before any AWS profile.')}
    <label class="line">AWS profile <input type="text" name="profile" value="${esc(cfg.profile ?? '')}" placeholder="default" spellcheck="false"></label>
    ${a?.using === 'profile' && a.fromClaude ? `<span class="hint">Claude Code's settings.json sets AWS_PROFILE, so that profile is used over this one.</span>` : ''}
    <label class="line">Region <input type="text" name="region" value="${esc(cfg.region ?? '')}" placeholder="us-west-2" spellcheck="false"></label></div>`;
}

/** aws spec 5: Bedrock's AWS sign-in expired, with Sign in to AWS, and that sign-in's progress. */
function awsPart(snap: Snapshot, profile: string, expired: boolean): string {
  if (expired && !awsPlanFor('bedrock') && !planAsked) {
    planAsked = true;
    loadPlan('bedrock');
  }
  const p = awsPlanFor('bedrock'), running = snap.awsSignIn?.state === 'running' && snap.awsSignIn.profile === profile;
  const box = expired
    ? `<div class="expired" role="alert">AWS sign-in for profile ${esc(profile)} expired. Ask detection is rules only until you sign in.${
        running ? '' : ' <button class="chip pri" name="aws-run" data-aws="run">Sign in to AWS</button>'
      }${p?.exists ? coversLine(p) : ''}</div>`
    : '';
  return `<div data-aws-target="bedrock">${box}${awsStatus(snap, 'bedrock', profile)}</div>`;
}

function gatewayPart(snap: Snapshot, cfg: Settings['classifier']): string {
  const need = !httpUrl(cfg.baseUrl) ? "Add the gateway's URL." : !cfg.gatewayModel ? 'Add the model name.' : '';
  return `<div><h4>OpenAI-compatible gateway</h4>${need ? `<div class="line need" role="status">${need} Until then, ask detection is rules only.</div>` : ''}
    <label class="line">Base URL <input type="url" name="baseUrl" value="${esc(cfg.baseUrl ?? '')}" placeholder="https://gateway.example.com/v1" spellcheck="false"></label>
    <span class="hint">Requests go to this URL followed by /chat/completions. http or https only.</span>
    <label class="line">Model <input type="text" name="gatewayModel" value="${esc(cfg.gatewayModel ?? '')}" placeholder="As the gateway names it" spellcheck="false"></label>
    ${keyRow(snap, 'gateway', 'API key', 'Sent as a bearer token. A server on this Mac may need none.')}</div>`;
}

const problemLine = (): string => (problem ? `<div class="line" role="alert">${esc(problem)}</div>` : '');

registerView('asks', (root) => {
  const snap = snapshot(), cfg = snap.settings.classifier, ms = snap.modelSetup;
  if (!root.querySelector('.asks-ui')) {
    root.innerHTML = `<div class="head"><div class="ttl"><span class="name">Model settings</span><span class="path">A model decides which agent messages are asks. Without one, or when it can't answer, rules decide.</span></div></div>
      <div class="nset asks-ui"></div>`;
    void window.inbox.checkModels().catch(console.error);
    forgetAws('bedrock'); // a fresh visit: its plan again, no old sign-in line
    planAsked = false;
  }
  const opt = (v: string, label: string, soon = false): string => `<option value="${esc(v)}" ${v === cfg.provider ? 'selected' : ''} ${soon ? 'disabled' : ''}>${esc(label)}</option>`;
  const about = [...PROVIDERS, ...SOON].find(([v]) => v === cfg.provider)?.[2] ?? '';
  const status =
    cfg.provider === 'anthropic'
      ? 'The Anthropic API is coming soon, so ask detection is rules only for now. Choose another model above.'
      : snap.classifierStatus === 'rules-only'
        ? 'Right now ask detection is rules only.'
        : snap.classifierModel?.includes('haiku-4-5')
          ? "Using Claude Haiku 4.5 (5.5 isn't available on this account)."
          : 'The model is answering.';
  let h = `<div class="provs"><label class="line">Model <select name="provider">${PROVIDERS.map(([v, l]) => opt(v, l)).join('')}<optgroup label="Coming soon">${SOON.map(([v, l]) =>
    opt(v, l, true)
  ).join('')}</optgroup></select></label><span class="hint">${esc(about)}</span>${
    snap.classifierAuto ? `<span class="hint auto" role="status">Chosen automatically: ${esc(snap.classifierAuto)}. <button class="chip ghost" data-keep-provider="1">Keep this choice</button></span>` : ''
  }</div>
    <div class="line${cfg.provider === 'anthropic' ? ' need' : ''}" role="status">${status}</div>
    <span class="hint">The text of agent messages goes to the model; your own messages and tool output never do.</span>`;
  if (cfg.provider === 'bedrock') h += bedrockPart(snap, cfg);
  if (cfg.provider === 'gateway') h += gatewayPart(snap, cfg);
  if (cfg.provider !== 'ollama') h += problemLine(); // the local model's section has its own
  if (cfg.provider === 'ollama')
    h += `<div><h4>Local model</h4>${!ms ? `<div class="line">Checking Ollama…</div>` : ms.state === 'ready' ? `<div class="line" role="status">Ready: ${esc(cfg.model ?? '')} on this Mac.</div>${picker(ms, cfg)}` : steps(ms, cfg)}${problemLine()}</div>`;
  put(root.querySelector<HTMLElement>('.asks-ui')!, h);
});

// --- the setup card ---

// Not over Setup, and not before Setup has been offered (setup spec 3.10): Setup's Ollama rows say the same.
const cardShown = (s: Snapshot): boolean =>
  !!s.modelSetup && s.modelSetup.state !== 'ready' && !s.settings.classifier.setupDismissed && !!s.settings.setupOffered && !['asks', 'setup'].includes(currentView()?.kind ?? '');

/** Called with each redraw (from the sidebar): shows, updates or hides the card. */
export function drawSetupCard(s: Snapshot): void {
  let card = document.querySelector<HTMLElement>('.setup');
  if (!cardShown(s)) return void card?.remove();
  if (!card) {
    card = document.createElement('aside');
    card.className = 'setup asks-ui';
    card.setAttribute('aria-label', 'Set up a local model');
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
  const key = (e.target as Element).closest<HTMLFormElement>('.asks-ui form[data-key]');
  if (key) {
    e.preventDefault();
    const name = key.dataset.key as SecretName, field = key.querySelector<HTMLInputElement>('input[type=password]')!;
    if (!field.value.trim()) return;
    problem = '';
    void window.inbox.setSecret(name, field.value).then(() => {
      field.value = ''; // the key is main's now; nothing here keeps it
      replacing.delete(name);
      refresh();
    }, fail);
    return;
  }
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

const save = (classifier: Partial<Record<keyof Settings['classifier'], unknown>>): void => {
  problem = '';
  void window.inbox.updateSettings({ classifier } as never).then(refresh, fail);
};

document.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement;
  if (!el.closest('.asks-ui')) return;
  const v = el.value.trim();
  if (el.name === 'provider') save({ provider: el.value });
  else if (el.name === 'baseUrl' && v && !httpUrl(v)) {
    problem = 'The gateway URL has to start with http:// or https://.';
    refresh();
  } else if (['baseUrl', 'gatewayModel', 'profile', 'region'].includes(el.name)) save({ [el.name]: v || null }); // empty removes it
});

document.addEventListener('click', (e) => {
  const b = (e.target as Element).closest<HTMLElement>('.asks-ui [data-ollama], .asks-ui button');
  if (!b) return;
  const d = b.dataset;
  if (d.keepProvider) save({ provider: snapshot().settings.classifier.provider }); // writes it, so it no longer follows what's installed
  else if (d.keyReplace || d.keyCancel) {
    const name = (d.keyReplace ?? d.keyCancel) as SecretName;
    if (d.keyReplace) replacing.add(name);
    else replacing.delete(name);
    refresh();
    document.querySelector<HTMLInputElement>(`.asks-ui input[name="key-${name}"]`)?.focus();
  } else if (d.keyClear) {
    problem = '';
    void window.inbox.clearSecret(d.keyClear as SecretName).then(refresh, fail);
  } else if (d.ollama) {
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
