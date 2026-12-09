// The Café, a playable mockup: a three.js café built from CC0 Kenney models, my agents as characters in it,
// and me walking around to talk to them. Rendering is on demand: requestAnimationFrame runs only while
// something moves or a clip is playing, and stops when everything is still.
import * as THREE from 'three';
import { GLTFLoader } from './vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from './vendor/three/examples/jsm/utils/SkeletonUtils.js';

if (window.CAFE_URL) THREE.DefaultLoadingManager.setURLModifier(window.CAFE_URL); // the asset pack's blob: URLs, in Lavish
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hash = (s) => { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const D2R = Math.PI / 180;
/* Settings stand-ins: localStorage here, Switchboard's settings in the app. Lavish's sandbox has no storage, so there
   they last only for the visit. */
const mem = {};
const store = {
  get(k, d) { try { const v = localStorage.getItem('cafe.' + k); return v == null ? d : JSON.parse(v); } catch { return k in mem ? mem[k] : d; } },
  set(k, v) { try { localStorage.setItem('cafe.' + k, JSON.stringify(v)); } catch { mem[k] = v; } },
  clear() { try { for (const k of Object.keys(localStorage)) if (k.startsWith('cafe.')) localStorage.removeItem(k); } catch { for (const k in mem) delete mem[k]; } },
  get works() { try { localStorage.setItem('cafe.t', '1'); localStorage.removeItem('cafe.t'); return true; } catch { return false; } },
};

/* ---------- The theme: its set and its named spots (deliverable 3), in Furniture Kit floor tiles ---------- */
const LAYOUT = {
  units: 'Furniture Kit floor tiles: x across from the left wall (0 to 9), z from the back wall (0) towards the camera (6); negative z is the street. Feet points; rot is the way they face (0 = towards the camera, 90 = right).',
  room: { w: 9, d: 6, wallH: 1.29, backH: 0.62 }, // the back wall is cut down, set-style, so the street shows over it
  camera: { yaw: 27, pitch: 37, followZoom: 0.78 }, // following shows 78% of the café's span, centred on you
  door: { x: 8.5, z: 0.35, note: { x: 8.5, y: 0.86, z: 0.02 } }, // the note for a signed-out machine hangs over the door
  street: { enter: { x: 10.2, z: -1.3 }, leave: { x: 10.6, z: -1.3 } },
  window: { x0: 1, x1: 4, spots: [{ x: 1.3, z: -1.05, rot: 20, pose: 'idle' }, { x: 2.15, z: -1.35, rot: 0, pose: 'sit', seat: 0.17 }, { x: 2.75, z: -1.35, rot: 0, pose: 'sit', seat: 0.17 }, { x: 3.6, z: -1.05, rot: -20, pose: 'idle' }, { x: 4.35, z: -0.95, rot: -35, pose: 'idle' }], shownDefault: 5 },
  queue: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ x: 2.32, z: 4.4 - i * 0.5, rot: 0 })), // the line runs back from your table, so its bubbles step up the screen
  myTable: { x: 1.65, z: 5.0, host: { x: 1.08, z: 5.0, rot: 90, seat: 0.17 }, guest: { x: 2.22, z: 5.0, rot: 270, seat: 0.17 }, sign: { x: 2.78, z: 4.75 } },
  seats: [], // filled from TABLES below: two per table, facing each other
  couch: [{ x: 0.5, z: 1.95, rot: 90, seat: 0.13 }, { x: 0.5, z: 2.5, rot: 90, seat: 0.13 }, { x: 0.5, z: 3.05, rot: 90, seat: 0.13 }],
  counter: [4.75, 5.35, 5.95, 6.55].map((x) => ({ x, z: 0.66, rot: 180, seat: 0.3 })),
};
const TABLES = [{ x: 3.3, z: 2.55 }, { x: 5.15, z: 2.75 }, { x: 7.0, z: 2.55 }, { x: 7.85, z: 4.55 }];
for (const t of TABLES) LAYOUT.seats.push({ x: t.x - 0.43, z: t.z, rot: 90, seat: 0.17 }, { x: t.x + 0.43, z: t.z, rot: 270, seat: 0.17 });
const L = LAYOUT, CAP = 25, CHAR_K = 0.82;

/* The set: [model, x, z, rot, opts]. x/z is the footprint's centre; `y` lifts it; `solid: false` keeps it out of the nav grid. */
const F = './cafe/assets/furniture/';
const SET = [
  ['rugRectangle', 1.5, 2.5, 90, { solid: false }],
  ['loungeSofaLong', 0.46, 2.0, 90], ['loungeSofaLong', 0.46, 2.98, 90],
  ['tableCoffee', 1.45, 2.5, 90], ['books', 1.45, 2.42, 30, { y: 0.23, solid: false }],
  ['lampRoundFloor', 0.3, 1.2, 0], ['pottedPlant', 0.32, 3.8, 0], ['bookcaseOpenLow', 0.25, 4.4, 90],
  ...TABLES.flatMap((t, i) => [['table', t.x, t.z, 90], ['chairCushion', t.x - 0.47, t.z, 90], ['chairCushion', t.x + 0.47, t.z, 270],
    // one laptop per seat, screen towards whoever sits there (the model's screen faces +z, so turn it to face the seat)
    ['laptop', t.x - 0.1, t.z + 0.03, 270, { y: 0.33, s: 0.42, solid: false }], ['laptop', t.x + 0.1, t.z - 0.03, 90, { y: 0.33, s: 0.42, solid: false }]]),
  ...[0, 1, 2, 3, 4, 5, 6].map((i) => ['kitchenBar', 4.45 + i * 0.43, 0.17, 0]), ['kitchenBarEnd', 7.5, 0.17, 0],
  ['kitchenCoffeeMachine', 4.6, 0.13, 0, { y: 0.42, solid: false }], ['kitchenBlender', 5.4, 0.12, 0, { y: 0.42, solid: false }], ['radio', 6.9, 0.12, 0, { y: 0.42, solid: false }], ['plantSmall2', 7.35, 0.12, 0, { y: 0.42, solid: false }],
  ...L.counter.map((c) => ['stoolBar', c.x, c.z, 0]),
  ['coatRackStanding', 7.85, 0.25, 0], ['trashcan', 7.95, 0.75, 0], ['pottedPlant', 0.32, 0.3, 0],
  ['tableCloth', L.myTable.x, L.myTable.z, 90], ['chair', L.myTable.host.x - 0.04, L.myTable.z, 90], ['chair', L.myTable.guest.x + 0.04, L.myTable.z, 270],
  ['lampRoundTable', L.myTable.x, L.myTable.z - 0.1, 0, { y: 0.33, s: 0.8, solid: false }],
  ['rugDoormat', 8.5, 0.3, 0, { solid: false }], ['plantSmall1', 0.3, 5.6, 0],
  ['benchCushion', 2.15, -1.5, 0, { solid: false }], ['benchCushion', 2.75, -1.5, 0, { solid: false }],
];

