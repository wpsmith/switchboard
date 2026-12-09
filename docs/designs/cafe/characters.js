/* Corner Café: the cast, as CC0 3D models (Kenney Mini Characters 2.0, see CREDITS.md).
 *
 * window.CAFE_CAST = {
 *   regulars: [8 × { id, name, role, personality, voice, samples, sample, spot, habit, model, variant, scale, clips? }],
 *             samples: 3 spoken openers for any ask, in the character's voice: [0] any ask, [1] blocked on you,
 *             [2] something failed. sample = samples[0], kept for older callers.
 *   player:   { …same shape },            "me", the café's host, as shipped (the default)
 *   playerFrom(saved) -> same shape        the player from a saved Your character choice (see below)
 *   savedPlayer() -> same shape            playerFrom(JSON in localStorage[playerKey]), playerKey = 'beta.cafePlayer'
 *   savePlayer(saved) -> boolean           stores it (false: storage blocked, kept for this page only)
 *   patron(seed, takenNames?) -> same shape, deterministic for a seed (a session id)
 *   clips:    { idle, walk, sit, work, wave } -> animation names in the GLBs (a character's own
 *             `clips` overrides them, for example Amara's wheelchair clips)
 *   recolor(image, swaps) -> canvas       the palette texture with some cells recoloured
 *   build(deps, character) -> Promise<{ object, mixer, play(pose) }>   optional helper, see below
 * }
 *
 * Paths (`model`, accessories) are relative to docs/designs/.
 *
 * variant = { swaps?: { 'col,row': '#hex' }, accessories?: ['glasses' | 'sunglasses' | 'hearing'], wheelchair?: true }
 *   Every Kenney mini character uses ONE material ("colormap") over one 512×512 palette texture: 16
 *   columns × 4 rows of 32×128 px colour cells. So a per-material tint can't tell hair from shirt;
 *   instead `swaps` recolours individual palette cells (keeping each cell's shading) for that
 *   character only. SLOTS below says which cell is skin, hair, top and so on for each model.
 *
 * build(deps, character): deps = { THREE, loader: new GLTFLoader(), clone: SkeletonUtils.clone, base?: './' }
 *   Loads (and caches) the GLB, clones it, applies the recolour, attaches accessories to the head
 *   bone and the wheelchair to the root, and returns an AnimationMixer with play(pose, fade?).
 *   The caller ticks mixer.update(dt) and renders; nothing here runs a loop.
 *
 * Plain script, no modules or dependencies of its own; THREE is passed in.
 */
