// npm run demo:web (docs/demo-web.md): the real renderer in a browser, on FakeCore with invented data, for recording
// tutorial and marketing videos with a browser-driving tool. Dev only: nothing here is in the shipped app. It builds the
// renderer into out/demo-web with a shim in front (/demo/shim.js), which stands in for the preload's window.inbox and
// window.panel over HTTP: every call is a POST to /demo/invoke/<method>, answered by FakeCore's api, and the Snapshot,
// search, navigate and command events come down /demo/events (server-sent events).
//   DEMO_FIXTURE=site DEMO_PORT=4400 npm run demo:web
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { build, preview, type Plugin } from 'vite';
import { CHANNELS, CLAUDE_CHANNELS, REVIEW_CHANNELS, type CoreApi, type PanelAction, type PanelView } from '../src/shared/ipc';
import { FakeCore } from '../src/main/fake-core';
import { registerBuiltins } from '../src/main/commands/builtins';
import { appearanceOf, paletteCss, resolvePalette } from '../src/shared/appearance';
import type { Settings, Snapshot } from '../src/shared/types';
import { siteData } from '../tests/site/fixture';
import { demoData } from '../tests/site/demo-fixture';

export const FIXTURES: Record<string, () => { now: number }> = { demo: demoData, site: siteData };
/** Every CoreApi method the page can call: CHANNELS' keys, less the two events /demo/events pushes. */
type Method = Exclude<keyof CoreApi, 'onSnapshot' | 'onSearchEvent'>;
export const METHODS = (Object.keys(CHANNELS) as (keyof CoreApi)[]).filter((k): k is Method => k !== 'onSnapshot' && k !== 'onSearchEvent');
/** What only Electron serves (the review tab's web view, the Claude settings editor): each call rejects in the browser. */
export const ELECTRON_ONLY = [...Object.keys(REVIEW_CHANNELS), ...Object.keys(CLAUDE_CHANNELS)];

type Mode = Settings['appearance']['mode'];
const THEMES: Mode[] = ['dark', 'light', 'system'];

const css = (s: Settings): string => {
  const a = appearanceOf(s);
  return paletteCss(resolvePalette(a), a.markFollowsAccent);
};

/** macOS's window chrome (the shim adds #demo-chrome): the lights are 12 px, 20 px apart, in macOS's colours. The
 * corners' 12 px radius stays inside the toolkit's own rounding of the shot, 14 px at its 0.92 fill, so the edge
 * follows the shape the video shows; the shadow outside it fills the corners in the backdrop's deep teal. */
const CHROME = '#demo-chrome{position:fixed;inset:0;z-index:2147483647;pointer-events:none;border-radius:12px;'
  + 'box-shadow:inset 0 0 0 1px rgb(0 0 0/.2),0 0 0 12px #0b2a2e}'
  + '@media (prefers-color-scheme: dark){#demo-chrome{box-shadow:inset 0 0 0 1px rgb(255 255 255/.16),0 0 0 12px #0b2a2e}}'
  + '#demo-chrome i{position:absolute;top:13px;width:12px;height:12px;border-radius:50%;box-shadow:inset 0 0 0 .5px rgb(0 0 0/.18)}'
  + '#demo-chrome i:nth-child(1){left:14px;background:#ff5f57}#demo-chrome i:nth-child(2){left:34px;background:#febc2e}'
  + '#demo-chrome i:nth-child(3){left:54px;background:#28c840}';