/* ---------- Asks (fake) and their kinds, worded as Home's cards word them ---------- */
function kindOf(ask) {
  switch (ask.kind) {
    case 'question-prompt': return { short: 'Question', long: 'Question prompt', why: 'blocked until you pick' };
    case 'permission': return { short: 'Permission', long: 'Permission prompt', why: 'blocked until you choose' };
    case 'review': return { short: 'Review', long: 'Review waiting for your notes', why: 'the agent is listening' };
    default: return ask.blocked ? { short: 'Blocked', long: 'Blocked on you', why: 'the agent stopped and is waiting' } : { short: 'Went ahead', long: 'Asked and carried on', why: 'it went ahead with a guess' };
  }
}
const ASKS = [
  { kind: 'question-prompt', blocked: true, q: 'Which test runner should the new package use?', options: ['Vitest', 'Jest', "Node's built-in runner"],
    md: "I'm setting up tests for **packages/ledger** and need a pick before I write the config.\n\n- Vitest matches the other packages\n- Jest has the snapshot helpers `legacy/` uses\n- The built-in runner needs nothing installed\n\n| Runner | Cold start | Watch mode |\n|---|---|---|\n| Vitest | 0.4 s | yes |\n| Jest | 1.9 s | yes |\n| node:test | 0.1 s | partly |" },
  { kind: 'permission', blocked: true, q: 'Can I run `npm run db:migrate` on devbox?', options: ['Yes', 'No'],
    md: 'Three migrations are waiting. They only add things; nothing is dropped.\n\n- `0041_add_invoice_notes`\n- `0042_index_customer_email`\n- `0043_backfill_currency`\n\n| Migration | Rows touched |\n|---|---|\n| 0041 | 0 |\n| 0042 | 18,204 |\n| 0043 | 18,204 |' },
  { kind: 'text', blocked: true, q: 'I need the staging URL before I can run the smoke tests.', options: [],
    md: "The smoke suite reads `STAGING_URL`, and it isn't set in this shell. I've stopped rather than guess.\n\n- Paste the URL and I'll carry on\n- Or tell me to skip the smoke tests for now\n\n| Suite | Status |\n|---|---|\n| unit | passed |\n| smoke | waiting on you |" },
  { kind: 'text', blocked: false, q: 'I assumed dates should be ISO 8601, and carried on.', options: [],
    md: "The export had three date styles, so I picked **ISO 8601** and kept going. Say if you'd rather keep the old one.\n\n- 412 rows changed\n- Nothing else touched\n\n| Before | After |\n|---|---|\n| 03/04/26 | 2026-04-03 |\n| 4 Mar 2026 | 2026-03-04 |" },
  { kind: 'review', blocked: true, q: 'The cache-split plan is ready for your notes.', options: ['Open review'],
    md: 'I wrote it up in `docs/plans/cache-split.md`.\n\n1. Split the cache by tenant\n2. Warm the new keys in the background\n3. Switch reads over, then delete the old keys\n\n| Step | Risk |\n|---|---|\n| 1 | low |\n| 3 | medium |' },
];
let askTurn = 4;
const makeAsk = (t, mins) => ({ ...ASKS[t % ASKS.length], since: Date.now() - mins * 60000 });
const waitMin = (ask) => Math.max(0, Math.round((Date.now() - ask.since) / 60000));
const isLate = (ask) => ask.blocked && waitMin(ask) >= 10;
const inl = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\*([^*]+)\*/g, '<em>$1</em>');
function md(src) { // paragraphs, lists, tables, `code`, **bold**: the app's renderer does the real thing
  return src.trim().split(/\n{2,}/).map((b) => {
    const ls = b.split('\n');
    if (ls.every((l) => /^\s*[-*] /.test(l))) return `<ul>${ls.map((l) => `<li>${inl(l.replace(/^\s*[-*] /, ''))}</li>`).join('')}</ul>`;
    if (ls.every((l) => /^\s*\d+\. /.test(l))) return `<ol>${ls.map((l) => `<li>${inl(l.replace(/^\s*\d+\. /, ''))}</li>`).join('')}</ol>`;
    if (ls.length > 1 && ls.every((l) => l.trim().startsWith('|'))) {
      const rows = ls.filter((l) => !/^\|[\s:|-]+\|$/.test(l.trim())).map((l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
      return `<div class="tbl"><table><thead><tr>${rows[0].map((c) => `<th>${inl(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${inl(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    }
    return `<p>${ls.map(inl).join('<br>')}</p>`;
  }).join('');
}
console.assert(md('a\n\n- b\n\n| h |\n|---|\n| d |').includes('<li>b</li>') && md('| h |\n|---|\n| d |').includes('<td>d</td>'), 'md');

/* ---------- State ---------- */
const agents = [];
let atTable = null, selected = null, sortOrder = 'oldest', view = 'cafe';
const ambient = false; // clips play for a moment and then hold; the `…` marker is the busy loop
let archShown = store.get('archShown', L.window.shownDefault);
const machinesOut = new Map(); // signed-out machine -> since (ms)
const fadeFor = (a) => (a.state === 'archived' || machinesOut.has(a.machine) ? 0.5 : 1);
const byId = (id) => agents.find((a) => a.id === id);
const POOL = ['cli-tools', 'payments-ui', 'notif-worker', 'graph-api', 'etl-nightly', 'design-tokens', 'queue-relay', 'pdf-render', 'geo-lookup', 'feature-flags',
  'chat-bot', 'sync-daemon', 'img-resize', 'report-gen', 'audit-log', 'rate-limiter', 'sdk-python', 'cache-warmer', 'webhooks', 'i18n-strings',
  'perf-bench', 'schema-reg', 'mail-relay', 'edge-proxy', 'backup-job', 'vector-store', 'status-page', 'sso-bridge', 'lint-rules', 'seed-data'];
const MACHINES = ['This Mac', 'devbox', 'gpu-runner'];
const CAST = window.CAFE_CAST || null;
const reduced = () => document.documentElement.classList.contains('rm');

/* Stable characters: the regulars first (by hash, stepping past ones on screen), then patrons seeded by the session id.
   In the app this map is saved, keyed on the session id, so a session keeps its character across restarts. */
const castOf = new Map(), castSaved = store.get('cast', {});
function characterFor(id) {
  if (castOf.has(id)) return castOf.get(id);
  const live = agents.filter((a) => a.state !== 'gone' && a.char), used = new Set(live.map((a) => a.char.id)), R = CAST ? CAST.regulars : [];
  const was = castSaved[id];
  if (was && CAST) { const c = was.r ? R.find((r) => r.id === was.r) : CAST.patron(id, was.p || []); if (c) { castOf.set(id, c); return c; } }
  let c = null;
  for (let k = 0; k < R.length && !c; k++) { const r = R[(hash(id) + k) % R.length]; if (!used.has(r.id)) c = r; }
  c = c || (CAST ? CAST.patron(id, live.map((a) => a.char.name)) : { id: 'p-' + id, name: id.slice(2, 6), personality: 'A passing patron', voice: 'Short and sweet.', role: 'Patron' });
  castOf.set(id, c);
  castSaved[id] = R.includes(c) ? { r: c.id } : { p: live.map((a) => a.char.name) }; store.set('cast', castSaved);
  return c;
}
function addAgent(name, machine, state, o = {}) {
  const id = 's-' + hash(name).toString(16).slice(0, 6);
  const a = { id, name, machine, state, archivedAt: o.archivedAt ?? (state === 'archived' ? Date.now() : 0), ask: o.ask != null ? makeAsk(o.ask, o.mins || 0) : null, spot: null, n: agents.length, fresh: !!o.fresh, hold: false, say: null };
  a.char = characterFor(id);
  agents.push(a);
  return a;
}
const queueOrder = () => agents.filter((a) => a.state === 'ask' && a.id !== atTable)
  .sort((x, y) => Number(y.ask.blocked) - Number(x.ask.blocked) || (sortOrder === 'oldest' ? x.ask.since - y.ask.since : y.ask.since - x.ask.since));

/* ---------- Placement: who sits where ---------- */
const PREFS = { busy: ['seats', 'counter'], idle: ['couch', 'counter', 'seats'], archived: ['window'] };
const HABIT = { counter: 'counter', couch: 'couch', table: 'seats', window: 'couch' };
const prefsOf = (a) => { const p = PREFS[a.state], h = HABIT[a.char.spot]; return h && p.includes(h) ? [h, ...p.filter((k) => k !== h)] : p; };
const spotsOf = (k) => (k === 'window' ? L.window.spots : L[k]);
function plan() {
  const taken = new Set(), out = new Map(); let count = 0;
  const give = (a, k, i) => { if (count >= CAP || taken.has(k + i)) return false; out.set(a.id, { k, i }); taken.add(k + i); count++; return true; };
  for (const a of agents) if (a.hold && a.spot && a.state !== 'gone') give(a, a.spot.k, a.spot.i);
  if (atTable && !out.has(atTable)) give(byId(atTable), 'table', 0);
  queueOrder().forEach((a, i) => { if (!out.has(a.id) && i < L.queue.length) give(a, 'queue', i); });
  const outside = agents.filter((a) => a.state === 'archived').sort((x, y) => y.archivedAt - x.archivedAt).slice(0, Math.min(archShown, L.window.spots.length));
  for (const a of outside) if (a.spot?.k === 'window') give(a, 'window', a.spot.i);
  for (const a of outside) if (!out.has(a.id)) { const i = L.window.spots.findIndex((_, j) => !taken.has('window' + j)); if (i >= 0) give(a, 'window', i); }
  const rest = agents.filter((a) => !out.has(a.id) && PREFS[a.state] && a.state !== 'archived');
  for (const a of rest) if (a.spot && prefsOf(a).includes(a.spot.k)) give(a, a.spot.k, a.spot.i);
  for (const a of rest) if (!out.has(a.id)) for (const k of prefsOf(a)) { const i = spotsOf(k).findIndex((_, j) => !taken.has(k + j)); if (i >= 0 && give(a, k, i)) break; }
  return out;
}
function spotOf(s, a) {
  if (s.k === 'table') return { ...L.myTable.guest, pose: 'sit' };
  if (s.k === 'queue') return { ...L.queue[s.i], pose: 'idle' };
  if (s.k === 'window') return { pose: 'idle', ...L.window.spots[s.i] };
  return { ...spotsOf(s.k)[s.i], pose: 'sit' };
}
const same = (p, q) => (!p && !q) || (p && q && p.k === q.k && p.i === q.i);

/* ---------- three.js: renderer, camera, lights ---------- */
const scene = new THREE.Scene(), canvas = $('#gl');
let renderer = null, camera = null, sun = null, hemi = null, lamps = [], streetLamp = null;
const loader = new GLTFLoader(), models = new Map();
const loadModel = (url) => { if (!models.has(url)) models.set(url, loader.loadAsync(url)); return models.get(url); };
let frames = [], raf = 0, last = 0, dirty = true;
const grid = { cell: 0.12, x0: -0.6, z0: -2.1, cols: 0, rows: 0, block: null };

function initRenderer() {
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch { $('#loading').textContent = 'This browser has no WebGL, so the café cannot draw.'; return false; }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  hemi = new THREE.HemisphereLight(0xfff4e2, 0x8a6a50, 1.6); scene.add(hemi);
  sun = new THREE.DirectionalLight(0xffe7c4, 2.2); sun.position.set(-3, 9, 6); sun.target.position.set(4.5, 0, 2.5); scene.add(sun, sun.target);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8, near: 1, far: 30 });
  for (const [x, z] of [[0.35, 1.2], [L.myTable.x, L.myTable.z], [5.2, 2.6], [7.6, 1.2]]) { const p = new THREE.PointLight(0xffb066, 0, 4.2, 1.6); p.position.set(x, 0.95, z); scene.add(p); lamps.push(p); }
  streetLamp = new THREE.PointLight(0xffd28a, 0, 3, 1.5); streetLamp.position.set(5.6, 1.3, -1.8); scene.add(streetLamp);
  return true;
}
function applyLights() {
  if (!renderer) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  hemi.color.set(dark ? 0x8f8fb8 : 0xfff3e0); hemi.groundColor.set(dark ? 0x3a2a20 : 0x7a5a42); hemi.intensity = dark ? 0.55 : 2.0; // light: as the cast sheet's select stage
  sun.color.set(dark ? 0x9fb0ff : 0xffe9c8); sun.intensity = dark ? 0.35 : 1.8;
  for (const p of lamps) p.intensity = dark ? 2.6 : 0.25;
  streetLamp.intensity = dark ? 2.2 : 0;
  if (glass) glass.color.set(dark ? 0x22305a : 0xbfe3f2);
  dirty = true; kick();
}
/* The three-quarter camera: orthographic, from the front right, fitted to the set whatever the window size. */
let fit = null, camMode = 'follow', camFocus = null, camLook = null;
function fitCamera() {
  if (!renderer) return;
  const r = $('#scene').getBoundingClientRect(); if (!r.width) return;
  renderer.setSize(r.width, r.height, false);
  const c = L.camera, y = c.yaw * D2R, p = c.pitch * D2R, tgt = new THREE.Vector3(L.room.w / 2, 0, L.room.d / 2);
  const dir = new THREE.Vector3(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p));
  camera.position.copy(tgt).addScaledVector(dir, 30); camera.lookAt(tgt); camera.updateMatrixWorld();
  // the café's footprint, walls and the strip of street behind: the view never shows more than this
  const pts = [];
  for (const x of [-0.15, L.room.w + 0.1]) for (const z of [-1.7, L.room.d + 0.15]) pts.push(new THREE.Vector3(x, 0, z));
  for (const z of [0, L.room.d]) pts.push(new THREE.Vector3(0, L.room.wallH, z));
  const inv = camera.matrixWorldInverse; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const v of pts) { v.applyMatrix4(inv); x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); }
  fit = { x0, x1, y0, y1, asp: r.width / r.height };
  applyCamera();
}
/* Whole café: the café fitted to the view, with the street round it filling the rest. Following: the same angle,
   closer, the window centred on me (or on whoever has keyboard focus) but kept inside the café's bounds. */
function applyCamera() {
  if (!fit) return;
  const { x0, x1, y0, y1, asp } = fit, w = x1 - x0, h = y1 - y0;
  let hw = Math.max(w / 2, (h / 2) * asp);
  let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (camMode === 'follow' && camFocus) {
    hw = Math.min(w / 2, (h / 2) * asp) * L.camera.followZoom; const hh = hw / asp;
    cx = w / 2 > hw ? Math.min(x1 - hw, Math.max(x0 + hw, camFocus.x)) : cx;
    cy = h / 2 > hh ? Math.min(y1 - hh, Math.max(y0 + hh, camFocus.y)) : cy;
  }
  const hh = hw / asp;
  Object.assign(camera, { left: cx - hw, right: cx + hw, top: cy + hh, bottom: cy - hh });
  camera.updateProjectionMatrix(); dirty = true; kick();
}
const camGoal = new THREE.Vector3(), camV = new THREE.Vector2();
function camStep(dt) { // eases towards the player; stops asking for frames once it has caught up
  if (camMode !== 'follow' || !fit) return false;
  const w = camLook || player; if (!w?.obj) return false;
  camGoal.set(w.x, 0.35, w.z).applyMatrix4(camera.matrixWorldInverse); camV.set(camGoal.x, camGoal.y);
  if (!camFocus) { camFocus = camV.clone(); applyCamera(); return false; }
  if (camFocus.distanceTo(camV) < 0.003) return false;
  camFocus.lerp(camV, reduced() ? 1 : 1 - Math.exp(-dt * 4.5)); applyCamera();
  return camFocus.distanceTo(camV) >= 0.003;
}

/* ---------- The set: floor, walls, street, furniture, signs ---------- */
let glass = null;
const setBoxes = [];
async function place(name, x, z, rot, o = {}) {
  const g = await loadModel(F + name + '.glb'), obj = g.scene.clone(true), s = o.s || 1;
  obj.traverse((m) => { if (m.isMesh) { m.castShadow = o.solid !== false || name === 'laptop'; m.receiveShadow = true; } });
  const holder = new THREE.Group(), box = new THREE.Box3().setFromObject(obj), ctr = box.getCenter(new THREE.Vector3());
  obj.position.set(-ctr.x, -box.min.y, -ctr.z); holder.add(obj);
  holder.scale.setScalar(s); holder.rotation.y = rot * D2R; holder.position.set(x, o.y || 0, z);
  scene.add(holder); holder.updateMatrixWorld(true);
  if (o.solid !== false) setBoxes.push({ name, box: new THREE.Box3().setFromObject(holder) });
  return holder;
}
async function placeRaw(name, x, z, rot) { // walls and floor tiles keep the kit's own corner origin
  const g = await loadModel(F + name + '.glb'), obj = g.scene.clone(true);
  obj.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; } });
  obj.position.set(x, 0, z); obj.rotation.y = rot * D2R; scene.add(obj); return obj;
}
function textPlane(w, h, draw, x, y, z, rotY = 0) {
  const cv = document.createElement('canvas'); cv.width = Math.round(w * 256); cv.height = Math.round(h * 256); draw(cv.getContext('2d'), cv.width, cv.height);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }));
  m.position.set(x, y, z); m.rotation.y = rotY; scene.add(m); return m;
}
async function buildSet() {
  const W = L.room.w, Dp = L.room.d, jobs = [];
  for (let i = 0; i < W; i++) for (let j = 0; j < Dp; j++) jobs.push(placeRaw('floorFull', i, j + 1, 0).then((o) => { o.position.y = -0.05; }));
  for (let i = 0; i < W; i++) jobs.push(placeRaw(i >= L.window.x0 && i < L.window.x1 ? 'wallWindow' : i === 8 ? 'wallDoorway' : 'wall', i, 0, 0).then((o) => { o.scale.y = L.room.backH / L.room.wallH; }));
  for (let j = 0; j < Dp; j++) jobs.push(placeRaw('wall', 0, j + 1, 90));
  for (const [n, x, z, r, o] of SET) jobs.push(place(n, x, z, r, o));
  // the street outside: pavement, kerb, road, a lamp post
  const mat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.95 });
  const pave = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.05, 2.0), mat(0xcfc8ba)); pave.position.set(4.9, -0.025, -1.05); pave.receiveShadow = true;
  const kerb = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.07, 0.08), mat(0x8e8c86)); kerb.position.set(4.9, -0.015, -2.09);
  const road = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.04, 1.2), mat(0x6d6b66)); road.position.set(4.9, -0.07, -2.73); road.receiveShadow = true;
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 1.3, 10), mat(0x3b3f4a)); post.position.set(5.6, 0.65, -1.95); post.castShadow = true;
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffe9b8 })); bulb.position.set(5.6, 1.33, -1.95);
  scene.add(pave, kerb, road, post, bulb);
  // it's a corner café: pavement and a road down the left side and along the front too, with trees and lamps
  const ground = new THREE.Mesh(new THREE.BoxGeometry(40, 0.04, 40), mat(0xc2b9a8)); ground.position.set(4.5, -0.08, 3); ground.receiveShadow = true;
  const roadL = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.04, 40), mat(0x6d6b66)); roadL.position.set(-3.1, -0.06, 3); roadL.receiveShadow = true;
  const roadF = new THREE.Mesh(new THREE.BoxGeometry(40, 0.04, 2.2), mat(0x6d6b66)); roadF.position.set(4.5, -0.06, 9.0); roadF.receiveShadow = true;
  const kerbL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.07, 40), mat(0x8e8c86)); kerbL.position.set(-1.98, -0.03, 3);
  const kerbF = new THREE.Mesh(new THREE.BoxGeometry(40, 0.07, 0.08), mat(0x8e8c86)); kerbF.position.set(4.5, -0.03, 7.88);
  scene.add(ground, roadL, roadF, kerbL, kerbF);
  for (let k = -6; k < 16; k += 1.1) { const d = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.01, 0.06), mat(0xe9e2d0)); d.position.set(k, -0.035, 9.0); scene.add(d); }
  const tree = (x, z, s = 1) => {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * s, 0.07 * s, 0.7 * s, 8), mat(0x6b4a33)); t.position.set(x, 0.35 * s, z); t.castShadow = true;
    const c = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42 * s, 0), new THREE.MeshStandardMaterial({ color: 0x6f9a55, roughness: 0.9, flatShading: true })); c.position.set(x, 0.95 * s, z); c.castShadow = true;
    scene.add(t, c);
  };
  tree(-1.1, 1.2); tree(-1.15, 4.4, 1.1); tree(1.4, 7.25, 0.95); tree(6.6, 7.3); tree(10.3, 5.6, 1.05); tree(10.4, 1.9, 0.9);
  for (const [x, z] of [[-1.25, 2.8], [4.0, 7.35], [10.1, 3.7]]) {
    const pp = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, 1.3, 10), mat(0x3b3f4a)); pp.position.set(x, 0.65, z); pp.castShadow = true;
    const bb = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffe9b8 })); bb.position.set(x, 1.33, z); scene.add(pp, bb);
  }
  jobs.push(place('benchCushion', -1.2, 3.55, 90, { solid: false }), place('benchCushion', 8.4, 7.2, 0, { solid: false }), place('pottedPlant', 9.5, 6.7, 0, { solid: false, s: 1.3 }), place('pottedPlant', -0.6, 6.9, 0, { solid: false, s: 1.3 }));
  // window glass (tinted by the theme), and a front lip so the set reads as a set
  glass = new THREE.MeshBasicMaterial({ color: 0xbfe3f2, transparent: true, opacity: 0.18, depthWrite: false });
  const k = L.room.backH / L.room.wallH, gl = new THREE.Mesh(new THREE.PlaneGeometry(L.window.x1 - L.window.x0, 0.55 * k), glass); gl.position.set((L.window.x0 + L.window.x1) / 2, 0.66 * k, -0.03); scene.add(gl);
  const lip = new THREE.Mesh(new THREE.BoxGeometry(W + 0.1, 0.22, 0.12), mat(0x5a3622)); lip.position.set(W / 2, -0.11, Dp + 0.06); scene.add(lip);
  // the café's sign, the chalkboard menu, the mat's welcome
  textPlane(2.3, 0.3, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#7A4A2E'); g.addColorStop(1, '#5E3720'); x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.fillStyle = '#F6E3BF'; x.textAlign = 'center'; x.font = `italic ${h * 0.56}px Georgia, serif`; x.fillText('Corner Café', w / 2, h * 0.62);
    x.font = `600 ${h * 0.13}px Georgia, serif`; x.fillText('C O F F E E  ·  C A K E  ·  G O O D   C O M P A N Y', w / 2, h * 0.88);
  }, 6.05, 0.62, 0.025);
  textPlane(0.62, 0.62, (x, w, h) => {
    x.fillStyle = '#6B4129'; x.fillRect(0, 0, w, h); x.fillStyle = '#2D3532'; x.fillRect(w * 0.05, h * 0.05, w * 0.9, h * 0.9);
    const f = '"Chalkboard SE","Marker Felt","Comic Sans MS",cursive'; x.fillStyle = '#F1ECE0'; x.textAlign = 'center';
    x.font = `${h * 0.11}px ${f}`; x.fillText('Today', w / 2, h * 0.2); x.font = `${h * 0.062}px ${f}`;
    [['Flat white lie', '3.50'], ['Conflict muffin', '2.75'], ['Rubber-duck latte', '4.25'], ['Decaf (but why?)', '3.00']].forEach(([a, b], i) => { x.textAlign = 'left'; x.fillText(a, w * 0.1, h * (0.36 + i * 0.13)); x.textAlign = 'right'; x.fillText(b, w * 0.9, h * (0.36 + i * 0.13)); });
    x.textAlign = 'center'; x.font = `italic ${h * 0.05}px ${f}`; x.fillText('ask about our refactor scones', w / 2, h * 0.88);
  }, 0.03, 0.75, 1.5, Math.PI / 2);
  await Promise.all(jobs);
  buildGrid();
}