(function () {
  'use strict';

  var DIR = './cafe/assets/characters/';
  // The pack has no typing or waving clip. Work is the sitting clip plus a laptop prop the scene places
  // in front of the seat (the spec's Clips type); wave is the closest emote. interact-right (a reach
  // with the right hand) is there too, for a standing "busy" beat at the counter.
  var CLIPS = { idle: 'idle', walk: 'walk', sit: 'sit', work: { clip: 'sit', prop: 'laptop' }, wave: 'emote-yes' };
  var WHEELCHAIR_CLIPS = { idle: 'wheelchair-sit', walk: 'wheelchair-move-forward', sit: 'wheelchair-sit', work: { clip: 'wheelchair-sit', prop: 'laptop' }, wave: 'wheelchair-look-right' };
  var ACCESSORIES = {
    glasses: { model: DIR + 'aid-glasses.glb', pos: [0, 0.112, 0.13] },
    sunglasses: { model: DIR + 'aid-sunglasses.glb', pos: [0, 0.112, 0.13] },
    hearing: { model: DIR + 'aid_hearing.glb', pos: [-0.215, 0.07, 0.0] },
  };
  var WHEELCHAIR = DIR + 'wheelchair.glb';

  // Which palette cell ('col,row') paints which part of each base model. Cells that the model
  // also uses for its eyes are left out, so recolouring never tints the eyes.
  var SLOTS = {
    'female-a': { skin: ['3,2'], top: ['5,1'], sleeves: ['5,3'], bottom: ['1,1'], shoes: ['5,2'] },
    'female-b': { skin: ['5,2'], hair: ['1,2'], top: ['1,3'], bottom: ['5,1'] },
    'female-c': { skin: ['1,2'], hair: ['3,3'], top: ['1,1'], bottom: ['15,2'], shoes: ['5,2'] },
    'female-d': { skin: ['5,2'], hair: ['1,2'], top: ['3,3'] },
    'female-e': { skin: ['5,2'], top: ['15,3'], bottom: ['1,1'] },
    'female-f': { skin: ['5,2'], hair: ['1,2', '3,2'], top: ['1,3'], bottom: ['1,1'], shoes: ['5,1'] },
    'male-a': { skin: ['3,2'], top: ['9,2'], bottom: ['1,1'], shoes: ['1,3'] },
    'male-b': { skin: ['5,2'], hair: ['1,2'], top: ['15,2'], bottom: ['1,1'] },
    'male-c': { skin: ['5,2'], hair: ['1,2'], top: ['1,1'] },
    'male-d': { skin: ['5,2'], hair: ['1,2'], top: ['15,2'] },
    'male-e': { skin: ['5,2'], hair: ['3,2'], top: ['1,3'] },
    'male-f': { skin: ['1,2'], top: ['9,2'], shoes: ['5,2'] },
    'worker': { skin: ['3,2'], top: ['1,1'], hat: ['1,3'] },
  };
  function model(base) { return DIR + 'character-' + base + '.glb'; }
  // swaps from slot names: dress('female-b', { skin: '#D9A27A', top: '#2F8A82' })
  function dress(base, parts) {
    var out = {}, slots = SLOTS[base];
    for (var k in parts) (slots[k] || []).forEach(function (cell) { out[cell] = parts[k]; });
    return out;
  }

  var C = {
    terracotta: '#C8553D', mustard: '#E0A43A', teal: '#2F8A82', cream: '#F3E7D3', espresso: '#5A3E2E',
    sage: '#8FAE7E', plum: '#7A4B6B', denim: '#4F6D8F', rose: '#E39A8E', camel: '#C68A4E',
    charcoal: '#45403F', sky: '#8DB7CF', berry: '#A63D5A', olive: '#7C8640', host: '#0E7C74',
  };
  var SKIN = ['#F7DCC6', '#F0CDB2', '#E7B894', '#D9A27A', '#C98E62', '#A8714A', '#83532F', '#5E3A22', '#45291A'];
  var HAIR = ['#2A1D18', '#2A1D18', '#4A3024', '#7A4A2A', '#A8642F', '#D9A35B', '#BDB6AE', '#8C3B2E'];

  // Looks for the regulars: base model, palette swaps, accessories.
  var LOOKS = {
    rosa: { base: 'female-a', parts: { top: C.terracotta, sleeves: C.cream, bottom: C.espresso, shoes: C.mustard } },
    theo: { base: 'male-e', parts: { top: C.mustard, hair: '#2A1D18', skin: '#E7B894' }, scale: 1.04 },
    priya: { base: 'female-e', parts: { top: C.plum, bottom: C.charcoal, skin: '#A8714A' } },
    gus: { base: 'male-b', parts: { top: C.sage, hair: '#B8652E', skin: '#F2CDB0', bottom: C.denim } },
    margot: { base: 'female-f', parts: { hair: '#2A1D18', skin: '#6E4428', top: C.camel, bottom: C.charcoal, shoes: C.espresso }, accessories: ['sunglasses'], scale: 1.03 },
    dot: { base: 'female-d', parts: { hair: '#C9C3BC', top: C.rose, skin: '#F0CDB2' }, accessories: ['glasses', 'hearing'], scale: 0.96 },
    amara: { base: 'female-c', parts: { skin: '#5E3A22', hair: '#2A1D18', top: C.berry, bottom: C.denim }, wheelchair: true },
    noor: { base: 'female-b', parts: { skin: '#D9A27A', hair: '#3A2620', top: C.teal, bottom: C.espresso } },
  };

  var REGULARS = [
    {
      id: 'rosa', name: 'Rosa', role: 'The barista who knows everyone',
      personality: 'Runs the counter and the room. Remembers your order, your dog\'s name and the thing you were nervous about last Tuesday. Nothing leaves her counter unfinished.',
      voice: 'Warm and quick; calls you "love"; turns every task into an order up.',
      samples: ["Sorry, love, I need you for a tick.", "Order's stuck at the counter till you say so, love.", "Bit of a spill, love. Can you have a look?"],
      spot: 'counter', habit: 'Counter person: behind it, or leaning on the near end of it.',
    },
    {
      id: 'theo', name: 'Theo', role: 'The anxious overachiever',
      personality: 'Colour-codes his colour codes. Has a backup plan for the backup plan and a spreadsheet tracking both. Kind to a fault, and terrified of being the reason something broke.',
      voice: 'Over-explains, triple-checks, apologises, then thanks you anyway.',
      samples: ["Sorry, sorry, I've checked twice, but I need you for this one. Thank you!", "I hate to hold things up, but I can't go on without you. Sorry! Thanks!", "Okay, so, something went wrong. I've made notes. Sorry, and thank you!"],
      spot: 'table', habit: 'Front table, nearest your table, so he can be first in line.',
    },
    {
      id: 'priya', name: 'Priya', role: 'The deadpan one',
      personality: 'Says the funniest thing in the room without moving her face. Secretly the most reliable person here; she just won\'t admit she cares.',
      voice: 'Dry, short sentences; understatement as an art form.',
      samples: ["Need you. Briefly.", "Hit a wall. Your wall, technically.", "It broke. I'm devastated. Can you tell?"],
      spot: 'counter', habit: 'Counter person: the far stool, back to the wall, sees everything.',
    },
    {
      id: 'gus', name: 'Gus', role: 'The lovable goof',
      personality: 'Wears shorts in December and means it. Big heart, bigger ideas, about a third of them good. Celebrates every finished task like a cup final.',
      voice: 'Excitable; says "okay okay okay"; loves a bad pun.',
      samples: ["Okay okay okay, quick one, you got a sec?", "Big decision time, and it's yours! No pressure. Some pressure.", "Uh-oh. I broke a thing. It's fine! Mostly. Can you look?"],
      spot: 'couch', habit: 'Couch person: the middle cushion, feet up, snacks within reach.',
    },
    {
      id: 'margot', name: 'Margot', role: 'The stylish one',
      personality: 'Treats the café like a runway and every task like a reveal. Will tell you your plan needs better shoes. She\'s usually right.',
      voice: 'Theatrical and fond; calls everyone "darling"; dresses up the news.',
      samples: ["Darling, a moment of your time, if you'd be so kind.", "Darling, I simply cannot go on without your say-so.", "Darling, a tiny disaster. Nothing you can't fix."],
      spot: 'window', habit: 'Window seat, where the street can see her.',
    },
    {
      id: 'dot', name: 'Dot', role: 'The retired librarian',
      personality: 'Has been coming here since before it was a café. Does the crossword in pen, knows a little about everything, and gently corrects your grammar.',
      voice: 'Unhurried and courteous; "dear"; a full sentence, always.',
      samples: ["When you have a moment, dear, I'd value your opinion.", "I'm afraid I can't go on without you, dear. There's no rush.", "Something hasn't gone to plan, dear. Shall we look at it together?"],
      spot: 'couch', habit: 'Couch person: the armchair at the end, with a blanket and a book.',
    },
    {
      id: 'amara', name: 'Amara', role: 'The fixer',
      personality: 'Fixes the Wi-Fi, the espresso machine and your weekend plans. Competitive at board games, generous with chargers, allergic to vague answers.',
      voice: 'Brisk and practical; gives you the facts, then the decision.',
      samples: ["Need a call from you. Facts are below.", "Blocked on you. Here's what I know; you decide.", "Something broke. Diagnosis below, your move."],
      spot: 'table', habit: 'The big table by the outlet; everyone borrows her charger.',
    },
    {
      id: 'noor', name: 'Noor', role: 'The storyteller',
      personality: 'Writing a novel set in a café suspiciously like this one. Narrates small moments like epic ones and always roots for the underdog.',
      voice: 'Narrates in the third person, with a cliffhanger.',
      samples: ["And so our hero turned to you with one small question...", "Our hero reached a locked door. Only you hold the key.", "Then, without warning, it all went wrong. To be continued... by you?"],
      spot: 'window', habit: 'Window corner, two-seater, notebook open, watching the street for plot.',
    },
  ];

  function shape(r, look) {
    var v = { swaps: dress(look.base, look.parts) };
    if (look.accessories) v.accessories = look.accessories;
    if (look.wheelchair) v.wheelchair = true;
    var o = { id: r.id, name: r.name, role: r.role, personality: r.personality, voice: r.voice, samples: r.samples, sample: r.samples[0] || '',
      spot: r.spot, habit: r.habit, model: model(look.base), base: look.base, variant: v, scale: look.scale || 1 };
    if (look.wheelchair) o.clips = WHEELCHAIR_CLIPS;
    return o;
  }
  var regulars = REGULARS.map(function (r) { return shape(r, LOOKS[r.id]); });

  // ---- the player ("You"): chosen in Settings → Beta → The Café → Your character --------------
  var PLAYER_KEY = 'beta.cafePlayer'; // localStorage stand-in for the beta.cafePlayer setting
  var PLAYER_TEXT = {
    id: 'host', name: 'You', role: 'The host',
    personality: 'Runs the café. Everyone in here is waiting on a word from you, and you like it that way.',
    voice: 'Yours.', samples: [], spot: 'table', habit: 'Your table, by the counter, where the line forms.',
  };
  var PLAYER_DEFAULT = { base: 'male-d', parts: { top: C.host, hair: '#4A3024' }, accessory: null, wheelchair: false };
  var BASES = [ // every human model shipped, with its stock look
    ['female-a', 'Bun, purple top'], ['female-b', 'Space buns, yellow top'], ['female-c', 'Top bun, tee and skirt'],
    ['female-d', 'Top knot, suit'], ['female-e', 'Side part, white jacket'], ['female-f', 'Long wavy hair, vest'],
    ['male-a', 'Round glasses, green tee'], ['male-b', 'Bald, big beard'], ['male-c', 'Peaked cap, moustache'],
    ['male-d', 'Spiky hair, suit and tie'], ['male-e', 'Glasses, braces'], ['male-f', 'Messy hair, green tee'],
    ['worker', 'Hard hat, overalls'],
  ];
  var PARTS = ['hair', 'skin', 'top', 'bottom', 'shoes'];
  var HEX = /^#[0-9a-fA-F]{6}$/;

  /* playerFrom(saved): the player character from a saved choice
     { base, parts: { hair?, skin?, top?, bottom?, shoes? }, accessory: 'glasses' | 'sunglasses' | 'hearing' | null, wheelchair }.
     Anything missing or invalid (it comes from storage) falls back to the default host. */
  function playerFrom(saved) {
    var d = PLAYER_DEFAULT, sv = saved && typeof saved === 'object' ? saved : {};
    var base = SLOTS[sv.base] && BASES.some(function (b) { return b[0] === sv.base; }) ? sv.base : d.base;
    var parts = {}, src = sv.parts && typeof sv.parts === 'object' ? sv.parts : (base === d.base ? d.parts : {});
    PARTS.forEach(function (k) { if (HEX.test(src[k]) && SLOTS[base][k]) parts[k] = src[k]; });
    var acc = ACCESSORIES[sv.accessory] ? [sv.accessory] : null;
    return shape(PLAYER_TEXT, { base: base, parts: parts, accessories: acc, wheelchair: sv.wheelchair === true });
  }
  /* savedPlayer(): the player from localStorage, or the default host. savePlayer(saved) stores the choice and returns
     true, or keeps it for this page only and returns false where storage is blocked (Lavish's sandboxed preview). */
  var memo = null;
  function savedPlayer() {
    var raw = memo;
    try { var v = window.localStorage.getItem(PLAYER_KEY); if (v != null) raw = JSON.parse(v); } catch (e) { /* blocked or bad JSON */ }
    return playerFrom(raw);
  }
  function savePlayer(saved) {
    memo = saved;
    try { window.localStorage.setItem(PLAYER_KEY, JSON.stringify(saved)); return true; } catch (e) { return false; }
  }
  var player = playerFrom(PLAYER_DEFAULT);

  // ---- generated patrons ---------------------------------------------------------------
  var NAMES = ['Ade', 'Bea', 'Cyrus', 'Dalia', 'Emeka', 'Fern', 'Hana', 'Ivo', 'Jun', 'Kiri', 'Leila', 'Mateo', 'Nia', 'Oskar', 'Paz',
    'Quinn', 'Ravi', 'Sol', 'Tamsin', 'Uma', 'Viktor', 'Wren', 'Xiomara', 'Yusuf', 'Zadie', 'Arlo', 'Bilal', 'Coco', 'Dev', 'Esme',
    'Farah', 'Hugo', 'Ines', 'Jasper', 'Kofi', 'Lucia', 'Milo', 'Nadia', 'Omar', 'Pia', 'Remy', 'Saoirse', 'Tariq', 'Vera', 'Wes',
    'Yara', 'Ziggy', 'Ana', 'Bram', 'Celeste', 'Dmitri', 'Elif', 'Femi', 'Greta', 'Hiro', 'Ida', 'Jalen', 'Keziah', 'Lars', 'Mina',
    'Nico', 'Odette', 'Pavel', 'Rania', 'Soren', 'Tavi', 'Ula', 'Valentin', 'Wanjiru', 'Ximena', 'Yosef', 'Zara', 'Anouk', 'Benji',
    'Cleo', 'Dario', 'Effie', 'Gideon', 'Halima', 'Iggy', 'Juno', 'Kemal', 'Lotte', 'Mags', 'Nell', 'Otis', 'Pilar', 'Rufus', 'Sana', 'Tomas'];
  var QUIRKS = [
    'Orders the same thing every day, then reads the whole menu anyway.',
    'Carries a tote bag of library books, always one overdue.',
    'Brings their own mug, and a strong opinion about it.',
    'Sketches the other customers when they think nobody\'s looking.',
    'Talks to the plants. The plants are thriving.',
    'Training for a marathon, mostly by talking about it.',
    'Knows the Wi-Fi password by heart and shares it freely.',
    'Takes one sip, then forgets the cup until it\'s cold.',
    'Can\'t resist a crossword over someone\'s shoulder.',
    'Tips in exact change and a compliment.',
    'Learning a language one menu item at a time.',
    'Only ever sits facing the door.',
    'Hums along to the music, slightly behind the beat.',
    'Brings a board game and waits for someone to ask.',
    'Has a new hobby every week; this week, it\'s pottery.',
    'Writes thank-you notes on napkins.',
    'Reviews every pastry out loud, out of ten.',
    'Always mid-way through a very long podcast.',
  ];
  // [voice, samples]: samples[0] opens any ask, [1] when blocked on you, [2] when something failed.
  var VOICES = [
    ["Polite and brief; says thanks twice.", ["Could I borrow you a moment? Thanks. Thank you.", "I can't go on without you, sorry. Thanks. Thank you.", "Something's gone wrong, I think. Thanks. Thank you."]],
    ["Chatty; starts with \"so, funny story\".", ["So, funny story: I need you for a sec.", "So, funny story: I'm stuck until you weigh in.", "So, funny story: something just broke."]],
    ["Careful; one question, then another.", ["Can I ask you something? And maybe one more after?", "Am I waiting on you? And what should I do meanwhile?", "Did that just fail? And should I try again?"]],
    ["Cheerful and quick, lots of exclamation marks.", ["Quick one for you!", "Stuck! Need you!", "Oops! Something broke!"]],
    ["Calm and measured, like a weather report.", ["A small question is moving in, and it needs you.", "Things are holding steady until you weigh in.", "A brief failure, clearing once you've had a look."]],
    ["Dry and kind, with a small joke at the end.", ["Need you for a minute. I'll be quicker than the coffee.", "I'm stuck. Not in a deep way. Just stuck.", "Something broke. It wasn't me. Probably."]],
    ["Earnest; explains why before what.", ["So I can keep going, I need your answer on one thing.", "I can't go further without you, so here's where I've stopped.", "Because something failed, I'd like you to see it before I retry."]],
    ["Breezy; one line and done.", ["Got a sec?", "Stuck, need you.", "That broke. Look?"]],
  ];
  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function rng(seed) { // mulberry32
    var a = seed;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }


  var POOL = ['female-a', 'female-b', 'female-c', 'female-d', 'female-e', 'female-f', 'male-a', 'male-b', 'male-c', 'male-e', 'male-f', 'worker'];
  var CLOTHES = Object.keys(C).filter(function (k) { return k !== 'host'; }).map(function (k) { return C[k]; });
  var SPOTS = ['table', 'table', 'couch', 'counter', 'window'];
  var REGULAR_NAMES = REGULARS.map(function (r) { return r.name; }).concat(['You']);

  /* patron(seed, takenNames?): deterministic for a seed. Pass the names already on screen as
     takenNames to step past a clash; the same seed and the same list give the same name. */
  function patron(seed, takenNames) {
    var h = hash(String(seed)), r = rng(h);
    var pick = function (arr) { return arr[Math.floor(r() * arr.length)]; };
    var base = pick(POOL);
    var parts = { skin: pick(SKIN), hair: pick(HAIR), top: pick(CLOTHES), bottom: pick([C.denim, C.espresso, C.charcoal, C.olive, C.camel, C.plum]), shoes: pick([C.espresso, C.cream, C.terracotta, C.charcoal]), hat: pick(CLOTHES) };
    var acc = [];
    var a = r();
    if (a < 0.18) acc.push('glasses'); else if (a < 0.24) acc.push('sunglasses');
    if (r() < 0.06) acc.push('hearing');
    var look = { base: base, parts: parts, accessories: acc.length ? acc : null, wheelchair: r() < 0.07, scale: +(0.94 + r() * 0.1).toFixed(3) };
    var taken = (takenNames || []).concat(REGULAR_NAMES), i = h % NAMES.length, n = 0;
    while (taken.indexOf(NAMES[i]) >= 0 && n++ < NAMES.length) i = (i + 1) % NAMES.length;
    var v = pick(VOICES);
    return shape({ id: 'patron-' + h.toString(36), name: NAMES[i], role: 'Patron', personality: pick(QUIRKS), voice: v[0], samples: v[1], spot: pick(SPOTS), habit: '' }, look);
  }

  // ---- recolour the shared palette texture -------------------------------------------------
  function recolor(image, swaps) {
    var cv = document.createElement('canvas');
    cv.width = image.width; cv.height = image.height;
    var x = cv.getContext('2d', { willReadFrequently: true });
    x.drawImage(image, 0, 0);
    var cw = image.width / 16, ch = image.height / 4;
    Object.keys(swaps || {}).forEach(function (cell) {
      var cr = cell.split(','), t = parseInt(swaps[cell].slice(1), 16), tr = t >> 16, tg = (t >> 8) & 255, tb = t & 255;
      var img = x.getImageData(cr[0] * cw, cr[1] * ch, cw, ch), d = img.data, sum = 0, k;
      for (k = 0; k < d.length; k += 4) sum += 0.3 * d[k] + 0.59 * d[k + 1] + 0.11 * d[k + 2];
      var mean = sum / (d.length / 4) || 1;
      for (k = 0; k < d.length; k += 4) {
        var f = (0.3 * d[k] + 0.59 * d[k + 1] + 0.11 * d[k + 2]) / mean; // keep the cell's own shading
        d[k] = Math.min(255, tr * f); d[k + 1] = Math.min(255, tg * f); d[k + 2] = Math.min(255, tb * f);
      }
      x.putImageData(img, cr[0] * cw, cr[1] * ch);
    });
    return cv;
  }

  // ---- optional three.js helper ---------------------------------------------------------------
  var gltfCache = {}, texCache = {};
  function build(deps, c) {
    var T = deps.THREE, base = deps.base || './';
    var load = function (url) { return gltfCache[url] || (gltfCache[url] = deps.loader.loadAsync(base + url)); };
    var v = c.variant || {}, accs = v.accessories || [];
    return Promise.all([load(c.model), v.wheelchair ? load(WHEELCHAIR) : null].concat(accs.map(function (a) { return load(ACCESSORIES[a].model); })))
      .then(function (gl) {
        var g = gl[0], obj = deps.clone(g.scene), map = null;
        obj.traverse(function (o) { if (o.isMesh && !map) map = o.material.map; });
        var key = c.model + JSON.stringify(v.swaps || {}), tex = texCache[key];
        if (!tex && map) {
          tex = texCache[key] = new T.CanvasTexture(recolor(map.image, v.swaps));
          ['flipY', 'colorSpace', 'magFilter', 'minFilter', 'wrapS', 'wrapT', 'generateMipmaps'].forEach(function (p) { tex[p] = map[p]; });
        }
        var mat = null;
        obj.traverse(function (o) { if (o.isMesh) { if (!mat) { mat = o.material.clone(); mat.map = tex; } o.material = mat; } });
        if (v.wheelchair) obj.add(gl[1].scene.clone());
        var head = obj.getObjectByName('head');
        accs.forEach(function (a, i) {
          var m = gl[2 + i].scene.clone(), p = ACCESSORIES[a].pos;
          m.position.set(p[0], p[1], p[2]);
          (head || obj).add(m);
        });
        obj.scale.setScalar(c.scale || 1);
        var mixer = new T.AnimationMixer(obj), clips = c.clips || CLIPS, current = null;
        function play(pose, fade) {
          var want = clips[pose] || clips.idle;
          var clip = T.AnimationClip.findByName(g.animations, typeof want === 'string' ? want : want.clip);
          if (!clip) return null;
          var act = mixer.clipAction(clip);
          if (act === current) return act;
          act.reset().play();
          if (current) act.crossFadeFrom(current, fade == null ? 0.25 : fade, false);
          current = act;
          return act;
        }
        return { object: obj, mixer: mixer, play: play, animations: g.animations };
      });
  }

  window.CAFE_CAST = {
    regulars: regulars, player: player, patron: patron, clips: CLIPS, recolor: recolor, build: build, slots: SLOTS,
    playerFrom: playerFrom, savedPlayer: savedPlayer, savePlayer: savePlayer, playerKey: PLAYER_KEY,
    playerOptions: { defaults: PLAYER_DEFAULT, bases: BASES, parts: PARTS, accessories: Object.keys(ACCESSORIES),
      palettes: { skin: SKIN, hair: HAIR.filter(function (h, i) { return HAIR.indexOf(h) === i; }).concat(['#C9C3BC']),
        clothes: Object.keys(C).map(function (k) { return C[k]; }) } },
  };
})();