/** The page's stand-in for src/preload/index.ts and panel.ts, run before the renderer's own script. */
export const SHIM = `(() => {
  const CHROME = ${JSON.stringify(CHROME)};
  // ?theme=dark|light|system sets Settings' mode; the tab keeps it, and sends it again on each load (a reset's too)
  const q = new URLSearchParams(location.search);
  if (q.get('theme')) sessionStorage.setItem('demo-theme', q.get('theme'));
  else if (sessionStorage.getItem('demo-theme')) q.set('theme', sessionStorage.getItem('demo-theme'));
  const x = new XMLHttpRequest(); // synchronous, like the preload's sendSync: the palette and clock are in before the page paints
  x.open('GET', '/demo/boot?' + q, false);
  x.send();
  const boot = JSON.parse(x.responseText);
  if (boot.error) throw new Error(boot.error); // say, ?theme=<not a mode>
  // The fixture's clock (the site shots pin theirs the same way): its morning, moving on from page load.
  const off = boot.now - Date.now(), RealDate = Date;
  window.Date = class extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(RealDate.now() + off); }
    static now() { return RealDate.now() + off; }
  };
  // nativeTheme.themeSource's stand-in: Settings' mode decides the style sheets' prefers-color-scheme rules, as
  // Electron's does; 'system' leaves them to the browser's colour scheme. Each sheet's rules keep their own media text.
  let mode = boot.mode;
  const own = new WeakMap();
  const scheme = () => {
    for (const sh of document.styleSheets) {
      if (!own.has(sh)) {
        let rules = [];
        try { rules = [...sh.cssRules]; } catch {} // another origin's sheet: not ours to read
        own.set(sh, rules.filter((r) => /prefers-color-scheme/.test(r.media?.mediaText)).map((r) => [r, r.media.mediaText]));
      }
      for (const [r, m] of own.get(sh)) r.media.mediaText = mode === 'system' ? m : mode === 'dark' ? 'all' : 'not all';
    }
    document.documentElement.style.colorScheme = mode === 'system' ? '' : mode;
  };
  document.addEventListener('DOMContentLoaded', scheme); // styles.css is in by then: it blocks the module script
  const style = document.createElement('style');
  const paint = (css) => ((style.textContent = css + 'html.panel body{width:440px;margin:24px auto}' + CHROME), scheme());
  document.head.append(style);
  paint(boot.css);
  // The Mac window around the page, as main makes it (titleBarStyle hidden): the traffic lights at its
  // trafficLightPosition, 14,13 in the 38 px title bar, and the window's rounded corners and 1 px edge. Panels are
  // their own frameless windows, so they get neither; ?chrome=none leaves it off.
  if (q.get('chrome') !== 'none') document.addEventListener('DOMContentLoaded', () => {
    if (document.documentElement.classList.contains('panel')) return;
    const c = document.createElement('div');
    c.id = 'demo-chrome';
    c.setAttribute('aria-hidden', 'true');
    c.innerHTML = '<i></i><i></i><i></i>';
    document.body.append(c);
  });
  // Copy shows "Copied" even where the recording browser won't write the clipboard (no focus, no permission)
  const clip = navigator.clipboard, write = clip?.writeText.bind(clip);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: Object.assign(clip ?? {}, { writeText: (t) => (write ? write(t) : Promise.resolve()).catch(() => {}) }) });
  const call = (m, args) => {
    while (args.length && args[args.length - 1] === undefined) args.pop(); // JSON would make it null
    return fetch('/demo/invoke/' + m, { method: 'POST', body: JSON.stringify(args) }).then((r) => r.json())
      .then((r) => ('error' in r ? Promise.reject(new Error(r.error)) : r.value));
  };
  const subs = { snapshot: new Set(), search: new Set(), navigate: new Set(), command: new Set() };
  const on = (k) => (cb) => (subs[k].add(cb), () => subs[k].delete(cb));
  new EventSource('/demo/events').onmessage = (e) => {
    const { kind, data } = JSON.parse(e.data);
    if (kind === 'reset') location.reload();
    else if (kind === 'css') paint(data);
    else {
      const m = kind === 'snapshot' ? data.settings.appearance?.mode ?? 'system' : mode;
      if (m !== mode) (mode = m), scheme();
      subs[kind]?.forEach((cb) => cb(data));
    }
  };
  const api = {};
  for (const m of boot.methods) api[m] = (...a) => call(m, a);
  for (const m of boot.electronOnly) api[m] = async () => { throw new Error(m + ' needs the Electron app'); };
  Object.assign(api, {
    setDockIcon: async () => {}, __calls: () => call('__calls', []),
    onSnapshot: on('snapshot'), onSearchEvent: on('search'), onNavigate: on('navigate'), onRunCommand: on('command'), onClaudeEvent: () => () => {}
  });
  window.inbox = api;
  const view = JSON.parse(new URLSearchParams(location.search).get('n') ?? '{}');
  window.panel = { act: (a) => fetch('/demo/panel', { method: 'POST', body: JSON.stringify({ a, v: view }) }).then((r) => r.json()).then((r) => r.value), onState() {} };
})();
`;