/* ---------- The nav grid: collision from the set's models, A* with line-of-sight smoothing ---------- */
function buildGrid() {
  grid.cols = Math.ceil((L.room.w + 2.0 - grid.x0) / grid.cell); grid.rows = Math.ceil((L.room.d - grid.z0) / grid.cell);
  grid.block = new Uint8Array(grid.cols * grid.rows);
  const mark = (x0, z0, x1, z1) => { for (let i = Math.floor((x0 - grid.x0) / grid.cell); i <= Math.floor((x1 - grid.x0) / grid.cell); i++) for (let j = Math.floor((z0 - grid.z0) / grid.cell); j <= Math.floor((z1 - grid.z0) / grid.cell); j++) if (i >= 0 && j >= 0 && i < grid.cols && j < grid.rows) grid.block[j * grid.cols + i] = 1; };
  const m = 0.09;
  for (const { box } of setBoxes) if (box.min.y < 0.3) mark(box.min.x - m, box.min.z - m, box.max.x + m, box.max.z + m);
  mark(-1, -0.14, 8.05, 0.06); mark(8.95, -0.14, 9.2, 0.06);           // back wall, with the doorway at x 8 to 9 open
  mark(-1, -0.14, 0.08, L.room.d);                                       // left wall
  mark(9.15, 0.06, 20, L.room.d);                                         // beyond the open right side of the room
  mark(10.9, -5, 20, 0.06);                                              // the end of the street strip
  mark(-1, L.room.d - 0.1, 20, L.room.d + 2);                            // the front edge
  mark(-1, -5, 20, -2.0);                                                // the kerb: stay on the pavement
}
const cellOf = (x, z) => [Math.floor((x - grid.x0) / grid.cell), Math.floor((z - grid.z0) / grid.cell)];
const free = (i, j) => i >= 0 && j >= 0 && i < grid.cols && j < grid.rows && !grid.block[j * grid.cols + i];
const centre = (i, j) => ({ x: grid.x0 + (i + 0.5) * grid.cell, z: grid.z0 + (j + 0.5) * grid.cell });
const freeAt = (x, z) => free(...cellOf(x, z));
function nearestFree(x, z) {
  const [si, sj] = cellOf(x, z); if (free(si, sj)) return [si, sj];
  for (let r = 1; r < 30; r++) { let best = null, bd = Infinity;
    for (let i = si - r; i <= si + r; i++) for (let j = sj - r; j <= sj + r; j++) if (Math.max(Math.abs(i - si), Math.abs(j - sj)) === r && free(i, j)) { const d = (i - si) ** 2 + (j - sj) ** 2; if (d < bd) { bd = d; best = [i, j]; } }
    if (best) return best; }
  return [si, sj];
}
function sight(a, b) { const d = Math.hypot(b.x - a.x, b.z - a.z), n = Math.ceil(d / (grid.cell * 0.5)); for (let k = 1; k < n; k++) { const t = k / n; if (!freeAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) return false; } return true; }
function findPath(from, to) {
  const [si, sj] = nearestFree(from.x, from.z), [gi, gj] = nearestFree(to.x, to.z), C = grid.cols, N = C * grid.rows;
  const g = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), shut = new Uint8Array(N), open = [];
  const h = (i, j) => { const dx = Math.abs(i - gi), dz = Math.abs(j - gj); return dx + dz + (Math.SQRT2 - 2) * Math.min(dx, dz); };
  const s = sj * C + si, goal = gj * C + gi; g[s] = 0; open.push([h(si, sj), s]);
  while (open.length) {
    let bi = 0; for (let k = 1; k < open.length; k++) if (open[k][0] < open[bi][0]) bi = k; // ponytail: linear-scan open list; a heap if grids get big
    const [, cur] = open.splice(bi, 1)[0]; if (cur === goal) break; if (shut[cur]) continue; shut[cur] = 1;
    const ci = cur % C, cj = (cur - ci) / C;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const ni = ci + di, nj = cj + dj; if (!free(ni, nj) || (di && dj && (!free(ci + di, cj) || !free(ci, cj + dj)))) continue;
      const nk = nj * C + ni, ng = g[cur] + (di && dj ? Math.SQRT2 : 1); if (ng < g[nk]) { g[nk] = ng; came[nk] = cur; open.push([ng + h(ni, nj), nk]); }
    }
  }
  if (came[goal] < 0 && goal !== s) return [{ x: to.x, z: to.z }];
  const cells = []; for (let k = goal; k >= 0 && k !== s; k = came[k]) cells.push(centre(k % C, (k - (k % C)) / C)); cells.reverse();
  const pts = [{ x: from.x, z: from.z }, ...cells, { x: to.x, z: to.z }], out = [pts[0]];
  for (let k = 1; k < pts.length;) { let far = k; for (let m = pts.length - 1; m > k; m--) if (sight(out[out.length - 1], pts[m])) { far = m; break; } out.push(pts[far]); k = far + 1; }
  return out.slice(1);
}

