// The cast sheet's live part (docs/designs/cafe-characters.html): the turntable cards, the character-select
// stage and the Your character settings. A module; packed into cafe/cafe-pack.js by cafe/pack.mjs for Lavish.
  import * as THREE from 'three';
  import { GLTFLoader } from './vendor/three/examples/jsm/loaders/GLTFLoader.js';
  import { clone } from './vendor/three/examples/jsm/utils/SkeletonUtils.js';
  // In Lavish the asset pack's blob: URLs stand in for the files (see the bootstrap in cafe-characters.html).
  if (window.CAFE_URL) THREE.DefaultLoadingManager.setURLModifier(window.CAFE_URL);

  const CAST = window.CAFE_CAST, POSES = ['idle', 'walk', 'sit', 'work', 'wave'];
  const SPOT = { counter: 'Counter', couch: 'Couch', window: 'Window seat', table: 'Table' };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const status = document.getElementById('status');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function clipLabel(c, pose) {
    const w = (c.clips || CAST.clips)[pose];
    return typeof w === 'string' ? w : w.clip + ' + ' + w.prop + ' prop';
  }
  function lookText(c) {
    const v = c.variant, extra = [].concat(v.accessories || [], v.wheelchair ? ['wheelchair'] : []);
    return 'character-' + c.base + (extra.length ? ' + ' + extra.join(', ') : '');
  }

  // ---- markup ----
  function card(c, isHost) {
    return '<article class="card" aria-labelledby="n-' + c.id + '">' +
      '<div class="who"><h3 id="n-' + c.id + '">' + esc(c.name) + '</h3><div class="role">' + esc(c.role) + '</div>' +
      '<p>' + esc(c.personality) + '</p>' +
      (isHost ? '' : '<div class="label">How they talk</div><p>' + esc(c.voice) + '</p><div class="label">How they open an ask</div><div class="bubbles">' +
        c.samples.map((t, i) => '<div class="bubble"><span class="k">' + ['Any ask', 'Blocked on you', 'Something failed'][i] + '</span>“' + esc(t) + '”</div>').join('') + '</div>') +
      '<div class="label">' + (isHost ? 'Where you start' : 'Their spot') + '</div><span class="spot"><b>' + SPOT[c.spot] + '</b> ' + esc(c.habit) + '</span>' +
      '<div class="label">Model</div><div class="look">' + esc(lookText(c)) + '</div></div>' +
      '<div class="stage"><canvas data-id="' + c.id + '" width="560" height="640" role="img" aria-label="' + esc(c.name) + ', 3D model"></canvas>' +
      '<div class="poses" role="group" aria-label="Pose for ' + esc(c.name) + '">' +
      POSES.map((p) => '<button type="button" data-id="' + c.id + '" data-pose="' + p + '" aria-pressed="false">' + p + '</button>').join('') + '</div>' +
      '<div class="clipname" id="clip-' + c.id + '"></div></div></article>';
  }
  document.getElementById('cast').innerHTML = CAST.regulars.map((c) => card(c)).join('');
  let PLAYER = CAST.savedPlayer();   // Settings → Beta → The Café → Your character, else the default host
  document.getElementById('host').innerHTML = card(PLAYER, true);
  const seeds = ['s-7f3a2c', 's-19be04', 's-c2d8e1', 's-04aa9f', 's-5e61b7', 's-b83f20', 's-2d9c4a', 's-e7011d', 's-6a4f58',
    's-90cd3e', 's-3b7e92', 's-f15a06', 's-81c4d7', 's-4e2b6f', 's-d6f913', 's-a0937c', 's-77e5b8'];
  const taken = [], patrons = seeds.map((s) => { const p = CAST.patron(s, taken); taken.push(p.name); p.seed = s; return p; });
  document.getElementById('patrons').innerHTML = patrons.map((p) =>
    '<div class="patron"><div class="stage"><canvas data-id="' + p.id + '" width="300" height="343" role="img" aria-label="' + esc(p.name) + ', 3D model"></canvas></div>' +
    '<div class="meta"><b>' + esc(p.name) + '</b> <span class="seed">' + p.seed + '</span><p>' + esc(p.personality) + '</p><p><em>' + esc(p.voice) + '</em></p>' +
    '<p class="look">' + esc(lookText(p)) + '</p></div></div>').join('');

  // ---- one renderer for every card ----
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight('#fff6ea', '#8a7a6a', 2.1));
  const sun = new THREE.DirectionalLight('#ffffff', 1.6); sun.position.set(2, 4, 3); scene.add(sun);
  const camera = new THREE.PerspectiveCamera(28, 7 / 8, 0.1, 20);
  camera.position.set(0, 0.62, 2.25); camera.lookAt(0, 0.36, 0);
  const shadowMat = new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: 0.16, depthWrite: false });
  const shadowGeo = new THREE.CircleGeometry(0.28, 32);

  const deps = { THREE, loader: new GLTFLoader(), clone };
  // The work pose's prop, from the café's own Furniture Kit (cafe-scene's assets).
  const laptopGltf = await deps.loader.loadAsync('./cafe/assets/furniture/laptop.glb').catch(() => null);
  const rigs = new Map();   // id -> { rig, holder, canvas, ctx, pinned, pose, t, visible }
  const all = [...CAST.regulars, PLAYER, ...patrons];
  let loaded = 0;
  status.textContent = 'Loading ' + all.length + ' models…';
  await Promise.all(all.map(async (c) => {
    try {
      const rig = await CAST.build(deps, c);
      const holder = new THREE.Group();
      const blob = new THREE.Mesh(shadowGeo, shadowMat); blob.rotation.x = -Math.PI / 2; blob.position.y = 0.002;
      if (c.variant.wheelchair) blob.scale.setScalar(1.3);
      holder.add(blob, rig.object); holder.visible = false; scene.add(holder);
      let laptop = null;
      if (laptopGltf) {
        laptop = laptopGltf.scene.clone();
        laptop.rotation.y = Math.PI;
        laptop.scale.multiplyScalar(0.8);
        laptop.position.set(0.105, c.variant.wheelchair ? 0.3 : 0, 0.2);
        laptop.visible = false;
        holder.add(laptop);
      }
      const canvas = document.querySelector('canvas[data-id="' + c.id + '"]');
      const isPatron = c.id.startsWith('patron-');
      const r = { c, rig, holder, laptop, canvas, ctx: canvas.getContext('2d'), pinned: null, pose: null, t: 0, visible: true, isPatron,
        cycle: isPatron ? ['idle', 'walk', 'idle', 'wave'] : POSES, i: 0 };
      rigs.set(c.id, r);
      const forced = new URLSearchParams(location.search).get('pose');  // ?pose=work pins every card
      if (POSES.includes(forced)) r.pinned = forced;
      setPose(r, r.pinned || 'idle');
      loaded++;
    } catch (e) {
      status.innerHTML = '<span class="err">Couldn\'t load ' + esc(c.model) + ': ' + esc(e.message) + '</span>';
    }
  }));
  if (loaded === all.length) status.textContent = '';

  function setPose(r, pose) {
    r.pose = pose; r.t = 0;
    r.rig.play(pose, 0.3);
    if (r.laptop) r.laptop.visible = pose === 'work';
    const lab = document.getElementById('clip-' + r.c.id);
    if (lab) lab.textContent = pose + ' → ' + clipLabel(r.c, pose);
    document.querySelectorAll('.poses button[data-id="' + r.c.id + '"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.pose === r.pinned)));
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.poses button'); if (!b) return;
    const r = rigs.get(b.dataset.id); if (!r) return;
    r.pinned = r.pinned === b.dataset.pose ? null : b.dataset.pose;
    setPose(r, b.dataset.pose);
  });

  // Only draw cards that are on screen.
  const io = new IntersectionObserver((es) => es.forEach((en) => { const r = rigs.get(en.target.dataset.id); if (r) r.visible = en.isIntersecting; }));
  rigs.forEach((r) => io.observe(r.canvas));

  // ---- the loop: capped at 30 fps, stopped when the tab is hidden ----
  const clock = new THREE.Clock();
  let raf = 0, acc = 0;
  function frame() {
    raf = requestAnimationFrame(frame);
    try { draw(); } catch (e) { cancelAnimationFrame(raf); status.innerHTML = '<span class="err">Render stopped: ' + esc(e.message) + '</span>'; }
  }
  function draw() {
    const dt = Math.min(clock.getDelta(), 0.1);
    acc += dt; if (acc < 1 / 30) return;
    const step = acc; acc = 0;
    all.forEach((c) => {
      const r = rigs.get(c.id);
      if (!r || !r.visible) return;
      r.t += step;
      if (!r.pinned && !reduced && r.t > 3) { r.i = (r.i + 1) % r.cycle.length; setPose(r, r.cycle[r.i]); }
      r.rig.mixer.update(reduced ? 0 : step);
      if (!reduced) r.holder.rotation.y += step * 0.6;
      else r.holder.rotation.y = -0.5;
      const w = r.canvas.width, h = r.canvas.height;
      if (renderer.domElement.width !== w || renderer.domElement.height !== h) renderer.setSize(w, h, false);
      r.holder.visible = true;
      renderer.render(scene, camera);
      r.holder.visible = false;
      r.ctx.clearRect(0, 0, w, h);
      r.ctx.drawImage(renderer.domElement, 0, 0);
    });
  }
  function run() { cancelAnimationFrame(raf); if (document.visibilityState === 'visible') { clock.getDelta(); raf = requestAnimationFrame(frame); } }
  document.addEventListener('visibilitychange', run);
  run();
  window.__cafeSheetReady = true;

  // =========================================================================================
  // Character select: one 3D café stage. Renders only while it's on screen and the tab is shown.
  // =========================================================================================
  const STATS = { // sheet-only flavour, 1–5
    rosa: { Warmth: 5, Focus: 4, Calm: 3, Flair: 3 }, theo: { Warmth: 4, Focus: 5, Calm: 1, Flair: 2 },
    priya: { Warmth: 2, Focus: 4, Calm: 5, Flair: 3 }, gus: { Warmth: 5, Focus: 1, Calm: 3, Flair: 4 },
    margot: { Warmth: 3, Focus: 3, Calm: 3, Flair: 5 }, dot: { Warmth: 4, Focus: 4, Calm: 5, Flair: 2 },
    amara: { Warmth: 3, Focus: 5, Calm: 4, Flair: 3 }, noor: { Warmth: 4, Focus: 3, Calm: 3, Flair: 4 },
  };
  const stage = document.getElementById('stage');
  const sel = { renderer: new THREE.WebGLRenderer({ canvas: stage, antialias: true, preserveDrawingBuffer: true }), scene: new THREE.Scene() };
  sel.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  sel.renderer.outputColorSpace = THREE.SRGBColorSpace;
  sel.renderer.setSize(stage.clientWidth, stage.clientWidth / 2, false);
  const S = sel.scene;
  S.background = new THREE.Color('#E9D2B4');
  S.fog = new THREE.Fog('#E9D2B4', 6, 11);
  S.add(new THREE.HemisphereLight('#fff3e0', '#7a5a42', 2.0));
  const key = new THREE.DirectionalLight('#ffe9c8', 1.8); key.position.set(-2, 4, 3); S.add(key);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 8), new THREE.MeshStandardMaterial({ color: '#B98A5E', roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2; S.add(floor);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(14, 4), new THREE.MeshStandardMaterial({ color: '#F1DFC6', roughness: 1 }));
  wall.position.set(0, 2, -1.9); S.add(wall);

  // The café behind the lineup, from the same Furniture Kit cafe-scene uses (1.3× to suit the minis).
  const F = './cafe/assets/furniture/';
  const props = [
    ['kitchenBar.glb', -2.6, -1.55, 0], ['kitchenBar.glb', -2.04, -1.55, 0], ['kitchenBar.glb', -1.48, -1.55, 0],
    ['kitchenCoffeeMachine.glb', -2.3, -1.6, 0, 0.55], ['stoolBar.glb', -2.4, -0.95, 0], ['stoolBar.glb', -1.7, -0.95, 0],
    ['wallWindow.glb', -0.65, -1.85, 0], ['wallWindow.glb', 0.65, -1.85, 0], ['loungeSofa.glb', 1.3, -1.25, 0],
    ['pottedPlant.glb', 2.8, -1.5, 0], ['lampRoundFloor.glb', 0.85, -1.45, 0], ['rugRound.glb', -0.6, -0.2, 0.002],
  ];
  await Promise.all(props.map(async ([f, x, z, y, lift]) => {
    const g = await deps.loader.loadAsync(F + f).catch(() => null); if (!g) return;
    const o = g.scene; o.scale.multiplyScalar(1.3); o.position.set(x, lift || y || 0, z); S.add(o);
  }));

  const ring = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.33, 40), new THREE.MeshBasicMaterial({ color: '#0E7C74', transparent: true, opacity: 0.85 }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.01; S.add(ring);
  const cam = new THREE.PerspectiveCamera(30, 2, 0.1, 30);

  const lineup = [...CAST.regulars, PLAYER];
  const actors = await Promise.all(lineup.map(async (c, i) => {
    const rig = await CAST.build(deps, c);
    const n = lineup.length, x = (i - (n - 1) / 2) * 0.62, z = -0.12 * Math.abs(i - (n - 1) / 2);
    const holder = new THREE.Group(); holder.position.set(x, 0, z); holder.add(rig.object); S.add(holder);
    const blob = new THREE.Mesh(shadowGeo, shadowMat); blob.rotation.x = -Math.PI / 2; blob.position.y = 0.005; holder.add(blob);
    const hit = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.85, 0.4), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    hit.position.y = 0.42; hit.userData.index = i; holder.add(hit);
    rig.play('idle', 0);
    rig.mixer.setTime(i * 0.37); // out of step, so the lineup doesn't bob in unison
    return { c, rig, holder, hit, home: new THREE.Vector3(x, 0, z) };
  }));

  const roster = document.getElementById('roster');
  roster.innerHTML = lineup.map((c, i) => '<button type="button" role="radio" aria-checked="false" data-i="' + i + '">' + esc(c.name) + '</button>').join('');
  let current = -1, typing = null, waveTimer = 0;
  const camPos = new THREE.Vector3(0, 1.7, 5.2), camLook = new THREE.Vector3(0, 0.45, -0.3);
  const wantPos = camPos.clone(), wantLook = camLook.clone();
  cam.position.copy(camPos); cam.lookAt(camLook);

  function choose(i) {
    i = (i + lineup.length) % lineup.length;
    if (i === current) return;
    const prev = actors[current]; if (prev) prev.rig.play('idle');
    current = i;
    const a = actors[i], c = a.c;
    a.rig.play('wave'); waveTimer = 1.6;
    wantLook.set(a.home.x, 0.45, a.home.z);
    wantPos.set(a.home.x * 0.55, 1.4, a.home.z + 3.7);
    roster.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(+b.dataset.i === i)));
    const st = STATS[c.id];
    document.getElementById('stats').innerHTML = '<h3>' + esc(c.name) + '</h3><div class="cls">' + esc(c.role) + '</div>' +
      (st ? Object.entries(st).map(([k, v]) => '<div class="stat"><span>' + k + '</span><span class="pips">' + [1, 2, 3, 4, 5].map((n) => '<i class="' + (n <= v ? 'on' : '') + '"></i>').join('') + '</span></div>').join('') : '') +
      '<div class="meta">Spot: ' + esc(SPOT[c.spot]) + '<br>' + esc(c.personality) + '</div>';
    // Each visit to a character plays their next opener, so all three get heard.
    a.said = ((a.said ?? -1) + 1) % Math.max(1, c.samples.length);
    const text = c.samples[a.said] || 'Your table, your café. Who needs you first?';
    document.getElementById('plate').textContent = c.name;
    document.getElementById('live').textContent = c.name + ', ' + c.role + '. ' + text;
    typeOut(text);
    if (reduced) { cam.position.copy(wantPos); camLook.copy(wantLook); }
    wake();
  }
  function typeOut(text) {
    const el = document.getElementById('line');
    clearInterval(typing);
    if (reduced) { el.textContent = text; return; }
    let n = 0; el.textContent = '';
    typing = setInterval(() => { n += 1; el.textContent = text.slice(0, n); if (n >= text.length) { clearInterval(typing); typing = null; } }, 28);
    el.dataset.full = text;
  }
  function skip() { if (typing) { clearInterval(typing); typing = null; const el = document.getElementById('line'); el.textContent = el.dataset.full; return true; } return false; }

  roster.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) choose(+b.dataset.i); });
  roster.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault(); choose(current + (e.key === 'ArrowRight' ? 1 : -1));
    roster.querySelector('[data-i="' + current + '"]').focus();
  });
  stage.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); if (!skip()) choose(current + (e.key === 'ArrowRight' ? 1 : -1)); }
    else skip();
  });
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  stage.addEventListener('click', (e) => {
    if (skip()) return;
    const r = stage.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, cam);
    const hit = ray.intersectObjects(actors.map((a) => a.hit))[0];
    if (hit) choose(hit.object.userData.index);
  });

  // ---- stage loop: 30 fps cap, only while visible ----
  let selRaf = 0, selAcc = 0, onScreen = true;
  const selClock = new THREE.Clock();
  function selFrame() {
    selRaf = requestAnimationFrame(selFrame);
    try { selDraw(); } catch (e) { cancelAnimationFrame(selRaf); status.innerHTML = '<span class="err">Stage stopped: ' + esc(e.message) + '</span>'; }
  }
  function selDraw() {
    const dt = Math.min(selClock.getDelta(), 0.1); selAcc += dt; if (selAcc < 1 / 30) return;
    const step = selAcc; selAcc = 0;
    actors.forEach((a, i) => {
      a.rig.mixer.update(reduced ? 0 : step);
      const chosen = i === current, k = reduced ? 1 : Math.min(1, step * 6);
      a.holder.position.z += ((chosen ? a.home.z + 0.45 : a.home.z) - a.holder.position.z) * k;
    });
    if (waveTimer > 0) { waveTimer -= step; if (waveTimer <= 0 && actors[current]) actors[current].rig.play('idle'); }
    const k = reduced ? 1 : Math.min(1, step * 3);
    cam.position.lerp(wantPos, k); camLook.lerp(wantLook, k); cam.lookAt(camLook);
    if (actors[current]) ring.position.set(actors[current].holder.position.x, 0.01, actors[current].holder.position.z);
    const w = stage.clientWidth, h = Math.round(w / 2);
    if (stage.width !== Math.round(w * sel.renderer.getPixelRatio())) { sel.renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }
    sel.renderer.render(S, cam);
  }
  function wake() { cancelAnimationFrame(selRaf); if (onScreen && document.visibilityState === 'visible') { selClock.getDelta(); selRaf = requestAnimationFrame(selFrame); } }
  new IntersectionObserver((es) => { onScreen = es[0].isIntersecting; if (onScreen) wake(); else cancelAnimationFrame(selRaf); }).observe(stage);
  document.addEventListener('visibilitychange', wake);
  choose(0);

  // =========================================================================================
  // Settings → Beta → The Café → Your character. Saves to localStorage[CAST.playerKey].
  // =========================================================================================
  const OPT = CAST.playerOptions, KEY = CAST.playerKey;
  const PART_LABEL = { hair: 'Hair', skin: 'Skin', top: 'Top', bottom: 'Bottom', shoes: 'Shoes' };
  const PART_PAL = { hair: OPT.palettes.hair, skin: OPT.palettes.skin, top: OPT.palettes.clothes, bottom: OPT.palettes.clothes, shoes: OPT.palettes.clothes };
  // Where a part is only a detail of the outfit, say which.
  const PART_HINT = { 'male-d': { top: 'the tie' }, 'male-e': { top: 'the braces' }, 'female-f': { top: 'the vest' }, 'female-d': { top: 'the suit' }, 'worker': { top: 'the overalls' }, 'male-b': { hair: 'the beard' }, 'male-c': { top: 'the cap and shirt' } };
  const ACC_LABEL = { '': 'None', glasses: 'Glasses', sunglasses: 'Sunglasses', hearing: 'Hearing aid' };
  const clean = (st) => JSON.stringify({ base: st.base, parts: Object.fromEntries(Object.entries(st.parts).filter(([, v]) => v)), accessory: st.accessory || null, wheelchair: !!st.wheelchair });
  const fromChar = (c) => ({ base: c.base, parts: Object.fromEntries(OPT.parts.map((k) => [k, ((CAST.slots[c.base][k] || [])[0] && c.variant.swaps[CAST.slots[c.base][k][0]]) || ''])),
    accessory: (c.variant.accessories || [])[0] || '', wheelchair: !!c.variant.wheelchair });
  let savedJSON = clean(fromChar(PLAYER)), st = JSON.parse(savedJSON);
  st.accessory = st.accessory || '';

  const baseSel = document.getElementById('pc-base');
  baseSel.innerHTML = OPT.bases.map(([id, label]) => '<option value="' + id + '">' + esc(label) + '</option>').join('');
  document.getElementById('pc-acc').innerHTML = Object.entries(ACC_LABEL).map(([v, l]) =>
    '<label class="pill"><input type="radio" name="pc-acc" value="' + v + '">' + l + '</label>').join('');

  function renderParts() {
    const slots = CAST.slots[st.base];
    document.getElementById('pc-parts').innerHTML = OPT.parts.map((k) => {
      const has = !!slots[k];
      return '<fieldset class="arow"><legend class="sr">' + PART_LABEL[k] + '</legend><span><span class="lbl" aria-hidden="true">' + PART_LABEL[k] + '</span>' +
        '<span class="hint">' + (!has ? 'Fixed on this model.' : (PART_HINT[st.base] || {})[k] ? 'On this model: ' + PART_HINT[st.base][k] + '.' : '') + '</span></span><div class="aed">' +
        '<label class="sw own" title="As the model comes"><input type="radio" name="pc-' + k + '" value=""' + (has ? '' : ' disabled') + ' aria-label="' + PART_LABEL[k] + ': as the model comes"><span>—</span></label>' +
        PART_PAL[k].map((hex) => '<label class="sw" title="' + hex + '"><input type="radio" name="pc-' + k + '" value="' + hex + '"' + (has ? '' : ' disabled') +
          ' aria-label="' + PART_LABEL[k] + ' ' + hex + '"><span style="background:' + hex + '"></span></label>').join('') + '</div></fieldset>';
    }).join('');
  }
  function syncForm() {
    baseSel.value = st.base;
    document.getElementById('pc-wheel').checked = !!st.wheelchair;
    renderParts();
    OPT.parts.forEach((k) => { const el = document.querySelector('input[name="pc-' + k + '"][value="' + (st.parts[k] || '') + '"]'); if (el) el.checked = true; });
    const acc = document.querySelector('input[name="pc-acc"][value="' + (st.accessory || '') + '"]'); if (acc) acc.checked = true;
  }
  function syncState() {
    const dirty = clean(st) !== savedJSON;
    document.getElementById('pc-save').disabled = !dirty;
    document.getElementById('pc-state').textContent = dirty ? 'Unsaved changes' : '';
  }

  // The preview is one more card for the shared card renderer.
  const pcCanvas = document.querySelector('canvas[data-id="player-preview"]');
  all.push({ id: 'player-preview' });
  let pcToken = 0;
  async function swapRig(entry, c) {
    const rig = await CAST.build(deps, c);
    if (entry.rig) entry.holder.remove(entry.rig.object);
    entry.holder.add(rig.object); entry.rig = rig; entry.c = c;
    return rig;
  }
  async function refreshPreview() {
    const token = ++pcToken, c = CAST.playerFrom(JSON.parse(clean(st)));
    const rig = await CAST.build(deps, c);
    if (token !== pcToken) return;   // a newer choice won
    let e = rigs.get('player-preview');
    if (!e) {   // registered only once it has a rig, so the draw loop never sees an empty card
      const holder = new THREE.Group(); holder.visible = false; scene.add(holder);
      const blob = new THREE.Mesh(shadowGeo, shadowMat); blob.rotation.x = -Math.PI / 2; blob.position.y = 0.002; holder.add(blob);
      e = { c, rig: null, holder, laptop: null, canvas: pcCanvas, ctx: pcCanvas.getContext('2d'), pinned: null, pose: 'idle', t: 0, visible: true, cycle: ['idle', 'walk', 'wave'], i: 0 };
      rigs.set('player-preview', e); io.observe(pcCanvas);
    }
    if (e.rig) e.holder.remove(e.rig.object);
    e.holder.add(rig.object); e.rig = rig; e.c = c; e.t = 0;
    rig.play(e.pose || 'idle', 0);
    document.getElementById('pc-cap').textContent = c.base + (c.variant.wheelchair ? ' · wheelchair' : '') + ((c.variant.accessories || [])[0] ? ' · ' + ACC_LABEL[c.variant.accessories[0]] : '');
  }

  document.getElementById('pc-form').addEventListener('change', (ev) => {
    const t = ev.target;
    if (t === baseSel) { st.base = t.value; OPT.parts.forEach((k) => { if (!CAST.slots[st.base][k]) st.parts[k] = ''; }); syncForm(); }
    else if (t.id === 'pc-wheel') st.wheelchair = t.checked;
    else if (t.name === 'pc-acc') st.accessory = t.value;
    else if (t.name && t.name.startsWith('pc-')) st.parts[t.name.slice(3)] = t.value;
    syncState(); refreshPreview();
  });
  document.getElementById('pc-reset').addEventListener('click', () => {
    st = JSON.parse(JSON.stringify(OPT.defaults)); st.accessory = st.accessory || '';
    OPT.parts.forEach((k) => { st.parts[k] = st.parts[k] || ''; });
    syncForm(); syncState(); refreshPreview();
  });
  document.getElementById('pc-save').addEventListener('click', async () => {
    savedJSON = clean(st);
    const stored = CAST.savePlayer(JSON.parse(savedJSON));
    PLAYER = CAST.savedPlayer();
    syncState();
    document.getElementById('pc-state').textContent = stored ? 'Saved' : 'Saved for this page (this preview can\'t store settings)';
    // Everywhere "You" appears on this page: the host card and the lineup.
    const host = rigs.get('host'); if (host) { const r = await swapRig(host, PLAYER); r.play(host.pose || 'idle', 0); }
    const me = actors[actors.length - 1]; if (me) { const r = await swapRig(me, PLAYER); r.play('idle', 0); me.c = PLAYER; lineup[lineup.length - 1] = PLAYER; }
    document.querySelector('#host .look').textContent = lookText(PLAYER);
    wake();
  });
  OPT.parts.forEach((k) => { st.parts[k] = st.parts[k] || ''; });
  syncForm(); syncState(); refreshPreview();
  window.__cafeSelectReady = true;