/** The bridge: one FakeCore at a time, its fixture, and the /demo/* and /panel routes. */
export function bridge(fixture = 'demo') {
  let f!: FakeCore, started = 0, now = 0, shownCss = '';
  const clients = new Set<ServerResponse>();
  const push = (kind: string, data?: unknown): void => {
    for (const c of clients) c.write(`data: ${JSON.stringify({ kind, data })}\n\n`);
  };
  const reset = (name = fixture): void => {
    if (!FIXTURES[name]) throw new Error(`No fixture "${name}": ${Object.keys(FIXTURES).join(', ')}`);
    const d = FIXTURES[name]();
    const core = (f = FakeCore.fromFile(JSON.stringify(d)));
    [fixture, started, now] = [name, Date.now(), d.now];
    // As main's wireCommands: the window's buttons run these. A window command goes down to the page.
    registerBuiltins(core.commands, core.api, { focusWindow: () => {}, toWindow: (c) => f === core && push('command', c) });
    core.api.onSnapshot((s) => {
      if (f !== core) return; // a reset replaced it: its timers still fire
      push('snapshot', s);
      if (css(s.settings) !== shownCss) push('css', (shownCss = css(s.settings)));
    });
    core.api.onSearchEvent((e) => f === core && push('search', e));
    core.on('navigate', (n) => f === core && push('navigate', n));
    core.on('runCommand', (c) => f === core && push('command', c));
  };
  reset();

  /** ?reset (or another ?fixture=) starts over on that page load, then ?theme=dark|light|system sets Settings' mode. */
  const onLoad = async (q: URLSearchParams): Promise<void> => {
    const name = q.get('fixture'), theme = q.get('theme');
    if (q.has('reset') || (name && name !== fixture)) reset(name ?? fixture);
    if (theme && !THEMES.includes(theme as never)) throw new Error(`No theme "${theme}": ${THEMES.join(', ')}`);
    if (theme && appearanceOf((await f.api.getSnapshot()).settings).mode !== theme) await f.api.updateSettings({ appearance: { mode: theme as Mode } });
  };

  const body = async (req: IncomingMessage): Promise<any> => {
    let s = '';
    for await (const c of req) s += c;
    return s ? JSON.parse(s) : undefined;
  };
  const json = (res: ServerResponse, v: unknown, code = 200): void => {
    res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  };
  const answer = async (res: ServerResponse, run: () => unknown): Promise<void> => {
    try {
      json(res, { value: await run() });
    } catch (e) {
      json(res, { error: e instanceof Error ? e.message : String(e) });
    }
  };

  async function handle(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x'), q = url.searchParams;
    const [, top, what] = url.pathname.split('/');
    if (top === 'panel' && !what) {
      // A floating panel as its own page: /panel?ask=<ask id> shows that ask's notification (?reset and ?theme as on /).
      try {
        await onLoad(q);
      } catch (e) {
        return json(res, { error: (e as Error).message }, 400);
      }
      const s = await f.api.getSnapshot(), a = s.asks.find((x) => x.id === q.get('ask'));
      if (!a) return json(res, { error: `No ask "${q.get('ask')}"` }, 404);
      const name = s.sessions.find((x) => x.id === a.sessionId)?.name ?? a.machine;
      const v: PanelView = { event: a.blocked ? 'blocked' : 'went-ahead', sessionId: a.sessionId, askId: a.id, title: name, body: a.question, options: a.options, closeMs: null };
      const theme = q.get('theme') ? `&theme=${encodeURIComponent(q.get('theme')!)}` : ''; // the page's shim keeps it for the tab
      return void res.writeHead(302, { location: `/panel.html?n=${encodeURIComponent(JSON.stringify(v))}${theme}` }).end();
    }
    if (top !== 'demo') return next();
    if (what === 'shim.js') return void res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }).end(SHIM);
    if (what === 'boot') {
      try {
        await onLoad(q);
      } catch (e) {
        return json(res, { error: (e as Error).message }, 400);
      }
      const settings = (await f.api.getSnapshot()).settings;
      shownCss = css(settings);
      return json(res, { methods: METHODS, electronOnly: ELECTRON_ONLY, now: now + Date.now() - started, css: shownCss, mode: appearanceOf(settings).mode });
    }
    if (what === 'events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' }).write('\n');
      clients.add(res);
      return void req.on('close', () => clients.delete(res));
    }
    if (req.method !== 'POST') return json(res, { error: 'POST only' }, 405);
    if (what === 'reset') {
      // Back to the fixture's start (or another fixture's, with ?fixture=), and every open page reloads.
      return answer(res, () => (reset(q.get('fixture') ?? fixture), push('reset'), fixture));
    }
    if (what === 'panel') {
      const { a, v } = (await body(req)) as { a: PanelAction; v: PanelView };
      return answer(res, () => {
        if (a.kind === 'answer' && v.askId) return f.api.answerOption(v.askId, a.i);
        if (a.kind === 'send' && v.sessionId) return f.api.send(v.sessionId, a.text, v.askId ?? undefined);
      });
    }
    if (what === 'patch') {
      try {
        const p = (await body(req)) as Partial<Snapshot>;
        return answer(res, () => (f.patch(p), true));
      } catch (e) {
        return json(res, { error: 'Invalid JSON' }, 400);
      }
    }
    if (what === 'invoke') {
      const m = url.pathname.split('/')[3] as Method | '__calls';
      if (m === '__calls') return answer(res, () => f.calls);
      if (!METHODS.includes(m)) return json(res, { error: `No method "${m}"` }, 404);
      const args = ((await body(req)) ?? []) as unknown[];
      return answer(res, () => (f.api[m] as (...a: unknown[]) => unknown)(...args));
    }
    json(res, { error: 'Not found' }, 404);
  }
  return { handle, reset, core: () => f };
}