/* ---------- Actors: a character model, its mixer, where it is and where it's going ---------- */
const deps = { THREE, loader, clone: cloneSkinned, base: './' };
let player = null, meRing = null;
function capsule(c) { // a stand-in until characters.js is there
  const g = new THREE.Group(), col = new THREE.Color().setHSL((hash(c.id) % 360) / 360, 0.45, 0.55);
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.35, 4, 10), new THREE.MeshStandardMaterial({ color: col })); body.position.y = 0.38;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 10), new THREE.MeshStandardMaterial({ color: 0xf0cdb2 })); head.position.y = 0.85;
  g.add(body, head); return { object: g, mixer: null, play() {} };
}
async function makeActor(who, c) {
  const built = CAST && CAST.build ? await CAST.build(deps, c).catch(() => capsule(c)) : capsule(c);
  const obj = built.object, holder = new THREE.Group(); holder.add(obj); holder.scale.setScalar(CHAR_K);
  obj.traverse((m) => { if (m.isMesh) { m.castShadow = true; m.receiveShadow = false; m.frustumCulled = false; } });
  Object.assign(who, { obj: holder, mixer: built.mixer, play: built.play, animLeft: 0, pose: null, path: null, rot: who.rot ?? 0, opacity: 1 });
  scene.add(holder);
  return who;
}
function setPose(w, pose) {
  if (!w.obj || w.pose === pose) return;
  w.pose = pose; w.play(pose, reduced() ? 0 : 0.25);
  if (reduced()) { w.mixer?.update(0.6); w.animLeft = 0; } else w.animLeft = ambient ? Infinity : 2.4; // clips play for a moment, then hold still
  kick();
}
function setOpacity(w, v) {
  if (!w.obj || w.opacity === v) return; w.opacity = v;
  w.obj.traverse((m) => { if (m.isMesh) { m.material.transparent = v < 1; m.material.opacity = v; m.material.depthWrite = v >= 1; } });
  dirty = true;
}
function putAt(w, p) { w.x = p.x; w.z = p.z; if (p.rot != null) w.rot = p.rot * D2R; if (w.obj) { w.obj.position.set(p.x, p.seat || 0, p.z); w.obj.rotation.y = w.rot; } dirty = true; }
/* Walk somewhere along the nav grid; under reduced motion, teleport. Resolves when there (or false if interrupted). */
function walkTo(w, to, { speed = 1.15, then } = {}) {
  w.walkTok = (w.walkTok || 0) + 1; const tok = w.walkTok;
  return new Promise((res) => {
    if (!w.obj) { putAt(w, to); res(true); return; }
    if (reduced()) { putAt(w, to); w.path = null; then?.(); res(true); kick(); return; }
    const path = findPath({ x: w.x, z: w.z }, to);
    w.path = path; w.speed = speed; w.arrive = () => { if (w.walkTok !== tok) return res(false); w.path = null; if (to.rot != null) w.goalRot = to.rot * D2R; w.obj.position.y = to.seat || 0; then?.(); res(true); };
    w.obj.position.y = 0; setPose(w, 'walk'); kick();
  });
}
function stepActor(w, dt) {
  let moving = false;
  if (w.path && w.path.length) {
    const p = w.path[0], dx = p.x - w.x, dz = p.z - w.z, d = Math.hypot(dx, dz), stepLen = w.speed * dt;
    if (d > 1e-4) w.goalRot = Math.atan2(dx, dz);
    if (d <= stepLen) { w.x = p.x; w.z = p.z; w.path.shift(); if (!w.path.length) w.arrive?.(); }
    else { w.x += dx / d * stepLen; w.z += dz / d * stepLen; }
    w.obj.position.x = w.x; w.obj.position.z = w.z; moving = true;
  }
  if (w.goalRot != null) {
    let diff = ((w.goalRot - w.rot + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    if (Math.abs(diff) < 0.01 || reduced()) { w.rot = w.goalRot; w.goalRot = null; } else { w.rot += diff * Math.min(1, dt * 12); moving = true; }
    w.obj.rotation.y = w.rot;
  }
  if (w.fadeTo != null) { const v = w.opacity + Math.sign(w.fadeTo - w.opacity) * dt * 3; if (Math.abs(w.fadeTo - v) < 0.05) { setOpacity(w, w.fadeTo); const f = w.onFaded; w.fadeTo = null; w.onFaded = null; f?.(); } else { setOpacity(w, v); moving = true; } }
  if (w.mixer && w.animLeft > 0) { w.mixer.update(dt); w.animLeft -= dt; moving = true; }
  return moving;
}
function fadeTo(w, v) { return new Promise((res) => { if (!w.obj || reduced()) { setOpacity(w, v); res(); return; } w.fadeTo = v; w.onFaded = res; kick(); }); }

/* ---------- Sounds: made with WebAudio, so there are no files. A door chime, a soft blip for a new ask, a dialogue
   tick. Muting is remembered. Nothing plays before you've touched the page, while it's hidden, or in another view;
   reduced motion drops the typing tick. The OS volume and mute apply as for any sound. */
let ac = null, heard = false, muted = store.get('muted', false);
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { heard = true; ac?.resume?.(); }, { capture: true });
function tone(notes) {
  if (muted || !heard || document.hidden || view !== 'cafe') return;
  try { ac = ac || new AudioContext(); } catch { return; }
  const t0 = ac.currentTime + 0.01;
  for (const n of notes) {
    const o = ac.createOscillator(), g = ac.createGain(); o.type = n.type || 'sine'; o.frequency.value = n.f;
    g.gain.setValueAtTime(0.0001, t0 + n.t); g.gain.exponentialRampToValueAtTime(n.g, t0 + n.t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.t + n.d);
    o.connect(g).connect(ac.destination); o.start(t0 + n.t); o.stop(t0 + n.t + n.d + 0.05);
  }
}
const chime = () => tone([{ f: 1318.5, t: 0, d: 0.6, g: 0.06 }, { f: 1046.5, t: 0.16, d: 0.8, g: 0.05 }]);
const blip = () => tone([{ f: 784, t: 0, d: 0.14, g: 0.04, type: 'triangle' }, { f: 1175, t: 0.07, d: 0.16, g: 0.035, type: 'triangle' }]);
const tick = () => { if (!reduced()) tone([{ f: 1500, t: 0, d: 0.03, g: 0.012, type: 'square' }]); };
function setMuted(v) { muted = v; store.set('muted', v); const b = $('#mute'); b.setAttribute('aria-pressed', String(v)); b.title = v ? 'Sound off (click to turn on)' : 'Sound on (click to mute)'; b.querySelector('.w').textContent = v ? 'Muted' : 'Sound'; }

/* ---------- The render loop: only while something moves ---------- */
const keys = new Set();
let inFrame = false;
function kick() { if (inFrame) { dirty = true; return; } // a frame in progress reschedules itself
  if (!raf && renderer && !document.hidden && view === 'cafe') { last = performance.now(); raf = requestAnimationFrame(frame); } }
function frame(t) {
  raf = 0; inFrame = true; const dt = Math.min(0.05, (t - last) / 1000); last = t;
  let more = stepPlayer(dt);
  more = camStep(dt) || more;
  for (const a of agents) if (a.obj) more = stepActor(a, dt) || more;
  if (player) { more = stepActor(player, dt) || more; if (meRing) meRing.position.set(player.x, 0.012, player.z); }
  renderer.render(scene, camera); frames.push(t); dirty = false;
  overlay(); inFrame = false;
  if (more || dirty) raf = requestAnimationFrame(frame);
}
setInterval(() => { // the dev readout: canvas frames in the last 10 s
  const now = performance.now(); frames = frames.filter((f) => now - f < 10000);
  const el = $('#frames'); el.textContent = `frames/10 s: ${frames.length}${raf ? ' · rendering' : ' · still'}`; el.classList.toggle('live', !!raf);
}, 1000);

/* ---------- Me: WASD / arrows, click to walk, Space to talk ---------- */
function stepPlayer(dt) {
  if (!player?.obj || dlgFor || !keys.size) return false;
  let dx = 0, dz = 0; // screen-relative: up is away from the camera
  const y = L.camera.yaw * D2R, fwd = [-Math.sin(y), -Math.cos(y)], right = [Math.cos(y), -Math.sin(y)];
  if (keys.has('up')) { dx += fwd[0]; dz += fwd[1]; } if (keys.has('down')) { dx -= fwd[0]; dz -= fwd[1]; }
  if (keys.has('right')) { dx += right[0]; dz += right[1]; } if (keys.has('left')) { dx -= right[0]; dz -= right[1]; }
  const d = Math.hypot(dx, dz); if (!d) return false;
  player.path = null; player.walkTok++; camLook = null; player.goHome = false;
  const s = 1.6 * dt, nx = player.x + dx / d * s, nz = player.z + dz / d * s;
  if (freeAt(nx, nz)) { player.x = nx; player.z = nz; } else if (freeAt(nx, player.z)) player.x = nx; else if (freeAt(player.x, nz)) player.z = nz;
  player.obj.position.set(player.x, 0, player.z); player.goalRot = Math.atan2(dx, dz); player.seated = false; setPose(player, 'walk'); player.animLeft = Infinity;
  return true;
}
function savePlayer() { if (player?.obj) store.set('me', { x: +player.x.toFixed(2), z: +player.z.toFixed(2), seated: !!player.seated }); }
function stopPlayer() { if (player?.obj && player.pose === 'walk' && !player.path) { setPose(player, 'idle'); savePlayer(); } }
const near = (w, r = 0.75) => agents.filter((a) => a.obj && a.state !== 'gone' && Math.hypot(a.x - w.x, a.z - w.z) < r).sort((p, q) => Math.hypot(p.x - w.x, p.z - w.z) - Math.hypot(q.x - w.x, q.z - w.z))[0];
async function goTalk(a) {
  camLook = null;
  if (!player?.obj) return talk(a);
  if (Math.hypot(a.x - player.x, a.z - player.z) > 0.7) {
    const [i, j] = nearestFree(a.x + Math.sin(a.rot) * 0.45, a.z + Math.cos(a.rot) * 0.45), p = centre(i, j);
    player.seated = false;
    const ok = await walkTo(player, p, { speed: 1.6 }); if (!ok) return;
    savePlayer();
  }
  player.goalRot = Math.atan2(a.x - player.x, a.z - player.z); setPose(player, 'idle');
  talk(a);
}
function sitAtMyTable() { player.seated = true; player.goHome = false; walkTo(player, { ...L.myTable.host }, { speed: 1.6, then: () => { setPose(player, 'sit'); savePlayer(); } }); }
async function goMachine(m) { // walk to the note over the door, then read it
  camLook = null;
  if (player?.obj && Math.hypot(player.x - L.door.x, player.z - (L.door.z + 0.5)) > 0.5) { player.seated = false; const ok = await walkTo(player, { x: L.door.x, z: L.door.z + 0.6 }, { speed: 1.6 }); if (!ok) return; }
  if (player?.obj) { player.goalRot = Math.PI; setPose(player, 'idle'); }
  talkMachine(m);
}

/* ---------- Moving agents to their planned spots ---------- */
async function go(a) {
  const tok = (a.goTok = (a.goTok || 0) + 1), ok = () => a.goTok === tok && a.obj;
  const s = a.spot;
  if (!a.obj) { if (a.loading) return; a.loading = true; await makeActor(a, a.char); a.loading = false;
    if (a.state === 'gone') { scene.remove(a.obj); return; }
    if (a.fresh) { putAt(a, L.street.enter); setOpacity(a, 0); a.fresh = false; chime(); await fadeTo(a, 1); }
    else if (a.spot) { const p = spotOf(a.spot, a); putAt(a, p); setPose(a, p.pose); setOpacity(a, fadeFor(a)); decorate(a); return; } }
  if (!ok()) return;
  if (!s) { await fadeTo(a, 0); if (ok()) a.obj.visible = false; return; }
  a.obj.visible = true; if (a.opacity < 0.45) await fadeTo(a, fadeFor(a));
  const p = spotOf(s, a);
  const done = await walkTo(a, p); if (!done || !ok()) return;
  setPose(a, a.say === 'thanks' ? 'wave' : p.pose); setOpacity(a, fadeFor(a)); decorate(a); kick();
}
async function leave(a) {
  a.goTok = (a.goTok || 0) + 1; const tok = a.goTok;
  if (a.obj) { setOpacity(a, 1); const ok = await walkTo(a, L.street.leave); if (!ok || a.goTok !== tok) return; chime(); await fadeTo(a, 0); scene.remove(a.obj); a.obj = null; }
  a.btn?.remove(); a.btn = null; overlay();
}

/* ---------- The DOM overlay: a focusable, named stand-in over every character, with its head marker and name tag ---------- */
const chars = $('#chars'), qsign = $('#qsign'), v3 = new THREE.Vector3();
function project(x, y, z) { v3.set(x, y, z).project(camera); const r = canvas.getBoundingClientRect(); return { x: (v3.x + 1) / 2 * r.width, y: (1 - v3.y) / 2 * r.height }; }
function ensureBtn(a) {
  if (a.btn) return a.btn;
  const b = document.createElement('button'); b.type = 'button'; b.className = 'ch'; b.dataset.id = a.id;
  b.innerHTML = '<span class="over"><span class="tag"></span><span class="mk"></span></span>'; chars.appendChild(b); a.btn = b; return b;
}
const ORD = ['1st', '2nd', '3rd'];
const ordinal = (i) => ORD[i] || `${i + 1}th`;
function doing(a) {
  const s = a.spot;
  if (a.say === 'thanks') return 'saying thanks';
  if (!s) return a.state === 'ask' ? `in line, ${ordinal(queueOrder().indexOf(a))}` : a.state === 'archived' ? 'outside' : a.state === 'busy' ? 'working' : 'relaxing';
  if (s.k === 'queue') return `${ordinal(s.i)} in line`;
  if (s.k === 'table') return 'at your table';
  if (s.k === 'window') return 'outside, archived';
  if (a.state === 'busy') return s.k === 'counter' ? 'working at the counter' : 'working at a table';
  return s.k === 'couch' ? 'relaxing on the couch' : s.k === 'counter' ? 'having a coffee at the counter' : 'relaxing at a table';
}
function decorate(a) {
  if (!a.obj || a.state === 'gone') return;
  const b = ensureBtn(a), s = a.spot, mk = b.querySelector('.mk');
  b.querySelector('.tag').innerHTML = `<span class="cn">${esc(a.char.name)}</span><b>${esc(a.name)}</b><span class="mach">${esc(a.machine)}</span>`;
  let label = `${a.char.name}: ${a.name} on ${a.machine}, ${doing(a)}`;
  mk.className = 'mk';
  if (a.say === 'thanks') { mk.classList.add('thanks'); mk.textContent = 'Thanks!'; }
  else if (s?.k === 'table') { mk.classList.add('talk'); mk.textContent = '…'; label += '. Press Enter to talk.'; }
  else if (a.state === 'ask') {
    const k = kindOf(a.ask), m = waitMin(a.ask), rank = s?.k === 'queue' ? s.i : -1;
    mk.classList.add('ask'); if (!a.ask.blocked) mk.classList.add('ahead'); if (isLate(a.ask)) mk.classList.add('late');
    mk.innerHTML = `${rank >= 0 ? `<i class="rk">${rank + 1}</i>` : ''}<span class="bang">!</span>${esc(k.short)}<span class="w">· ${m ? m + 'm' : 'now'}</span>`;
    label += `, ${k.long}, ${k.why}, waiting ${m} minute${m === 1 ? '' : 's'}. Press Enter to ${rank === 0 ? 'call it to your table' : 'walk over and talk'}.`;
  }
  else if (machinesOut.has(a.machine)) { mk.classList.add('away'); mk.textContent = 'offline'; label += `, offline: ${a.machine} is signed out`; }
  else if (a.state === 'busy') { mk.classList.add('busy'); mk.innerHTML = '<span></span><span></span><span></span>'; }
  else if (a.state === 'idle') { mk.classList.add('idle'); mk.textContent = 'z'; }
  else if (a.state === 'archived') { mk.classList.add('away'); mk.textContent = 'away'; }
  b.className = `ch${selected === a.id ? ' sel' : ''}`;
  if (selected === a.id) label += ' Selected for the mockup controls.';
  b.setAttribute('aria-label', label);
}
function overlay() {
  if (!camera) return;
  const hot = player?.obj && !dlgFor ? near(player) : null;
  for (const a of agents) {
    if (!a.btn) continue;
    if (!a.obj || !a.obj.visible) { a.btn.hidden = true; continue; }
    a.btn.hidden = false;
    const y0 = a.obj.position.y, f = project(a.x, y0, a.z), h = project(a.x, y0 + 0.82 * CHAR_K, a.z), ht = Math.max(24, f.y - h.y), w = ht * 0.62;
    a.btn.style.cssText = `width:${w}px;height:${ht}px;transform:translate(${f.x - w / 2}px,${f.y - ht}px);z-index:${Math.round(f.y)};opacity:${a.state === 'archived' ? 0.85 : 1}`;
    a.btn.classList.toggle('near', a === hot);
  }
  if (player?.obj) {
    const b = player.btn || (player.btn = Object.assign(document.createElement('button'), { type: 'button', className: 'ch me', innerHTML: '<span class="over"><span class="tag"><b>You</b><span class="mach">the host</span></span></span>' }));
    if (!b.isConnected) { b.setAttribute('aria-label', 'You. Arrow keys or WASD walk you; Space or Enter talks to whoever is next to you.'); b.tabIndex = -1; chars.appendChild(b); }
    const f = project(player.x, 0, player.z), h = project(player.x, 0.82 * CHAR_K, player.z), ht = f.y - h.y, w = ht * 0.62;
    b.style.cssText = `width:${w}px;height:${ht}px;transform:translate(${f.x - w / 2}px,${f.y - ht}px);z-index:${Math.round(f.y)}`;
  }
  const mn = $('#mnote'), mOut = [...machinesOut.keys()];
  mn.hidden = !mOut.length;
  if (mOut.length) { const np = project(L.door.note.x, L.door.note.y, L.door.note.z); mn.style.transform = `translate(${np.x}px, ${np.y}px) translate(-50%, -100%)`; mn.style.zIndex = Math.round(np.y) + 2; }
  const sp = project(L.myTable.sign.x, 0, L.myTable.sign.z), sh = project(L.myTable.sign.x, 0.42, L.myTable.sign.z), k = (sp.y - sh.y) / 44;
  qsign.style.transform = `translate(${sp.x - 17}px, ${sp.y - 44}px) scale(${k.toFixed(3)})`; qsign.style.zIndex = Math.round(sp.y);
  if (!$('#key').hasAttribute('hidden')) drawKey();
}
function reorder() { // tab order: the line's sign, the line in order, your table, then everyone else
  const rank = (a) => { const s = a.spot; return s ? { queue: 0, table: 100, seats: 200, couch: 300, counter: 400, window: 500 }[s.k] + s.i : 1e4 + a.n; };
  const want = [qsign, ...agents.filter((a) => a.btn).sort((x, y) => rank(x) - rank(y)).map((a) => a.btn)], cur = [...chars.children].filter((e) => e !== player?.btn);
  if (want.length === cur.length && want.every((e, i) => cur[i] === e)) return;
  const f = document.activeElement; want.forEach((e) => chars.appendChild(e)); if (player?.btn) chars.appendChild(player.btn);
  if (f && f !== document.activeElement && f.isConnected) f.focus({ preventScroll: true });
}

/* ---------- After every change: plan, move, and redraw everything around the scene ---------- */
let liveTimer = 0, lastNote = '';
function sync(note) {
  const t = plan();
  for (const a of agents) {
    if (a.state === 'gone') continue;
    const s = t.get(a.id) || null, moved = !same(s, a.spot) || !a.obj || a.fresh;
    a.spot = s;
    if (moved) go(a); else decorate(a);
  }
  renderNote(); reorder(); renderSign(); renderMore(); renderSide(); renderQuests(); renderControls(); overlay();
  if (dlgFor && !dlgFor.startsWith('m:') && !byId(dlgFor)) closeDlg();
  if (note) lastNote = note;
  clearTimeout(liveTimer); liveTimer = setTimeout(renderLive, 350);
  kick();
}
function renderNote() {
  const mOut = [...machinesOut]; if (!mOut.length) return;
  const [m, since] = mOut[0], n = agents.filter((a) => a.machine === m && a.state !== 'gone').length, w = Math.max(0, Math.round((Date.now() - since) / 60000));
  $('#mnote').innerHTML = `<b>${esc(m)}</b> signed out<span>${w}m · ${n} agent${n === 1 ? '' : 's'} can't be read</span>`;
  $('#mnote').setAttribute('aria-label', `A note on the door: ${m} is signed out, ${w} minutes. ${n} agent${n === 1 ? '' : 's'} can't be read. Press Enter to walk over and sign in.`);
}
function renderSign() {
  const line = queueOrder(), first = line[0];
  $('#qn').textContent = line.length;
  qsign.setAttribute('aria-label', line.length ? `The line to your table: ${line.length} waiting. Press Enter to call the first, ${first.name}, to your table.` : 'The line to your table: nobody waiting.');
}
function summary() {
  const line = queueOrder();
  const parts = [line.length ? `${line.length} waiting in line: ${line.map((a) => `${a.name}, ${kindOf(a.ask).short.toLowerCase()}`).join('; ')}.` : 'Nobody in line.'];
  for (const m of machinesOut.keys()) parts.push(`${m} is signed out; a note is on the door.`);
  if (atTable) parts.push(`At your table: ${byId(atTable).name}.`);
  const n = (st) => agents.filter((a) => a.state === st).length;
  const bits = [[n('busy'), 'working'], [n('idle'), 'relaxing'], [n('archived'), `outside (${Math.min(n('archived'), archShown, L.window.spots.length)} by the window)`]].filter(([c]) => c).map(([c, w]) => `${c} ${w}`);
  if (bits.length) parts.push(bits.join(', ') + '.');
  const more = agents.filter((a) => a.state !== 'gone' && a.state !== 'archived' && !a.spot).length;
  if (more) parts.push(`${more} more inside, out of view.`);
  return parts.join(' ');
}
function renderLive() {
  const text = (lastNote ? lastNote + ' ' : '') + summary(); lastNote = '';
  $('#live').textContent = text; $('#said').innerHTML = `<b>Screen reader hears:</b> ${esc(text)}`;
}
function renderMore() {
  const rest = agents.filter((a) => a.state !== 'gone' && a.state !== 'archived' && !a.spot), b = $('#more');
  b.hidden = !rest.length; b.textContent = `+${rest.length} more inside`;
  if (!rest.length) toggleMore(false);
  $('#morelist').innerHTML = `<h3>More inside, out of view (${rest.length})</h3><ul>${rest.map((a) => `<li><b>${esc(a.name)}</b><span class="mach">${esc(a.machine)}</span><span class="s">${esc(a.char.name)} · ${esc(doing(a))}</span>${a.state === 'ask' ? `<button class="chip" data-talk="${a.id}">Talk</button>` : ''}</li>`).join('')}</ul>`;
}
function toggleMore(open) { $('#more').setAttribute('aria-expanded', String(open)); $('#morelist').hidden = !open; }
function renderSide() {
  const asks = [...(atTable ? [byId(atTable)] : []), ...queueOrder()], live = agents.filter((a) => a.state !== 'gone');
  const word = { busy: 'Working', idle: 'Idle', ask: 'Needs you', archived: 'Archived' };
  $('#side').innerHTML = `<div class="grp"><span>Needs you</span><span class="cnt">${asks.length + machinesOut.size}</span></div>` +
    [...machinesOut].map(([m, t]) => `<div class="item"><div class="top"><span class="dot ask"></span><span class="name">${esc(m)}</span><span class="end">${Math.round((Date.now() - t) / 60000)}m</span></div><div class="snip">Machine signed out</div></div>`).join('') +
    asks.map((a) => `<div class="item"><div class="top"><span class="dot ask"></span><span class="name">${esc(a.name)}</span><span class="end">${waitMin(a.ask)}m</span></div><div class="snip">${esc(kindOf(a.ask).long)}${a.id === atTable ? ' · at your table' : ''}</div></div>`).join('') +
    `<div class="grp"><span>Agents</span><span class="cnt">${live.length}</span></div>` +
    live.slice(0, 14).map((a) => `<div class="item"><div class="top"><span class="dot ${a.state}"></span><span class="name">${esc(a.name)}</span><span class="end">${word[a.state]}</span></div></div>`).join('') +
    (live.length > 14 ? `<div class="item"><div class="snip">and ${live.length - 14} more</div></div>` : '');
}

/* ---------- The quest log: my open asks, in the line's order ---------- */
function renderQuests() {
  const list = [...(atTable ? [byId(atTable)] : []), ...queueOrder()];
  const ms = [...machinesOut];
  $('#qcount').textContent = list.length + ms.length;
  $('#quests').innerHTML = `<h3>Quests <span>· ${list.length + ms.length} open · blocked first, then by ${sortOrder === 'oldest' ? 'Oldest' : 'Newest'}</span></h3>` + (list.length + ms.length ? `<ol>${ms.map(([m, t]) => `<li><button type="button" data-mquest="${esc(m)}"><span class="n">!</span><b>${esc(m)}</b><span class="t">${Math.round((Date.now() - t) / 60000)}m</span><span class="k">Machine signed out: its agents can't be read. The note is on the door.</span></button></li>`).join('')}${list.map((a, i) => {
    const k = kindOf(a.ask);
    return `<li class="${a.ask.blocked ? '' : 'ahead'}"><button type="button" data-quest="${a.id}"><span class="n">${a.id === atTable ? '★' : i + (atTable ? 0 : 1)}</span><b>${esc(a.name)}</b><span class="t">${waitMin(a.ask)}m</span><span class="k">${esc(k.long)}: ${esc(a.ask.q.replace(/`/g, ''))}</span></button></li>`;
  }).join('')}</ol>` : '<p class="none">Nothing waiting on you. Enjoy your coffee.</p>');
}
function toggleQuests(open = $('#quests').hidden) { $('#quests').hidden = !open; $('#questbtn').setAttribute('aria-expanded', String(open)); if (open) $('#quests button')?.focus(); }

/* ---------- The dialogue box ---------- */
const dlg = $('#dlg'), portraits = new Map();
let dlgFor = null, typing = 0;
async function portrait(a) { // render the character's face once, with the main renderer, into an image
  const key = a.char.id; if (portraits.has(key)) return portraits.get(key);
  const job = (async () => {
    if (!CAST?.build) return null;
    const b = await CAST.build(deps, a.char), s = new THREE.Scene(), cam = new THREE.PerspectiveCamera(30, 1, 0.05, 10), rt = new THREE.WebGLRenderTarget(192, 192);
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    s.add(new THREE.HemisphereLight(0xfff4e2, 0x8a6a50, 2.2)); const d = new THREE.DirectionalLight(0xffffff, 1.8); d.position.set(1, 2, 3); s.add(d, b.object);
    b.play('idle', 0); b.mixer?.update(0.3);
    const box = new THREE.Box3().setFromObject(b.object), hgt = box.max.y; cam.position.set(0.25, hgt * 0.78, 1.25); cam.lookAt(0, hgt * 0.72, 0);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(s, cam); renderer.setRenderTarget(null);
    const px = new Uint8Array(192 * 192 * 4); renderer.readRenderTargetPixels(rt, 0, 0, 192, 192, px); rt.dispose();
    const cv = document.createElement('canvas'); cv.width = cv.height = 192; const x = cv.getContext('2d'), img = x.createImageData(192, 192);
    for (let row = 0; row < 192; row++) img.data.set(px.subarray(row * 768, row * 768 + 768), (191 - row) * 768);
    x.putImageData(img, 0, 0); dirty = true; kick(); return cv.toDataURL();
  })().catch(() => null);
  portraits.set(key, job); return job;
}
function choicesFor(a) {
  const ask = a.ask, c = [];
  if (ask) {
    if (ask.kind === 'question-prompt') ask.options.forEach((o, i) => c.push({ label: o, act: () => answer(a, o), pri: !i }));
    else if (ask.kind === 'permission') c.push({ label: 'Yes', act: () => answer(a, 'Yes'), pri: true }, { label: 'No', act: () => answer(a, 'No') });
    else if (ask.kind === 'review') c.push({ label: 'Open review', act: () => { say('Would open the review (mockup).'); answer(a, 'Reviewed'); }, pri: true });
    c.push({ label: 'Reply…', act: () => openReply(a) }, { label: 'Open thread', act: () => say(`Would open ${a.name}'s thread at this ask (mockup).`), ghost: true }, { label: 'Mark handled', act: () => handled(a), ghost: true }, { label: 'Later', act: () => closeDlg(), ghost: true });
  } else {
    c.push({ label: 'Open thread', act: () => say(`Would open ${a.name}'s thread (mockup).`) });
    if (a.state === 'archived') c.push({ label: 'Come back inside', act: () => { closeDlg(); a.state = 'busy'; sync(`${a.name} came back in.`); } });
    else c.push({ label: 'Archive', act: () => { closeDlg(); a.state = 'archived'; a.archivedAt = Date.now(); sync(`${a.name} stepped outside (archived).`); } });
    c.push({ label: 'Bye', act: () => closeDlg(), ghost: true });
  }
  return c;
}
function smallTalk(a) {
  if (a.state === 'busy') return `Heads down on ${a.name}, over on ${a.machine}. Nothing for you yet, I'll shout when there is.`;
  if (a.state === 'archived') return 'Just getting some air. Bring me back in whenever you need me.';
  return `All done for now on ${a.name}. Having a coffee, nothing waiting on you.`;
}
function openDlg(o) {
  dlgFor = o.id; clearInterval(typing);
  dlg.innerHTML = `<div class="por" id="dlg-por" aria-hidden="true">${o.por}</div>
    <div class="main">
      <div class="plate"><h2 id="dlg-name">${esc(o.title)}</h2><span class="who">${o.who}</span><button class="x" data-x>Close <kbd>Esc</kbd></button></div>
      ${o.kind || ''}
      <div class="say"><span class="sr">${esc(o.text)}</span><span aria-hidden="true" class="typed"></span><span class="caret" aria-hidden="true"></span><span class="skip" aria-hidden="true">any key to skip</span></div>
      <div class="rest" hidden>${o.rest || ''}
        <ol class="choices" aria-label="Choices">${o.choices.map((c, i) => `<li><button type="button" data-c="${i}" data-n="${i + 1}" class="${c.pri ? 'pri' : ''}${c.ghost ? ' ghost' : ''}">${esc(c.label)}</button></li>`).join('')}</ol>
        ${o.reply ? `<div class="reply" hidden><textarea rows="1" aria-label="Reply to ${esc(o.reply)}" placeholder="Reply to ${esc(o.reply)}. Enter to send, Shift+Enter for a new line"></textarea><button class="send" data-send>Send</button></div>` : ''}
      </div>
    </div>
    <div class="voicebar"><button class="mic" disabled aria-label="Talk out loud (voice mode, later)" title="Voice mode comes later"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="5.5" y="1.8" width="5" height="8" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.3 7.6a4.7 4.7 0 0 0 9.4 0M8 12.3v2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button><span class="talkind" aria-hidden="true"><i></i><i></i><i></i></span><span>Voice mode comes later: a mic and a talking indicator go here.</span></div>`;
  dlg.hidden = false; dlg._choices = o.choices;
  if (player?.obj) player.goHome = !player.seated; // talking away from my table: walk back when it's over
  const typed = dlg.querySelector('.typed'), text = o.text;
  const finish = () => { clearInterval(typing); typing = 0; typed.textContent = text; dlg.querySelector('.caret')?.remove(); dlg.querySelector('.skip')?.remove(); dlg.querySelector('.rest').hidden = false; dlg.querySelector('.choices button')?.focus({ preventScroll: true }); };
  dlg._finish = finish;
  if (reduced()) finish(); else { let n = 0; typing = setInterval(() => { n += 2; typed.textContent = text.slice(0, n); if (n % 6 === 0) tick(); if (n >= text.length) finish(); }, 28); dlg.querySelector('.x').focus({ preventScroll: true }); }
  kick(); overlay();
}
/* The character's own opener (characters.js samples): [1] when it's blocked on you, [2] when something failed, [0] otherwise. */
const opener = (a) => { const sm = a.char.samples || (a.char.sample ? [a.char.sample] : []), i = a.ask.kind === 'failure' ? 2 : a.ask.blocked ? 1 : 0; return sm[i] || sm[0] || ''; };
function talk(a) {
  if (!a || a.state === 'gone') return;
  const k = a.ask && kindOf(a.ask), late = a.ask && isLate(a.ask);
  openDlg({ id: a.id, title: a.char.name, por: esc(a.char.name[0]), reply: a.name,
    who: `<b>${esc(a.name)}</b><span class="mach">${esc(a.machine)}</span>`,
    kind: a.ask ? `<div class="kind${late ? ' l' : ''}">! ${esc(k.long)}<span class="why">· ${esc(k.why)} · ${waitMin(a.ask)}m</span></div>` : '',
    text: a.ask ? a.ask.q.replace(/`/g, '') : smallTalk(a),
    rest: a.ask ? `${opener(a) ? `<div class="voice">“${esc(opener(a))}”</div>` : ''}<div class="md">${md(a.ask.md)}</div>` : `<div class="voice" title="${esc(a.char.voice)}">${esc(a.char.role || '')}${a.char.personality ? ' · ' + esc(a.char.personality) : ''}</div>`,
    choices: choicesFor(a) });
  portrait(a).then((src) => { if (src && dlgFor === a.id) $('#dlg-por').innerHTML = `<img alt="" src="${src}">`; });
  if (player?.obj) a.goalRot = Math.atan2(player.x - a.x, player.z - a.z);
}
function talkMachine(m) {
  if (!machinesOut.has(m)) return;
  const n = agents.filter((a) => a.machine === m && a.state !== 'gone').map((a) => a.name);
  openDlg({ id: 'm:' + m, title: m, who: '<span class="mach">AWS SSM</span><span>a note on the door</span>',
    por: '<svg viewBox="0 0 16 16" width="54" height="54" aria-hidden="true"><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    kind: `<div class="kind">! Machine signed out<span class="why">· its agents can't be read · ${Math.round((Date.now() - machinesOut.get(m)) / 60000)}m</span></div>`,
    text: `${m} is signed out of AWS. ${n.length ? `${n.join(', ')} can't be read until you sign in.` : 'Sign in to read its agents.'}`,
    choices: [{ label: 'Sign in to AWS', pri: true, act: () => { closeDlg(); say(`Would open the AWS sign-in for ${m} (mockup); signing in…`); setTimeout(() => signIn(m), 1400); } },
      { label: "I've signed in", act: () => { closeDlg(); signIn(m); } }, { label: 'Later', ghost: true, act: () => closeDlg() }] });
}
function openReply(a) { const r = dlg.querySelector('.reply'); r.hidden = false; r.querySelector('textarea').focus(); }
function closeDlg() {
  if (!dlgFor) return; const a = byId(dlgFor); dlgFor = null; clearInterval(typing); dlg.hidden = true;
  if (a?.btn && dlg.contains(document.activeElement)) a.btn.focus({ preventScroll: true }); else if (dlg.contains(document.activeElement)) $('#scene').focus({ preventScroll: true });
  if (a?.spot) { const p = spotOf(a.spot, a); if (p.rot != null) a.goalRot = p.rot * D2R; }
  if (player?.goHome) { player.goHome = false; setTimeout(() => { if (!dlgFor && !keys.size && !player.seated) sitAtMyTable(); }, 350); }
  overlay(); kick();
}
dlg.addEventListener('click', (e) => {
  if (typing) { dlg._finish(); return; }
  if (e.target.closest('[data-x]')) return closeDlg();
  const b = e.target.closest('[data-c]'); if (b) return dlg._choices[+b.dataset.c].act();
  if (e.target.closest('[data-send]')) { const v = dlg.querySelector('textarea').value.trim(); if (v) answer(byId(dlgFor), v); }
});

/* ---------- Transitions ---------- */
const eligible = { ask: (a) => a.state === 'busy' || a.state === 'idle', archive: (a) => a.state === 'busy' || a.state === 'idle', back: (a) => a.state === 'archived', end: (a) => ['busy', 'idle', 'archived'].includes(a.state) };
const target = (kind) => { const s = byId(selected); return s && eligible[kind](s) ? s : agents.find(eligible[kind]); };
function say(text) { const t = $('#toast'); t.textContent = text; t.classList.add('on'); clearTimeout(say.t); say.t = setTimeout(() => t.classList.remove('on'), 2600); }
const DO = {
  newAgent() {
    const name = POOL.find((n) => !agents.some((a) => a.name === n && a.state !== 'gone')); if (!name) return;
    const old = agents.find((a) => a.name === name); if (old) agents.splice(agents.indexOf(old), 1);
    addAgent(name, MACHINES[hash(name) % 3], 'busy', { fresh: true }); sync(`${name} walked in.`);
  },
  newAsk() { const a = target('ask'); if (!a) return; a.state = 'ask'; a.ask = makeAsk(askTurn++, 0); blip(); sync(`${a.name} joined the line: ${kindOf(a.ask).short.toLowerCase()}.`); },
  ack() { const a = queueOrder()[0]; if (a) acknowledge(a); },
  answer() { const a = byId(dlgFor) || byId(atTable); if (a?.ask) answer(a, a.ask.options[0] || 'Sounds good, carry on.'); },
  archive() { const a = target('archive'); if (!a) return; a.state = 'archived'; a.archivedAt = Date.now(); if (selected === a.id) selected = null; if (dlgFor === a.id) closeDlg(); sync(`${a.name} stepped outside (archived).`); },
  back() { const a = target('back'); if (!a) return; a.state = 'busy'; sync(`${a.name} came back in.`); },
  end() { const a = target('end'); if (!a) return; a.state = 'gone'; a.spot = null; if (selected === a.id) selected = null; if (dlgFor === a.id) closeDlg(); leave(a); sync(`${a.name} ended and left.`); },
  fill() {
    let i = 0;
    const step = () => { const name = POOL.find((n) => !agents.some((a) => a.name === n)); if (!name || i++ >= 16) return;
      const st = ['busy', 'idle', 'ask', 'busy'][i % 4]; addAgent(name, MACHINES[i % 3], st, { fresh: true, ask: st === 'ask' ? i : null, mins: i }); if (st === 'ask') blip(); sync(`${name} walked in.`); setTimeout(step, 220); };
    step();
  },
  story() {
    const steps = ['newAgent', 'newAsk', 'ack', 'answer', 'archive', 'back', 'end'], b = $('[data-do="story"]'); b.disabled = true;
    steps.forEach((s, i) => setTimeout(() => { DO[s](); if (i === steps.length - 1) b.disabled = false; }, i * 2600));
  },
  signout() { const m = 'ec2-builder'; if (machinesOut.has(m)) return signIn(m); machinesOut.set(m, Date.now()); blip(); refade(m); sync(`${m} signed out; a note went up on the door.`); },
  reset() { store.clear(); location.reload(); },
};
function signIn(m) { if (!machinesOut.delete(m)) return; refade(m); if (dlgFor === 'm:' + m) closeDlg(); sync(`${m} signed back in; its agents can be read again.`); }
function refade(m) { for (const a of agents) if (a.machine === m && a.obj && a.state !== 'gone') { setOpacity(a, fadeFor(a)); decorate(a); } kick(); }
function acknowledge(a) {
  atTable = a.id; selected = null; sync(`${a.name} came to your table.`);
  if (player?.obj && !player.seated) sitAtMyTable();
  talk(a);
}
function thank(a, note) { a.say = 'thanks'; a.hold = true; sync(note); if (a.obj) setPose(a, 'wave'); decorate(a); setTimeout(() => { a.say = null; a.hold = false; sync(); }, 1500); }
function answer(a, text) {
  if (!a || a.state !== 'ask') return;
  a.state = 'busy'; a.ask = null; if (atTable === a.id) atTable = null; closeDlg();
  thank(a, `You answered ${a.name} ("${text}"). It said thanks and went back to work.`);
}
function handled(a) {
  if (!a || a.state !== 'ask') return;
  a.state = 'idle'; a.ask = null; if (atTable === a.id) atTable = null; closeDlg();
  thank(a, `Marked ${a.name} handled. It said thanks and went to relax.`);
}

/* ---------- Input ---------- */
function onChar(a) {
  if (!a) return;
  if (a.spot?.k === 'queue' && a.spot.i === 0) return acknowledge(a);
  if (a.spot?.k === 'table') return talk(a);
  if (a.state === 'ask') return goTalk(a);
  selected = selected === a.id ? null : a.id; sync(); goTalk(a);
}
chars.addEventListener('focusin', (e) => { const el = e.target.closest('.ch:not(.me)'); const a = el && byId(el.dataset.id); if (a && camMode === 'follow') { camLook = a; kick(); } });
chars.addEventListener('click', (e) => { const el = e.target.closest('.ch:not(.me)'); if (el) onChar(byId(el.dataset.id)); });
qsign.addEventListener('click', () => DO.ack());
$('#questbtn').addEventListener('click', () => toggleQuests());
$('#mnote').addEventListener('click', () => { const m = [...machinesOut.keys()][0]; if (m) goMachine(m); });
$('#mute').addEventListener('click', () => setMuted(!muted));
$('#archShown').addEventListener('change', (e) => { archShown = Math.max(0, Math.min(L.window.spots.length, +e.target.value || 0)); e.target.value = archShown; store.set('archShown', archShown); sync(`Showing ${archShown} archived outside.`); });
$('#quests').addEventListener('click', (e) => { const mb = e.target.closest('[data-mquest]'); if (mb) { toggleQuests(false); goMachine(mb.dataset.mquest); return; } const b = e.target.closest('[data-quest]'); if (!b) return; toggleQuests(false); const a = byId(b.dataset.quest); a.id === atTable ? talk(a) : goTalk(a); });
$('#more').addEventListener('click', () => toggleMore($('#morelist').hidden));
$('#morelist').addEventListener('click', (e) => { const b = e.target.closest('[data-talk]'); if (b) { toggleMore(false); acknowledge(byId(b.dataset.talk)); } });
const ray = new THREE.Raycaster(), floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
canvas.addEventListener('click', (e) => { // click the floor to walk there
  if (!player?.obj || dlgFor) return;
  const r = canvas.getBoundingClientRect(), p = new THREE.Vector3();
  ray.setFromCamera(new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  if (!ray.ray.intersectPlane(floorPlane, p)) return;
  const host = L.myTable.host;
  if (Math.hypot(p.x - host.x, p.z - host.z) < 0.3) return sitAtMyTable();
  camLook = null; player.seated = false; player.goHome = false; walkTo(player, { x: p.x, z: p.z }, { speed: 1.6, then: () => { setPose(player, 'idle'); savePlayer(); } });
});
const KEYMAP = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', w: 'up', s: 'down', a: 'left', d: 'right', W: 'up', S: 'down', A: 'left', D: 'right' };
const inField = (t) => t.matches?.('textarea, input');
document.addEventListener('keydown', (e) => {
  if (view !== 'cafe') return;
  if ((e.metaKey || e.ctrlKey) && /^[1-4]$/.test(e.key)) { e.preventDefault(); setView(['home', 'overview', 'focus', 'cafe'][e.key - 1]); return; }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (dlgFor) {
    if (e.key === 'Escape') { e.preventDefault(); closeDlg(); return; }
    if (typing) { e.preventDefault(); dlg._finish(); return; }
    if (inField(e.target)) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); dlg.querySelector('[data-send]').click(); } return; }
    const bs = [...dlg.querySelectorAll('.choices button')], i = bs.indexOf(document.activeElement);
    if (/^[1-9]$/.test(e.key) && bs[+e.key - 1]) { e.preventDefault(); bs[+e.key - 1].click(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length]?.focus(); }
    return;
  }
  if (e.key === 'Escape') { if (!$('#morelist').hidden) { toggleMore(false); $('#more').focus(); } else if (!$('#quests').hidden) { toggleQuests(false); $('#questbtn').focus(); } return; }
  if (inField(e.target) || !$('#scene').contains(e.target) && e.target !== document.body) return;
  if (e.key === 'q' || e.key === 'Q') { e.preventDefault(); toggleQuests(); return; }
  if (KEYMAP[e.key] && !e.target.closest?.('.quests, .morelist')) { e.preventDefault(); keys.add(KEYMAP[e.key]); kick(); return; }
  if ((e.key === ' ' || e.key === 'Enter') && (e.target === $('#scene') || e.target === document.body)) {
    e.preventDefault(); const a = player?.obj && near(player, 0.9);
    if (a) onChar(a); else if (player?.obj && Math.hypot(player.x - L.myTable.host.x, player.z - L.myTable.host.z) < 0.9) sitAtMyTable();
  }
});
document.addEventListener('keyup', (e) => { if (KEYMAP[e.key]) { keys.delete(KEYMAP[e.key]); if (!keys.size) stopPlayer(); } });
window.addEventListener('blur', () => { keys.clear(); stopPlayer(); });
document.querySelector('.demo').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.do) return DO[b.dataset.do]();
  if (b.dataset.sort) { sortOrder = b.dataset.sort; document.querySelectorAll('[data-sort]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); sync(`The line is now by ${sortOrder === 'oldest' ? 'Oldest' : 'Newest'}.`); return; }
  const t = b.dataset.tog, on = b.getAttribute('aria-pressed') !== 'true'; if (!t) return;
  b.setAttribute('aria-pressed', String(on));
  if (t === 'key') { $('#key').toggleAttribute('hidden', !on); overlay(); }
  if (t === 'names') $('#scene').classList.toggle('names', on);
  if (t === 'rm') { document.documentElement.classList.toggle('rm', on); for (const w of [...agents, player]) if (w?.obj && w.path) { putAt(w, w.path[w.path.length - 1]); w.path = []; w.arrive?.(); } }
  if (t === 'dark') { document.documentElement.dataset.theme = on ? 'dark' : 'light'; themePinned = true; applyLights(); }
  if (t === 'whole') { camMode = on ? 'whole' : 'follow'; applyCamera(); }
});
function renderControls() {
  $('[data-do="signout"]').textContent = machinesOut.has('ec2-builder') ? 'ec2-builder signs in' : 'Sign out ec2-builder';
  const dis = { newAsk: !target('ask'), ack: !queueOrder().length, answer: !(byId(dlgFor)?.ask || atTable), archive: !target('archive'), back: !target('back'), end: !target('end') };
  for (const [k, v] of Object.entries(dis)) $(`[data-do="${k}"]`).disabled = v;
  const s = byId(selected);
  $('#acting').textContent = s ? `Acting on: ${s.name} (click it again to clear)` : 'Click a character to pick who Archive, End and New ask act on';
}