/** Builds the renderer with the shim in front of its script, then serves it with the bridge. */
async function main(): Promise<void> {
  const root = path.resolve(import.meta.dirname, '../src/renderer'), outDir = path.resolve(import.meta.dirname, '../out/demo-web');
  const port = Number(process.env.DEMO_PORT || 4400);
  const b = bridge(process.env.DEMO_FIXTURE || 'demo');
  const shim: Plugin = {
    name: 'demo-web-shim',
    transformIndexHtml: { order: 'post', handler: () => [{ tag: 'script', attrs: { src: '/demo/shim.js' }, injectTo: 'head-prepend' }] }
  };
  await build({ configFile: false, root, logLevel: 'warn', plugins: [shim], build: { outDir, emptyOutDir: true, rollupOptions: { input: { index: path.join(root, 'index.html'), panel: path.join(root, 'panel.html') } } } });
  const served: Plugin = { name: 'demo-web-bridge', configurePreviewServer: (s) => void s.middlewares.use((req, res, next) => void b.handle(req, res, next)) };
  await preview({ configFile: false, root, plugins: [served], build: { outDir }, preview: { port, strictPort: true } });
  console.log(`Switchboard demo: http://localhost:${port}/  (fixtures: ${Object.keys(FIXTURES).join(', ')}; ?reset starts it over)`);
}

if (import.meta.main) await main();