/* ---------- Views, pausing, theme ---------- */
function setPaused() {
  const p = document.hidden || view !== 'cafe';
  document.documentElement.classList.toggle('paused', p);
  if (p) { cancelAnimationFrame(raf); raf = 0; keys.clear(); } else kick();
}
function setView(v) {
  view = v;
  document.querySelectorAll('.views button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
  $('#scene').hidden = v !== 'cafe'; $('#otherview').hidden = v === 'cafe';
  $('#ovname').textContent = { home: 'Home', overview: 'Overview', focus: 'Focus' }[v] || '';
  setPaused(); if (v === 'cafe') fitCamera();
}
document.querySelector('.views').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); });
document.addEventListener('keydown', (e) => { if (view !== 'cafe' && (e.metaKey || e.ctrlKey) && /^[1-4]$/.test(e.key)) { e.preventDefault(); setView(['home', 'overview', 'focus', 'cafe'][e.key - 1]); } });
document.addEventListener('visibilitychange', () => { setPaused(); if (document.hidden) savePlayer(); });
addEventListener('pagehide', savePlayer);
let themePinned = false;
const darkMq = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { if (themePinned) return; document.documentElement.dataset.theme = darkMq.matches ? 'dark' : 'light'; $('[data-tog="dark"]').setAttribute('aria-pressed', String(darkMq.matches)); applyLights(); };
darkMq.addEventListener('change', applyTheme);
if (matchMedia('(prefers-reduced-motion: reduce)').matches) { document.documentElement.classList.add('rm'); $('[data-tog="rm"]').setAttribute('aria-pressed', 'true'); }

/* ---------- The layout key, and the spec section's floor plan ---------- */
function drawKey() {
  const k = $('#key'), r = canvas.getBoundingClientRect(); k.setAttribute('viewBox', `0 0 ${r.width} ${r.height}`);
  const pt = (w, label, dy = 16) => { const p = project(w.x, 0, w.z); return `<circle cx="${p.x}" cy="${p.y}" r="4.5" class="pt"/><text x="${p.x}" y="${p.y + dy}" text-anchor="middle">${label}</text>`; };
  let s = pt(L.door, 'door', -10) + pt(L.street.enter, 'street.enter', -10) + `<path d="M${L.queue.map((w) => { const p = project(w.x, 0, w.z); return `${p.x} ${p.y}`; }).join('L')}" class="ln"/>`;
  L.window.spots.forEach((w, i) => { s += pt(w, `window.spots[${i}]`, i % 2 ? -12 : 16); });
  L.queue.forEach((w, i) => { s += pt(w, i ? String(i) : 'queue[0]', 14); });
  s += pt(L.myTable.host, 'myTable.host', 26) + pt(L.myTable.guest, 'myTable.guest', -12) + pt(L.myTable.sign, 'sign', 16);
  L.seats.forEach((w, i) => { s += pt(w, `seats[${i}]`, i % 2 ? 16 : -10); });
  L.couch.forEach((w, i) => { s += pt(w, `couch[${i}]`); });
  L.counter.forEach((w, i) => { s += pt(w, `counter[${i}]`, i % 2 ? 16 : 28); });
  k.innerHTML = s;
}
function planSvg() {
  const S = 52, ox = 0.7, oz = 2.2, X = (x) => ((x + ox) * S).toFixed(1), Z = (z) => ((z + oz) * S).toFixed(1), w = (L.room.w + 1.9) * S, hgt = (L.room.d + 2.8) * S;
  const dot = (p, label, dy = -7, cls = 'pt') => `<circle cx="${X(p.x)}" cy="${Z(p.z)}" r="4" class="${cls}"/><text x="${X(p.x)}" y="${(+Z(p.z) + dy).toFixed(1)}" text-anchor="middle" class="lbl">${label}</text>`;
  let s = `<rect x="${X(-0.5)}" y="${Z(-2.05)}" width="${11 * S}" height="${2.0 * S}" class="out"/><text x="${X(5.5)}" y="${Z(-1.6)}">the street (pavement)</text>`;
  for (const { box } of setBoxes) s += `<rect x="${X(box.min.x)}" y="${Z(box.min.z)}" width="${((box.max.x - box.min.x) * S).toFixed(1)}" height="${((box.max.z - box.min.z) * S).toFixed(1)}" class="fur" rx="2"/>`;
  s += `<path d="M${X(0)} ${Z(L.room.d)}V${Z(0)}H${X(8)}M${X(9)} ${Z(0)}H${X(9.05)}" class="wall"/><path d="M${X(L.window.x0)} ${Z(0)}H${X(L.window.x1)}" stroke="var(--teal)" stroke-width="5"/>`;
  s += `<text x="${X(2.5)}" y="${Z(0.3)}" text-anchor="middle">window</text><text x="${X(5.9)}" y="${Z(0.35)}" text-anchor="middle">counter</text><text x="${X(1.1)}" y="${Z(1.3)}" text-anchor="middle">couch</text>`;
  s += dot(L.door, 'door', 14) + dot(L.street.enter, 'street.enter', -8);
  L.queue.forEach((p, i) => { s += dot(p, i ? String(i) : 'queue[0]', 14, 'pt q'); });
  s += dot(L.myTable.host, 'host (you)', 14) + dot(L.myTable.guest, 'guest', -8) + dot(L.myTable.sign, 'sign', 14);
  L.seats.forEach((p, i) => { s += dot(p, `seats[${i}]`, i % 2 ? 14 : -8); });
  L.couch.forEach((p, i) => { s += dot(p, `couch[${i}]`, 4); });
  L.counter.forEach((p, i) => { s += dot(p, `counter[${i}]`, 14); });
  L.window.spots.forEach((p, i) => { s += dot(p, `window.spots[${i}]`, i % 2 ? 14 : -8); });
  s += `<text x="${w / 2}" y="${hgt - 8}" text-anchor="middle">↘ the camera looks in from the front right; the front and right sides are open, like a set</text>`;
  return `<svg class="plan" viewBox="0 0 ${w} ${hgt}" role="img" aria-label="Floor plan of the Corner Café with its named spots">${s}</svg>`;
}
function spec() {
  $('#map').innerHTML = planSvg();
  const rows = [
    ['queue[0..7]', '8', "Agents with an open ask, standing in line to your table: blocked first, then the ones that went ahead, by Home's sort. Each shows ! with its kind."],
    ['myTable.guest', '1', 'The ask you called over (click, Enter or Space on the first in line, or the sign). The dialogue opens.'],
    ['myTable.host', '1', 'Your seat. You start here; click it, or press Space beside it, to sit back down.'],
    ['myTable.sign', '—', "The line's A-frame sign: the queue's own focus stop, with the count."],
    ['seats[0..7]', '8', 'Busy agents (…), at the four tables with laptops.'],
    ['couch[0..2]', '3', 'Idle agents (z), relaxing. Idle overflow goes to the counter, then the tables.'],
    ['counter[0..3]', '4', 'Idle overflow (a coffee), then busy overflow.'],
    ['window.spots[0..4]', '5', 'The most recently archived agents (beta.cafeArchivedShown, 5 by default), out on the pavement and the bench by the window, faded.'],
    ['door.note', '—', 'A signed-out machine: a note over the door, a quest, and its agents shown offline.'],
    ['door, street.enter, street.leave', '—', 'Everyone comes in from the street through the door, and leaves the same way.'],
  ];
  $('#spots tbody').innerHTML = rows.map(([a, b, c]) => `<tr><td><code>${a}</code></td><td>${b}</td><td>${esc(c)}</td></tr>`).join('');
  $('#json').textContent = 'const LAYOUT = ' + JSON.stringify(LAYOUT, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) && 'x' in v && 'z' in v && !('host' in v) ? JSON.stringify(v).replace(/"/g, '') : v), 2).replace(/"\{/g, '{').replace(/\}"/g, '}') +
    '\n\n// SET: [model, x, z, rot, opts], each a Kenney Furniture Kit GLB from cafe/assets/furniture/\n' + SET.map((r) => JSON.stringify(r)).join(',\n');
}

/* You: the character picked in Settings → Beta → The Café → Your character (characters.js keeps it under
   CAFE_CAST.playerKey, standing in for the beta.cafePlayer setting). A change in another tab swaps the rig in place. */
const myLook = () => (CAST?.savedPlayer ? CAST.savedPlayer() : CAST?.player) || { id: 'me', name: 'You' };
addEventListener('storage', async (e) => {
  if (!player?.obj || !CAST?.playerKey || e.key !== CAST.playerKey) return;
  const old = player.obj, pose = player.pose; player.pose = null;
  await makeActor(player, myLook()); scene.remove(old);
  putAt(player, { x: player.x, z: player.z }); player.obj.rotation.y = player.rot; setPose(player, pose || 'idle');
  if (player.seated) player.obj.position.y = L.myTable.host.seat || 0;
  dirty = true; kick();
});

/* ---------- The starting café: about ten agents, one in each state ---------- */
async function start() {
  applyTheme();
  if (!initRenderer()) return;
  new ResizeObserver(() => fitCamera()).observe($('#scene'));
  fitCamera(); applyLights();
  await buildSet();
  spec();
  player = { id: 'me', rot: 90 * D2R, seated: true, walkTok: 0 };
  await makeActor(player, myLook());
  const me = store.get('me', null); // where I was last time
  if (me && !me.seated && freeAt(me.x, me.z)) { player.seated = false; putAt(player, { x: me.x, z: me.z }); setPose(player, 'idle'); } else { putAt(player, L.myTable.host); setPose(player, 'sit'); }
  meRing = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.26, 40), new THREE.MeshBasicMaterial({ color: 0x0e7c74, transparent: true, opacity: 0.85 })); // you: the cast sheet's select ring
  meRing.rotation.x = -Math.PI / 2; meRing.position.set(player.x, 0.012, player.z); scene.add(meRing);
  addAgent('acme-api', 'This Mac', 'busy');
  addAgent('ml-pipeline', 'gpu-runner', 'ask', { ask: 0, mins: 9 });
  addAgent('docs-site', 'This Mac', 'ask', { ask: 1, mins: 4 });
  addAgent('billing-svc', 'devbox', 'ask', { ask: 3, mins: 14 });
  addAgent('infra-terraform', 'devbox', 'busy');
  addAgent('web-frontend', 'This Mac', 'idle');
  addAgent('data-etl', 'gpu-runner', 'idle');
  addAgent('mobile-app', 'This Mac', 'busy');
  addAgent('search-index', 'devbox', 'archived', { archivedAt: Date.now() - 60000 });
  [['legacy-cron', 'devbox', 5], ['spike-graphql', 'This Mac', 12], ['old-dashboards', 'devbox', 25], ['tmp-migration', 'This Mac', 40], ['hackday-bot', 'gpu-runner', 90]]
    .forEach(([n, m, mins]) => addAgent(n, m, 'archived', { archivedAt: Date.now() - mins * 60000 })); // six archived: the oldest stays out of sight
  addAgent('etl-nightly', 'ec2-builder', 'busy'); machinesOut.set('ec2-builder', Date.now() - 7 * 60000);
  addAgent('old-prototype', 'devbox', 'idle');
  const t = addAgent('auth-gateway', 'This Mac', 'ask', { ask: 2, mins: 6 });
  atTable = t.id;
  sync();
  await Promise.all(agents.map((a) => new Promise((res) => { const w = () => (a.obj ? res() : setTimeout(w, 50)); w(); })));
  $('#loading').remove(); setMuted(muted); $('#archShown').value = archShown; if (!store.works) $('#saved').textContent = 'Saving: off here (Lavish\'s sandbox has no storage)'; sync(); kick();
  setTimeout(() => DO.newAgent(), 1200);
  setTimeout(() => { const a = agents.find((x) => x.name === 'old-prototype'); a.state = 'gone'; a.spot = null; leave(a); sync('old-prototype ended and left.'); }, 2600);
}
window.__cafe = { agents, frames: () => frames.length, get raf() { return raf; }, player: () => player, DO }; // for the mockup's own checks
start();
