# Switchboard: The Café, a beta view — design

Date: 2026-12-09. Draft for the first user's review. Revised the same day:
- The Café plays like an RPG.
- The line follows Home's sort setting (Q1, answered).
- The Café is 3D, built from CC0 models and rendered live with three.js on demand. Pre-rendered sprite sheets are the fallback.
- The first user's answers to the open questions are applied (§9 marks each one). The changes:
  - no ambient loop;
  - the character map and the player's place are remembered;
  - the table guest is swapped back into line;
  - you walk to agents and back;
  - only real dependencies block;
  - the Café can become `view.default` after beta;
  - the archived-shown count, sounds with a mute button, and "Your character" are settings.

The brief is `docs/designs/2026-12-09-cafe-view-prompt.md`, including its "It plays like an RPG" section and its "Look" bullet. This spec covers:
- the beta flag;
- the theme interface (a 3D scene manifest, a nav grid, a cast of CC0 models);
- the new dependency;
- the assets and their credits;
- the state mapping;
- the player and its input;
- the dialogue box and the quest log;
- the rendering loop;
- the performance, memory and accessibility requirements;
- the tests and the build order.

The mockup (`docs/designs/cafe-view.html`), the characters (`docs/designs/cafe/characters.js`, `docs/designs/cafe-characters.html`) and the art comparison (`docs/designs/cafe-art-options.html`) are separate deliverables. Where this spec names a spot, a clip or the cast contract, those deliverables use the same names.

## 1. Why, and what it is not

- **Why:** the Café shows the same facts as Home: who is working, who is idle, and who is waiting on you. It shows them as a warm, funny little 3D game you can glance at or walk around in. You answer from it with the controls you already know, shown as dialogue choices.
- **Not a new way to answer.** Every answer goes through the ask card's code (5.10). The Café is a different picture of the Snapshot, not a second inbox.
- **Not a dashboard.** It has no counts, charts or filters beyond what the scene and the quest log show. Its text equivalent (6.3) is a sentence, not a table.
- **Beta.** It's off by default and hidden while off. It can change or go away without a migration. With the flag off, none of its code or assets loads (4.6).

## 2. Facts found in the code

- **Views.** Home, Overview and Focus are one router view, `{ kind: 'home' }`, in three modes (`Mode` in `src/renderer/home/state.ts:9`). The mode is the pane's own state, so the switcher, the title and ⌘1–⌘3 redraw in place (`src/renderer/views/home.ts:1-14`).
  - `showHome(mode)` (`views/home.ts:81`) switches modes. It remembers Home and Overview in `home.view`, but not Focus.
  - `paintSwitcher()` (`views/home.ts:94`) presses the right button, and it runs after every render (`src/renderer/main.ts:20-23`).
  - The switcher's buttons are static HTML in `src/renderer/index.html:12-15`, with `data-mode`.
- **View commands.** `view.home`, `view.overview` and `view.focus` are `runsIn: 'renderer'` commands, bound to ⌘1–⌘3 (`src/main/commands/home.ts`). `DEFAULT_KEYBINDINGS` spreads them in (`src/main/config/keybindings.ts:30`). The window runs them through `runHomeCommand` (`views/home.ts:100`).
- **Keys in the window.**
  - **One listener runs every binding.** It's in `src/renderer/views/palette.ts:51`, in the bubbling phase. It returns at once when `e.defaultPrevented` or `e.isComposing`, so "a field, a dialog or Monaco that acted on a key keeps it". It resolves keys with `resolveKey` (`src/renderer/keys.ts:56`) against `context()` (`src/renderer/commands.ts:36`).
  - **No default binding uses a bare arrow key, letter, digit, Space or Enter.** The full defaults are in `keybindings.ts:18-33`, `commands/home.ts` and `commands/claude.ts`.
    - The bare `backspace` binding needs `agentOpen`, which is false on the home pane.
    - `cmd+up` and `cmd+down` (`asks.previous` and `asks.next`, `!textInputFocus`), `cmd+b` (`!textInputFocus`), `cmd+z` and ⌘1–⌘3 all carry ⌘.
  - **Other document listeners:**
    - Escape closes a find (`commands.ts:174`, skipped when `defaultPrevented`), hides tooltips (`home/tip.ts:115`) and closes the trash reveal (`views/trash.ts:217`).
    - Enter sends from a `.hpane textarea[data-for]` (`home/cards.ts:341`).
  - **`textInputFocus`** comes from `typing()` (`commands.ts:30`).
- **`when` is evaluated in the window.** The key handler and the palette (`palette.ts:324`) skip a binding or command whose `when` is false.
- **Settings.**
  - Each leaf of `Settings` (`src/shared/types.ts:201`) has a `spec(...)` line in `BUILTIN_SETTINGS` (`src/main/config/schema.ts`), with its default taken from `DEFAULT_SETTINGS` (`src/shared/defaults.ts`).
  - `tests/unit/config/settings-complete.test.ts` fails on a leaf that has no spec.
  - All settings groups the settings by `category` on its own (`src/renderer/views/all-settings.ts:90`).
  - The Settings modal's screen list is `SCREENS` (`src/renderer/views/settings-modal.ts:9`).
- **Home's order and its sort setting.**
  - The setting is `home.sortOrder`, `'oldest' | 'newest'` (`schema.ts:124`: "Blocked asks always lead Needs you").
  - Home reads it through `homePrefs(settings).sortOrder` (`home/state.ts:34`). `feedGroups` (`home/cards.ts:93`) passes it to `groupFeed`, which sorts Needs you with `byNeed(sortOrder)` (`home/order.ts:31`): blocked first, then by `since` in the sort order.
  - `needsOrder(asks, sortOrder)` (`order.ts:35`) is the same sort on its own.
  - The by Oldest / by Newest toggle is `sortToggle()` (`cards.ts:120`), and its `data-h="sort"` button runs `home.toggleSort` (`cards.ts:336`, `views/home.ts:104-106`), which writes the setting.
  - `openNeeds` (`order.ts:26`) drops the asks of trashed agents and keeps machine asks.
- **Answer controls.**
  - `kindOf` (`cards.ts:35`) gives an ask's icon and kind words. `quick` (`:131`) draws the quick answers for each kind, and `needCard` (`:161`) draws the whole card.
  - One document listener (`:305`) handles every `.hpane [data-h]` button, and Enter in a `.hpane textarea[data-for]` sends (`:341`).
  - `answer` and `handle` (`state.ts:54`, `:86`) send or mark handled, and record the receipt in `home.visit`.
  - `paint` (`views/home.ts:23`) rewrites the pane but keeps reply drafts, the caret and the scroll.
- **Ask for status.** `askStatus(id)` (`src/renderer/views/status.ts:116`) is the one handler every Ask for status icon uses. `pendingAsk` (`:51`) is the "asked, not replied yet" state.
- **Archive and remove.** `removed` and `archived` are in `src/renderer/views/trash.ts:20-22`. An archived agent comes back once anything happens (`wokeUp`, `src/shared/status.ts:390`, applied in `src/main/core.ts:1903`). Its open asks still show in Home, because `openNeeds` drops only trashed agents.
- **Machines.** `online(s)` and `cantReply(s)` are in `src/renderer/router.ts:213-218`.
- **Plugins aren't built yet.** There's no plugin host, no `packages/plugin-api` and no `utilityProcess`. The plugin spec (`2026-11-21-commands-config-cli-plugins-design.md` §2) lists "Themes as plugins" as a non-goal. Its stage-2 views are sandboxed `WebContentsView` pages (§5.7). The plugin spec allows no new runtime dependency without approval (§3).
- **The CSP** is `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'self'` (`src/renderer/index.html:6`).
  - Bundled files and `data:` images load. Nothing from the network does.
  - **`blob:` URLs are blocked** for images and for `fetch` (connect falls back to `default-src`). That matters for embedded glTF textures (4.6).
  - **WebAssembly is blocked** (no `'wasm-unsafe-eval'`). So no Draco or meshopt decoder, and no Rive or dotLottie runtime, without a CSP change.
  - three.js itself is plain JavaScript and needs no `eval`, so it runs under this CSP (as measured in the art comparison).
- **The window loads the built renderer with `loadFile`** (`src/main/index.ts:114`). Assets are files next to `index.html`, under the same origin.
- **Dependencies.** The app has **no runtime `dependencies`**: everything the renderer needs is a `devDependency` that Vite bundles.
  - The precedent for a large library is Monaco: `monaco-editor` is a devDependency, loaded as a lazy chunk.
  - `tests/unit/build-monaco.test.ts` checks it stays out of the entry chunk.
  - `playwright` is already a devDependency.
  - There's no third-party notices file in the app today.
- **The main pane is a polite live region.** `<section class="main" aria-live="polite">` (`index.html:21`). A game inside it would be read aloud on every change unless it opts out (6.3).
- **Precedents.**
  - `localStorage` already keeps renderer-only state: the palette's recent commands (`views/palette.ts:81`) and the sidebar's collapsed sections (`views/sidebar.ts:84`).
  - Views and modules are loaded with `import.meta.glob` (`main.ts:14`).
  - Dark mode is `prefers-color-scheme`, driven by `appearance.mode` (`src/shared/appearance.ts:175`).
  - The focus ring is `outline: 3px solid var(--focus)` (`src/renderer/styles.css:51`).
  - The window redraws the current view every 30 s for the clocks (`main.ts`, `CLOCK_TICK_MS`).
- **CPU.** The renderer once sat at 100% CPU. The fix pushes a Snapshot only when it changed and skips identical redraws (commit `1d2cc04`). The Café must keep that property (6.1).
- **From the art comparison** (`cafe-art-options.html`, measured 9 December 2026):
  - **three.js 0.187.0** (MIT): a minimal glTF player (WebGLRenderer, GLTFLoader, AnimationMixer, SkeletonUtils) bundled with the repo's Vite is **748 KB raw, 166 KB gzip**. Electron ships files uncompressed, so **raw is what grows the app**.
  - **Kenney Furniture Kit:** CC0, 140 assets.
  - **Quaternius Universal Base Characters:** CC0, but only a free portion. They're about 13k triangles each.
  - **Mixing art families** (Kenney with Quaternius) clashes, so pick one family.
  - **There's no typing clip** in the stock animation sets, so "working" is sitting plus a laptop prop.

## 3. The beta flag

### 3.1 Settings

- **`src/shared/types.ts`**, in `Settings`:
  ```ts
  /** Beta features (cafe spec 3): off until turned on in Settings → Beta. */
  beta: {
    cafe: boolean;
    cafeTheme: string;
    /** How many archived agents stand outside the window, the most recently archived first; 0 hides them (Q7). */
    cafeArchivedShown: number;
    /** The Café's sounds; the mute button in the Café's own controls flips it (Q6). */
    cafeSounds: boolean;
    /**
     * Your character (3.4): a cast model id; colour per slot ('skin', 'hair', 'top', …) → '#rrggbb'; accessories
     * from 'glasses' | 'sunglasses' | 'hearing' (none is []); and whether you use a wheelchair. '' and {} use the theme's own player.
     */
    cafePlayer: { model: string; colours: Record<string, string>; accessories: string[]; wheelchair: boolean };
    /** Points and levels (5.16): the daily tally, badges and levels. Off hides them and pauses counting. */
    cafePoints: boolean;
  };
  ```
- **`src/shared/defaults.ts`:** `beta: { cafe: false, cafeTheme: 'corner-cafe', cafeArchivedShown: 5, cafeSounds: false, cafePlayer: { model: '', colours: {}, accessories: [], wheelchair: false }, cafePoints: true }` (sounds off by default: user's later choice, 2026-12-14).
- **`src/main/config/schema.ts`**, nine lines in a new `'Beta'` category:
  ```ts
  spec('beta.cafe', 'boolean', 'Beta', 'Show The Café: a fourth view (⌘4), a little 3D game where agents are characters in a coffeehouse. Beta: it may change or go away.'),
  spec('beta.cafeTheme', 'string', 'Beta', "The Café's scene: corner-cafe. An unknown id uses corner-cafe."),
  { ...spec('beta.cafeArchivedShown', 'number', 'Beta', 'How many archived agents stand outside the Café window, the most recently archived first. 0 hides them.'), min: 0, max: 10 },
  spec('beta.cafeSounds', 'boolean', 'Beta', "The Café's sounds: the door, the line, thank-yous and dialogue. The mute button in the Café turns them off and on."),
  spec('beta.cafePlayer.model', 'string', 'Beta', "Your character in the Café: a model from the scene's cast. Empty uses the scene's own."),
  spec('beta.cafePlayer.colours', 'map', 'Beta', "Your character's colours, by part (skin, hair, top, …), as #rrggbb.", undefined,
    { additionalProperties: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } }),
  spec('beta.cafePlayer.accessories', 'list', 'Beta', "Your character's accessories: glasses, sunglasses, hearing (a hearing aid). Empty for none.", undefined,
    { items: { enum: ['glasses', 'sunglasses', 'hearing'] }, uniqueItems: true }),
  spec('beta.cafePlayer.wheelchair', 'boolean', 'Beta', 'Your character uses a wheelchair, with its own sit and move clips.'),
  spec('beta.cafePoints', 'boolean', 'Beta', "The Café's points and levels: a daily tally of your answers, badges and levels. Off hides them and stops counting; what was counted stays."),
  ```
  - `cafeTheme` is a `string`, not an `enum`, for the same reason `appearance.palette` is one: a later theme's id must read cleanly. An unknown id falls back to `corner-cafe`.
  - With one theme, an enum would be a picker with one choice.
  - `cafeArchivedShown` is also capped by the theme's `outside` cells: Corner Café has 5. A larger value shows as many as fit.
  - `cafePlayer` is checked against the chosen theme when it's read. An unknown model, or a slot the model doesn't have, falls back to the theme's player, or to that slot's own colour. An accessory the theme's `cast.accessories` lacks is skipped. A wheelchair on a theme without one is drawn without it, with the standard clips. So a theme change never breaks it.
- **Generated copies.** The JSON Schema copies in `resources/schemas/` must be regenerated (`UPDATE_SCHEMAS=1`). The settings-complete test then passes with no other change.
- **Old fixtures.** The window reads the flags with optional chaining, `snap.settings.beta?.cafe === true`, because old fixtures and databases have no `beta` (the same as `view?.default` in `views/home.ts:72`).
- **Points and levels** are on by default, because the first user wants them (Q10, 5.16).

### 3.2 Settings → Beta

- **A new screen,** `{ kind: 'beta' }`, in `src/renderer/views/beta.ts`. It's added to `View` in `router.ts`, to `SCREENS` after Appearance and before Keyboard shortcuts, and to `SCREEN_ARG` as `beta`, so `settings.open { screen: 'beta' }` works.
- **What it shows:**
  - A switch, **The Café**: "A playful fourth view: a little 3D game where your agents are characters in a coffeehouse. ⌘4 opens it." It's followed by a "Beta" tag and the line "Beta features may change or go away."
  - While it's on, a **The Café** group below the switch holds:
    - **Scene**, a `<select>` of the built-in themes by name. It shows only when more than one theme exists. With one theme, it's the line "Scene: Corner Café".
    - **Sounds**, a switch for `beta.cafeSounds`. It's the same setting as the Café's mute button (5.13).
    - **Archived agents outside**, a number field from 0 to 10 for `beta.cafeArchivedShown`, with the hint "The most recently archived stand outside the window. 0 hides them."
    - **Your character** (3.4).
    - **Points and levels**, a switch for `beta.cafePoints`, and **Reset progress…**. Reset asks "Clear your tally, experience and badges? This can't be undone." first, then empties the points tables (5.16).
    - **About the art**, a link to the chosen theme's credits (4.7).
- **Writes** go through `window.inbox.updateSettings({ beta: { … } })`, as every other screen does.
- **All settings** lists every `beta.*` setting under "Beta" with no extra work.

### 3.4 Your character

The first user picks their own character from the cast pack.

- **The model.** A row of buttons, one per model in `cast.models`, each showing that model's portrait (5.10) and named by the model's label, such as "Model 3: short hair, round face".
  - The regulars' models are offered too.
  - Model and colours identical to a regular's are refused with "That's Mo's look; change a colour", so you never look like an agent.
- **The colours.** For each slot the chosen model has (`cast.slots[model]`: skin, hair, top, bottom, shoes, and so on), a row of named swatches from `cast.swatches[slot]`. Each swatch is a radio button named by its colour word ("Hair: auburn"), not only shown by its colour.
- **Accessories.** A group of choices, None, Glasses, Sunglasses and Hearing aid, from `cast.accessories`. None clears the others. Glasses and sunglasses replace each other, and a hearing aid can go with either.
- **Wheelchair.** A switch, "Uses a wheelchair". It attaches `cast.accessories.wheelchair` and uses the wheelchair clips, as the regular who uses one does (4.2).
- **A preview** portrait updates as you pick. Picks stay in the form and aren't written on every click, as in the approved design.
- **Save** writes the whole `beta.cafePlayer` (model, colours, accessories, wheelchair) in one `updateSettings`. It's disabled until something changed, and refused, with the reason shown, for a look equal to a regular's. On Save, the Café, if it's open, swaps the player's model or recolours it in place, with no reload. Before Save, nothing in the Café changes.
- **Reset** puts the form back to the theme's own player. Like any pick, that takes Save to write it. Leaving the group with unsaved picks drops them, with no prompt.
- **The portraits** come from the Café's lazy chunk (4.6), which loads only when this group opens. While it loads, the buttons show their labels alone.
- **The regulars don't change.** The eight regulars, their looks and their names stay exactly as in the characters deliverable (`docs/designs/cafe-characters.html`). Noor stays as drawn, without a hijab. The picker only ever changes your own character.

### 3.3 The switcher button, `view.cafe` and ⌘4

- **`index.html`:** a 4th button after Focus, `data-mode="cafe"`, `aria-label="The Café"`, `title="The Café (⌘4)"`, `hidden`, with a cup icon in the same 16×16 stroke style. It takes the existing `.views button` styles and focus ring unchanged. The global `[hidden] { display: none !important }` rule (`styles.css:492`) hides it.
- **`paintSwitcher()`** also sets `b.hidden = b.dataset.mode === 'cafe' && !cafeOn()`. It already runs after every render, so turning the flag on or off shows or hides the button with no new listener.
- **`src/main/commands/home.ts`:**
  ```ts
  { id: 'view.cafe', title: 'Show The Café', category: 'View', runsIn: 'renderer', when: 'betaCafe' },
  // HOME_KEYBINDINGS
  { key: 'cmd+4', command: 'view.cafe', when: 'betaCafe' },
  ```
- **`context()`** adds `betaCafe: snap.settings.beta?.cafe === true`. With the flag off, the palette hides the command, ⌘4 does nothing, and the key stays free for a user binding.
- **The mode.**
  - `Mode` becomes `'home' | 'overview' | 'focus' | 'cafe'`.
  - `NAME.cafe = 'The Café'`, `COMMAND_MODE['view.cafe'] = 'cafe'`.
  - `renderers.cafe` is a small stub that `import()`s the Café's chunk (4.6) and shows "Opening the café…" until it's ready.
  - Like Focus, the Café isn't remembered: `showHome` already remembers only Home and Overview.
- **The default view (Q3, answered).** The Café can be the view the app opens on, once it's out of beta. While it's beta, `view.default` has no `cafe` value. Leaving beta adds three things:
  - `['cafe', 'The Café: your agents as characters in a coffeehouse.']` to `view.default`'s enum (`schema.ts`) and to its `Settings` type;
  - a matching case in `launch()` (`views/home.ts:71`);
  - a fallback, so that `view.default: 'cafe'` with the Café unavailable (WebGL off, 4.4) opens `home.lastFeedMode`.
- **Guards.**
  - `runHomeCommand('view.cafe')` with the flag off does nothing. This covers `switchboard --command view.cafe`, which skips `when`.
  - If the flag turns off while the Café shows, the next render shows `home.lastFeedMode`.
- **The sidebar stays,** and ⌘1–⌘3 switch away, because the Café is a mode of the same pane. Section 5.8 keeps every ⌘ binding working while the game has focus.

## 4. The theme interface

### 4.1 Where themes live and how one is chosen

- **A theme is a folder of data:** `src/renderer/cafe/themes/<id>/`. It holds:
  - `theme.json` (the manifest, 4.2);
  - `assets/` (`.glb` models, `.png` textures, optional `.ogg` sounds);
  - the asset packs' own licence files, kept as shipped (4.7).
- **Collecting them.** `src/renderer/cafe/themes.ts` collects them with `import.meta.glob('./themes/*/theme.json', { eager: true })`, and the assets with `import.meta.glob('./themes/*/assets/*', { query: '?url', import: 'default' })`. Vite copies the assets into the build with hashed names, and the theme's paths resolve to those URLs. That's the `import.meta.glob` pattern `main.ts` uses for views.
- **A second theme,** such as a neighbourhood bar, is one more folder. No other file changes.
- **Choosing.** `themeFor(id)` returns the theme with that id, else `corner-cafe`. The id is `beta.cafeTheme`.
- **Later, external themes** use exactly this format, because built-in themes are already data only (4.5). Loading one from `~/.switchboard/themes/<id>/` needs main to serve its files under the window's origin. That isn't designed here (8, phase 5). The plugin spec's stage-2 views can't carry a theme, because those run in a separate sandboxed page, and the game must share the window's focus, live region and ask card handlers. External themes are allowed later, as data only (Q5, answered). The plugin spec's "Themes as plugins" non-goal (§2) is to be lifted for data-only themes, and only for them: a plugin may point at a theme folder (`contributes.cafeThemes`), which is loaded with the same rules as a folder in `~/.switchboard/themes/`. Loading external themes stays phase 5, and isn't planned now.

### 4.2 The manifest

`src/renderer/cafe/theme.ts` holds the types. `theme.json` is one `CafeTheme`.

```ts
/** A nav grid cell: x is the column, z the row, on the floor plane. Every spot is one. */
export interface Cell { x: number; z: number }
export type Dir = 'north' | 'east' | 'south' | 'west';
export type Rot = 0 | 90 | 180 | 270;
type V3 = { x: number; y: number; z: number };

// ---------- The scene ----------

export interface Placement {
  model: string;            // a key of scene.models
  cell: Cell;               // where its origin sits
  rot: Rot;
  scale?: number;           // default 1
  y?: number;               // lift, in metres (a mug on a table)
  /** The cells it blocks, relative to `cell` before rotation; default [[0, 0]]. [] for a rug or a lamp on a table. */
  footprint?: [number, number][];
}

export interface Scene {
  /** Model id → asset path in assets/: one GLB per prop (Kenney's Furniture Kit), or one café GLB, or a shell plus props. */
  models: Record<string, string>;
  /** Every placed model. A one-GLB café is one placement with an explicit footprint list. */
  place: Placement[];
  /** The colour behind the scene, per mode. */
  background: { light: string; dark: string };
}

export interface Nav {
  /** The grid over the floor: cols × rows cells of `cell` metres, its (0, 0) corner at `origin` (world x, z). */
  cols: number;
  rows: number;
  cell: number;             // metres per cell; Corner Café uses 0.5
  origin: { x: number; z: number };
  /** 1 = blocked: walls, the window's glass, the counter's back. Row-major. Props' footprints are added to it (4.3). */
  blocked: (0 | 1)[];
}

export interface Seat extends Cell {
  id: string;
  /** Tables are where agents work; the couch and the counter are where they rest. */
  area: 'table' | 'couch' | 'counter';
  face: Dir;
  /** Height of the seat, in metres, so a sitting clip lands on it. */
  y: number;
}

export interface Spots {
  /** In through door.outside → door.inside, and out the same way. door.outside is on the street. */
  door: { inside: Cell; outside: Cell };
  /** The line to my table. [0] is first in line, next to myTable.player. Its length is the line's capacity. */
  queue: Cell[];
  /** player: my seat, where I start each visit. guest: where the agent I'm talking to sits, across from me. */
  myTable: { player: Seat; guest: Seat };
  seats: Seat[];
  /** Places to stand when every seat of the right kind is taken. */
  standing: Cell[];
  /** Street cells seen through the window, where archived agents stand. */
  outside: Cell[];
  /** Where the "+N more inside" chip and the signed-out machine note show, by the door. */
  noticeboard: Cell;
}

export interface Camera {
  /** A three-quarter (isometric-style) view at a fixed angle. Orthographic, so sizes don't shrink with depth and DOM overlays line up. */
  kind: 'orthographic';
  yaw: number;              // degrees around the vertical axis; 45 for isometric. It never changes, so the keys' directions don't either.
  pitch: number;            // degrees down from horizontal; 35.264 for true isometric
  /** "Whole café": the point it looks at, and the world metres that must fit the pane, never cropped. */
  target: V3;
  frame: { w: number; h: number };
  /** Following the player (the default, 5.15): the metres in view, and the dead zone, as a fraction of the view, where the player moves without the camera moving. */
  follow: { frame: { w: number; h: number }; deadZone: number };
}

export interface Light { color: string; intensity: number }
export interface Lighting {
  ambient: Light;                                  // a hemisphere light: sky colour, ground colour = ambient
  sun: Light & { dir: V3 };                        // one directional light, with no shadow map (6.1)
  /** Soft round blob shadows under characters and props: no shadow map. */
  blobShadows: boolean;
  /** Dark mode: evening light, the lamps "on". Same shape, replacing what it names. */
  dark?: Partial<Omit<Lighting, 'dark'>>;
}

// ---------- The cast ----------

/** The clips each character model must have, by the GLB's own clip names. */
export interface Clips {
  idle: string;
  walk: string;
  sit: string;
  /** No stock typing clip exists: work is a sitting clip plus a prop (a laptop) placed in front of the seat. */
  work: string | { clip: string; prop: string };
  wave: string;
  /** Optional; without one, talking is a small head nod the app adds. */
  talk?: string;
}

export interface CastMember {
  id: string;               // stable within the theme: 'mo', or 'patron-3f9a…' for a patron
  name: string;             // the character's name, e.g. "Mo"
  personality: string;      // one line, for the character sheet
  voice: string;            // a one-line voice for when it talks: "Right, so here's the thing…"
  model: string;            // a key of cast.models
  variant: Variant;         // its colours and extras on that model
  scale: number;            // 1 = the model's own size
  role?: string;            // flavour from the character sheet: "The storyteller"
  habit?: string;           // flavour: what it does when idle, in words (no clip)
  /** Its own clips, replacing cast.clips by name: a wheelchair user's sit and walk. */
  clips?: Partial<Clips>;
}

/**
 * A look on top of a model, never new geometry. Kenney's Mini Characters use one material over one 512×512 palette
 * texture (16 × 4 colour cells), so colours are cell swaps, 'col,row' → '#rrggbb', keeping each cell's shading.
 */
export interface Variant {
  swaps?: Record<string, string>;
  accessories?: string[];   // keys of cast.accessories, attached to the head bone
  wheelchair?: boolean;     // attaches cast.accessories.wheelchair to the root, with the member's own clips
}

/** Patrons are picked from these lists by seed (4.3). Data, not a function. */
export interface PatronPool {
  models: string[];
  /** For each slot, the swatches patrons draw from (keys of cast.swatches[slot]). */
  colours: Record<string, string[]>;
  names: string[];
  scale: [min: number, max: number];
}

export interface Cast {
  /** Character model id → asset path, and a label for the "Your character" picker (3.4). One family only (2). */
  models: Record<string, { file: string; label: string }>;
  /** For each model, which palette cell is which part: { skin: '3,1', hair: '7,0', top: '10,2', … }. */
  slots: Record<string, Record<string, string>>;
  /** Named colours per part, for patrons and the picker: { hair: [{ name: 'auburn', hex: '#8a3b1f' }, …] }. */
  swatches: Record<string, { name: string; hex: string }[]>;
  /** Extra models attached to a character: glasses, hearing aid, wheelchair, each with its asset and offset. */
  accessories: Record<string, { file: string; pos: [number, number, number] }>;
  /** The 8 regulars, as in the characters deliverable, each distinct in model and colours, not only in colour. */
  regulars: CastMember[];
  /** Me, the café's host. Its name shows as "You". beta.cafePlayer overrides its model and colours (3.4). */
  player: Omit<CastMember, 'personality' | 'voice'>;
  patrons: PatronPool;
  clips: Clips;
}

// ---------- The rest ----------

export interface Copy {
  place: string;            // "Corner Café": the sign in the scene, and the game's accessible name
  line: string;             // "the line"
  table: string;            // "your table"
  outside: string;          // "outside"
  moreInside: string;       // "+{n} more inside"
  moreInLine: string;       // "+{n} more in line"
  thanks: string[];         // the thank-you beat's line: "Cheers!", "You're a star."
  bye: string;              // the dialogue's close choice: "See you in a bit"
}

export interface Credit {
  title: string;            // "Furniture Kit"
  author: string;           // "Kenney"
  source: string;           // the page it was downloaded from
  licence: 'CC0-1.0';       // built-in themes: CC0 only (4.7)
  version?: string;         // the pack's version or download date
  files: string[];          // every assets/ file that came from it
}

export interface CafeTheme {
  manifest: { id: string; name: string; version: string; description?: string; api: 1 };
  scene: Scene;
  nav: Nav;
  spots: Spots;
  camera: Camera;
  lighting: Lighting;
  cast: Cast;
  copy: Copy;
  credits: Credit[];
  /** assets/ files only (5.13). door: someone comes or goes; bell: someone joins the line; thanks: the thank-you beat; blip: the dialogue's text. */
  sounds?: Partial<Record<'door' | 'bell' | 'thanks' | 'blip', string>>;
  /** Placed models that only look right moving (a ceiling fan), held still under reduced motion: placement indices. */
  reducedMotion?: { still: number[] };
}
```

- **The cast contract.** The scene sees the cast as `{ regulars, player, patron(seed, takenNames?), clips }`, the shape `characters.js` uses.
  - `patron` is the app's `patronOf(theme.cast.patrons, seed, takenNames)` (4.3), not a function in the theme, so the theme stays JSON.
  - `characters.js`'s `recolor` and `build` helpers become the app's `threeRig` code (4.4).
- **What a theme must hold** (checked by a unit test, 7.1):
  - `theme.json` round-trips through `JSON.parse(JSON.stringify(…))` unchanged, so it's data only;
  - every model, variant, texture, sound and credit file it names exists in `assets/`, and every file in `assets/` is named by some credit;
  - `nav.blocked` has `cols × rows` entries;
  - every spot is a free cell (after footprints, 4.3) and is reachable from `door.inside` by the path-finder (5.9);
  - every `outside` cell is reachable from `door.outside` but not through the window;
  - `queue[0]` is next to `myTable.player`, and `myTable.guest` is next to `myTable.player`;
  - no two spots share a cell;
  - at least one seat in each area;
  - at least `25 − queue.length − 1` seats plus standing cells, so 25 characters always fit;
  - every character model has every clip in `clips`, and every member's own `clips`;
  - every swap names a cell in the 16 × 4 palette, every slot names a model in `cast.models`, and every accessory exists;
  - no patron colour combination equals a regular's look;
  - unique ids;
  - `regulars.length ≥ 1`.
- **Corner Café** (from the scene mockup's layout deliverable) is a small café in one fixed view.
  - Its nav grid is about 24 × 16 cells of 0.5 m, a 12 m × 8 m room including the street strip.
  - Its props are from Kenney's Furniture Kit, and its people are from Kenney's Mini Characters 2.0 (4.7).
  - It has 5 `outside` cells, matching `beta.cafeArchivedShown`'s default.
  - Its camera follows the approved design (`docs/designs/cafe/cafe-scene.js`: `yaw: 27, pitch: 37, followZoom: 0.78`), not true isometric's 45° and 35.264°: orthographic, at 27° yaw and 37° pitch. Following shows 78% of the café's span centred on the player, so `camera.follow.frame` is 0.78 × `camera.frame`. "Whole café" frames the whole room (5.15, Q12).

### 4.3 How the app reads a theme

- **The nav grid.** The blocked cells are `nav.blocked`, plus each placement's `footprint`, rotated by `rot` and offset by `cell`: a pure function (`cafe/nav.ts`), so collision is data, and the tests and the scene agree.
- **Patrons.** `patronOf(pool, seed, takenNames)` uses a small seeded generator (mulberry32 on `seed`, about 6 lines) to pick:
  - a model;
  - one swatch per slot from `pool.colours`;
  - a name not in `takenNames`, trying the next name when it's taken;
  - a scale in `pool.scale`.
  
  Its id is `patron-<seed hex>`. It's pure, so the same session gets the same patron after a restart (the names on screen are part of its input). Its `personality` and `voice` come from a small pool in the app's copy.
- **Your character** (approved 2026-12-09). The player is `cast.player`, with `beta.cafePlayer`'s model, colours, accessories and wheelchair over it (3.1, 3.4). Its colours become `swaps` through `cast.slots[model]`.
- **What a theme never gets:** the Snapshot, agent names, messages or `window.inbox`. It has no code to receive them with. The app draws every agent fact itself: the head marks, name tags, dialogue and quest log, all in the DOM.

### 4.4 The art boundary: rigs

The scene never moves a model or plays a clip itself. For each character on screen, it holds one `Rig` and drives it with pose, path, talking and beat calls. This is the art comparison's `drawCharacter(spec)`, with the scene's one canvas in place of an element. All rigs share one renderer, one scene graph and one canvas.

```ts
/** What the scene drives for one character. The app implements rigs; a theme never does. */
export interface Rig {
  /** The cell it stands on, or will stand on when its walk ends. */
  readonly cell: Cell;
  /** Where its overlay button goes and where its head is (for the mark and the name tag), in the canvas's CSS pixels. It changes only while it moves, or on a resize. */
  readonly box: { x: number; y: number; w: number; h: number };
  readonly head: { x: number; y: number };
  /** Settle into a clip at its cell, facing `face`: cross-fade 0.2 s, or snap with animate: false. */
  pose(anim: 'idle' | 'sit' | 'work', face: Dir, o: { animate: boolean; seat?: Seat }): void;
  /** Walk the path cell by cell with the walk clip, turning smoothly; it resolves on arrival. animate: false (a first draw, reduced motion) jumps there with a short fade. */
  walk(path: Cell[], o: { animate: boolean }): Promise<void>;
  /** 'thank': turn to the player and play wave once, with its copy.thanks line over its head, 1.2 s. It resolves when the beat ends, or at once with animate: false. */
  beat(b: 'thank', o: { animate: boolean }): Promise<void>;
  /** The talk clip or nod: on while its dialogue text types out, and later for voice mode (5.10). */
  talking(on: boolean): void;
  /** Offline: drawn faded (opacity 0.4, desaturated), with its clip held still. */
  faded(on: boolean): void;
  /** True while it has anything to animate: a path, a cross-fade, a beat, a fade or talking. Never because its agent is working (5.12). */
  awake(): boolean;
  /** Advance by dt seconds. The scene calls it only while awake(). */
  update(dt: number): void;
  /** Frees what it made (cloned materials, mixer). Shared geometry and textures belong to the scene's asset cache. */
  destroy(): void;
}

export type MakeRig = (member: CastMember, scene: CafeScene) => Rig;
```

- **v1: `threeRig`** (`src/renderer/cafe/rigs/three.ts`).
  - **Cloning.** The model's GLB loads once per visit into the scene's asset cache. Each character is `SkeletonUtils.clone(gltf.scene)`, so skinned meshes get their own skeleton.
  - **Colours and extras.** A variant's `swaps` recolour a copy of the palette texture, cached per distinct swap set (the `recolor` step in `characters.js`), on a cloned material. Accessories attach to the head bone, and the wheelchair to the root.
  - **Animation.** Each rig has one `AnimationMixer`, with an action per clip, and `crossFadeTo` between them. `work` adds its prop model in front of the seat.
  - **Walking** moves the root at 2 m/s (4 cells a second) and turns at up to 540° a second. A path that would take over 6 s is walked faster, so no walk takes longer than 6 s.
  - **Settling.** Once a cross-fade ends on a looping clip, the rig holds that pose and reports itself asleep. Its mixer isn't updated again until it has something new to do. A working agent is drawn seated with its laptop, held still: the `…` over its head says it's working (Q11, answered).
  - **Screen positions.** `box` and `head` come from projecting the root and a head-height point with the orthographic camera. That's linear, and recomputed only when the rig or the camera moves, or the canvas resizes.
- **Fallback: `spriteRig`** (`rigs/sprite.ts`), used only if P3 or M1 fails (Q17, answered: acceptable), or where WebGL is unavailable.
  - **Baking.** `scripts/bake-cafe.ts` (dev only) renders each character model, variant and clip from the theme's own camera, at 8 directions and 12 frames a second, in Playwright's Chromium. It writes WebP sheets plus a frame table into the build, so the theme doesn't change.
  - **Drawing.** The rig draws its frames into a 2D canvas with the same calls. The overlay, input, model and moves don't change.
  - **The cost.** No three.js at run time. The art comparison estimates 4–12 MB of sheets, with patron variety limited to the baked pool.
- **Where WebGL is unavailable** (the context can't be made, or is lost and not restored within 2 s), and no sprite sheets ship, the Café shows a still notice: "The café needs 3D graphics, which aren't available right now." The quest log and the dialogue still work, because they're DOM (5.10–5.11).
- **Rive or dotLottie: not now** (Q9, answered). Either would be another rig behind the same boundary, but both need WebAssembly, and WebAssembly is not allowed for now. The CSP stays without `'wasm-unsafe-eval'`, so there's no Rive and no dotLottie rig. Revisiting that is a new decision for the first user.

### 4.5 What a theme may not do, and why

**The line:** a theme is data. It holds JSON, GLB models, PNG textures, audio files and licence files, and no code at all, built-in or external. External themes are allowed later on exactly these terms (Q5, answered; 4.1). A theme folder from `~/.switchboard/themes/` or a plugin's `contributes.cafeThemes` gets the same file, GLB and credit checks at load, and is refused whole if any fails. The cast contract's one function, `patron(seed)`, is the app's, built from the theme's `patrons` lists (4.3).

- **Why no code.** The game runs in the main window, which holds `window.inbox`. That object can answer asks and send text to agents: the `asks.answer` and `agents.send` capabilities the plugin spec guards (§5.6–5.7). Any theme script in that window would get those powers. With no code in themes, a built-in theme and an external one are the same format, and neither needs a code review rule.
- **The file rule** (a unit test, and a check at load for external themes later). A theme folder holds only:
  - `theme.json`;
  - `.glb`, `.png` and `.ogg` files anywhere under `assets/` (the Mini Characters keep their palette in `assets/…/Textures/`);
  - licence text files.
- **GLB rules,** checked by reading each GLB's JSON chunk:
  - glTF 2.0 binary only;
  - a buffer or image `uri` is allowed only as a relative path to a file in the same `assets/` tree: no scheme, no leading `/`, no `..`. The file must exist and be credited. Kenney's Mini Characters reference their palette as `Textures/colormap.png` this way. Nothing can point outside the theme or at the network;
  - no `KHR_draco_mesh_compression` or `EXT_meshopt_compression`, because both need WebAssembly decoders, and WebAssembly is not allowed for now (Q9, answered). The CSP stays without `'wasm-unsafe-eval'`, so there's no Draco or meshopt for now;
  - no `KHR_materials_variants`, because variants are the theme's own `Variant`s;
  - no cameras or lights, because the theme's `camera` and `lighting` are the only ones.
- **No network.** The CSP already blocks it (`index.html:6`), and the relative-`uri` rule makes an attempt fail a test.
- **No movement outside the app.** A GLB's own animations play only when a rig chooses a clip, so pausing (5.12) and reduced motion (6.3) can't be bypassed.
- **No agent data in, so no agent data out.** A theme can't read or leak what an agent wrote, because it's never given any (4.3).

### 4.6 The new dependency: three.js

- **What:** `three`, pinned to an exact version (`0.187.0` as measured), MIT. Also `@types/three` (MIT), for TypeScript, unless the pinned `three` ships its own types.
- **Approved** (Q15, answered). The first user has pre-approved installs for Switchboard, which meets the plugin spec's rule (§3). Whoever installs `three`, `@types/three` if it's needed, and the CC0 Kenney packs names each one, with its version, when it's installed: in the commit message and to the first user.
- **How, as an npm devDependency rather than vendored.** It follows Monaco's precedent:
  - it's a `devDependency` that Vite bundles into the renderer;
  - `package-lock.json` records its integrity hash;
  - updates are one version bump, reviewed like any other;
  - vendoring would copy a few hundred files into the repo, with no lockfile check and harder updates.
  
  Only the modules the Café uses are imported: `WebGLRenderer`, the scene, camera, light and material classes, `GLTFLoader`, `AnimationMixer` and `SkeletonUtils`. Tree-shaking keeps the bundle near the measured 748 KB raw.
- **Lazy.** All Café code that touches three.js is one chunk, `import()`ed when the Café first opens (3.3). With the flag off, it's never loaded or parsed. A build test, like `build-monaco.test.ts`, checks that `three` is not in the entry chunk.
- **The CSP stays as it is,** with one check in phase 1: GLTFLoader turns embedded textures into images through `blob:` URLs (an `ImageBitmapLoader` fetch), and the CSP blocks `blob:`. Phase 1's spike loads a textured Kenney GLB under the real CSP, and then does one of these:
  - **(a)** if it works, nothing changes;
  - **(b)** if it doesn't, the Café decodes embedded images itself, with `createImageBitmap` on the buffer view's bytes and no URL at all, through GLTFLoader's `parser.loadImageSource` hook (a few lines);
  - **(c)** only if (b) fails, add `blob:` to `img-src` and `connect-src`, which is the first user's call.
  
  Kenney's kits use a single small palette texture, so this is one image per model family. The Mini Characters 2.0 GLBs chosen for the cast reference that texture as an external file, which loads as a plain same-origin image with no `blob:` URL (the characters deliverable). The risk is left only for embedded textures, such as the furniture's if they are embedded.
- **The notices file.** three.js's MIT licence asks for its copyright notice in copies, so the app gains `resources/THIRD-PARTY-NOTICES.md`, shipped with the bundle. It also covers Monaco (MIT), which needs the same and has none today.

### 4.7 The assets in the repo: size, credits and CC0

- **Which packs:**
  - **Props:** Kenney Furniture Kit (CC0).
  - **People:** Kenney Mini Characters 2.0 (CC0), as the characters deliverable uses them. They're the same studio and style as the furniture, and low-poly.
  - **The cast is approved** (2026-12-09, Q14). The first user approved Kenney Mini Characters 2.0, the 8 regulars as on the cast sheet (`docs/designs/cafe-characters.html`), the patron generator (4.3) and Your character (3.4). Changing any of them needs the first user's say.
  - **Clips.** The pack has idle, walk and sit, and `emote-yes` stands in for wave. Work is sit plus a laptop. A wheelchair user has their own clips. Phase 1's spike confirms them in the files.
  - **Accessories.** The pack's glasses, sunglasses, hearing aid and wheelchair models are used as is.
  - **Sounds:** a few short CC0 clips (Kenney's audio packs, such as Interface Sounds) for the door, the bell, thanks and the dialogue blip, each under 50 KB, credited like the models.
  - **If the pack ever falls short,** Quaternius Universal Base Characters is the alternative. They're about 13k triangles each, so 25 would break 6.1's budget unless decimated. Only part of the pack is free, and the style clashes with Kenney's. It isn't planned.
- **Only what's used.** Only the props and characters the theme places go into `assets/`, not the whole kits. No source files (`.blend`, `.fbx`) are committed; the credits say where they came from. Each file is the pack's own GLB, unedited where possible, so a later pack update can be compared. Any edit (a merged café GLB, a decimated model) is noted in its credit's `title`.
- **Size budget** (a unit test over `assets/`, raw bytes, because Electron ships files uncompressed):
  - **Corner Café's assets: at most 8 MB.** The rough estimate is 1–2 MB of props plus 2–4 MB of characters, to be measured in phase 1.
  - **three.js: at most 800 KB** in the built chunk.
  - Plain git, no LFS: the files are few and small.
- **Credits.** The theme's `credits` (4.2) is the one source.
  - The test fails on an asset no credit names, or a credit that names no file.
  - Settings → Beta's "About the art" lists the credits (title, author, source link, licence).
  - The packs' own licence files (`License.txt`) sit next to the assets, as shipped.
  - Credits are listed for honesty and so the art can be traced, not because CC0 needs them.
- **CC0's obligations are none.** No attribution is required, and commercial and closed use are allowed. Still:
  - **Built-in themes take CC0 assets only** (the `licence: 'CC0-1.0'` type). That keeps CC-BY and CC-BY-SA terms (credits screens, share-alike) and GPL layers out of the app.
  - CC0 waives copyright, not trademarks. The authors' names appear only in the credits, never as branding.
  - The packs are original CC0 art, and the Café copies no existing game's look, characters, UI or music (the brief).

## 5. The state mapping, the player and the game

The mapping is pure functions in `src/renderer/cafe/model.ts`, with no DOM, window, IPC or three.js, like `home/order.ts`. Path-finding and the nav grid are pure too (`cafe/path.ts`, `cafe/nav.ts`). The scene (`cafe/scene.ts`) owns the renderer, the rigs, the player and the loop. The DOM overlay, the dialogue and the quest log are `cafe/overlay.ts`, `cafe/dialogue.ts` and `cafe/quests.ts`.

### 5.1 Inputs

From the Snapshot: `sessions`, `asks`, `machines`, and `settings.home.sortOrder` (through `homePrefs`). Window state that isn't in the Snapshot:

- `seated`: the ask id at my table, or null. It's this visit's state and is never stored.
- `talkingTo`: the session whose dialogue is open, or null.
- `home.visit`: this visit's receipts, which `answer` and `handle` already fill.
- `shown`: the view is on screen and `document.visibilityState === 'visible'`.
- **The player's place,** remembered between visits (Q12, answered).
  - It's kept in `localStorage['cafe.player.<themeId>']` as `{ cell, face, whole }` (`whole`: the Whole café toggle, 5.15), written when a walk ends or the toggle flips, never per step.
  - On entering, a remembered cell that's no longer free or reachable (a theme change, a moved prop) is replaced by `myTable.player`. So is a cell with no entry.
- `dependencies`: who is really waiting on whom, as a map from session id to session id (5.14). It's always empty today, because Switchboard has no such data yet.

### 5.2 One state per session, first match wins

| # | Snapshot facts for session `s` | Character state | Where, and over its head |
|---|---|---|---|
| 1 | `s` is not in `sessions`, or `s.trashedAt != null` | `gone` | walks out the door, then is removed |
| 2 | `s` has an open ask (from `openNeeds`), and its first ask (5.3) is `seated` | `atTable` | `myTable.guest`, `sit`, facing me; dialogue open; `!` |
| 3 | `s` has an open ask | `queued` | `queue[i]`, i from 5.3, `idle` facing my table; `!` |
| 4 | `s.status === 'ended'` | `gone` | walks out the door (and walks back in if it resumes) |
| 5 | `s.archivedAt != null`, and it's among the `beta.cafeArchivedShown` most recently archived (by `archivedAt`), capped by the theme's `outside` cells | `outside` | an `outside` street cell, seen through the window; no mark |
| 5b | `s.archivedAt != null`, beyond that count (or the setting is 0) | `away` | no character; listed under "Outside" in the "+N more" chip's list |
| 6 | `s.status === 'busy'` | `working` | a `table` seat, `work` (sitting, laptop in front); `…` |
| 7 | `s.status === 'idle'` | `resting` | a `couch` or `counter` seat, `sit`; `z` |

**Modifiers,** drawn on top of any state but `gone`:

| Fact | Shows |
|---|---|
| `!online(s)` (its machine isn't connected) | `rig.faded(true)` where it was. Its name tag and accessible name say "devbox offline". In line, it keeps its `!`, and the dialogue's choices are disabled exactly as the card's are, with `cantReply(s)` as the reason. |
| `pendingAsk(s)` (Ask for status sent, no reply yet) | A small thought bubble over its head instead of `…` or `z`. |
| The ask is `blocked` | Its `!` is drawn bold with a burst outline, and "blocked on you" is in its accessible name, not only its colour. |
| `dependencies.get(s.id)` names another session on screen (5.14) | It waits one cell behind that character, `idle` and facing it, instead of at its seat. A link mark over its head, and its name tag and accessible name, say "waiting on ‹name›". |
| A queued character, on hover, focus, or when the player stands next to it | A small bubble with the first ask's `kindOf` icon and words ("Permission prompt"), plus "+1" when it has more. |

Head marks, name tags and bubbles are DOM in the overlay (6.3), placed at `rig.head`. They're crisp at every size, cost the GPU nothing, and move only when their character moves.

**Notes:**

- **Archived agents with an open ask queue (row 3 before row 5).** That matches Home, which shows their asks, and main, where "an ask is the other way back".
- **Ended agents with an open ask queue too,** for the same reason: Home still shows the ask.
- **Machine asks** (`sessionId === null`, kind `machine`) have no character. They pin a note to the `noticeboard`, "devbox is signed out". Talking to the noticeboard (5.10) opens that ask's dialogue, so Sign in to AWS and I've signed in work as they do in Home. The quest log and the text equivalent list them.
- **The table holds one guest.** `seated` names an ask, not a session, so a second ask from the same agent waits its turn.
- **Calling someone new sends the guest back.** If someone else is called to the table (5.10) while a guest sits there, the guest walks back to its place in the line, its order unchanged, and the new one sits. `seated` names only the new ask.
- **A guest stays until it's replaced or its ask closes.** Closing the dialogue (Bye or Escape) leaves it seated, so talking to it again from your seat reopens the dialogue.

### 5.3 The line's order follows Home's sort setting

Q1 is answered: the line uses Home's sort setting, not Focus's fixed order.

- **One character per session.** A session's first ask is the first of its open asks in `needsOrder(…, sortOrder)`.
- **The line is those first asks, sorted with `needsOrder(firstAsks, homePrefs(snap.settings).sortOrder)`** (`home/order.ts:35`, `home/state.ts:34`). That's Home's own sort (`byNeed`, `order.ts:31`, as `feedGroups` uses it at `cards.ts:93`):
  - blocked asks first, then the ones that went ahead;
  - within each, by Oldest (longest wait first) or by Newest, as the `home.sortOrder` setting says.
- **The quest log uses the same order** (5.11).
- **The seated ask** is taken out of the line while it's at the table.
- **Overflow.** Characters past `queue.length` aren't drawn in the line. A chip at the line's tail reads `copy.moreInLine`. Its list, like the quest log, starts a talk with each one (5.10).
- **When the setting changes,** from Home's toggle, the quest log's own copy of the toggle (5.11), `home.toggleSort` in the palette, or settings.json, the next Snapshot carries the new `sortOrder`:
  - the model gives the queued characters new places;
  - `moves()` gives each one whose place changed a `walk` to its new queue cell, all starting together. They pass each other, because characters don't block paths (5.9), and the cells are a short line, so this takes about a second;
  - under reduced motion, each fades out and back in at its new place (150 ms);
  - nobody already at the table or in a dialogue moves;
  - the burst guard (5.7, rule 5) doesn't apply, because these are walks within the line, not arrivals.

### 5.4 Who gets which character

- **The seed.** `seed = fnv1a32(session.id)`: FNV-1a over the id's UTF-16 code units, 32-bit unsigned, about 5 lines in `model.ts`.
- **Regulars are claimed, and the claim is remembered.**
  - `localStorage['cafe.cast.<themeId>']` maps session id → regular id.
  - That follows the existing precedent for window-only state: the palette's recent commands (`views/palette.ts:81`, `switchboard.recentCommands`) and the sidebar's collapsed sections (`views/sidebar.ts:84`).
  - Electron keeps the window's `localStorage` in the app's profile folder (`<userData>/Local Storage`), so **the map survives restarts and updates**. It's lost only if that folder is deleted, and then assignment starts again from the seeds.
  - It isn't a setting: it's app state, like the sidebar's, and doesn't belong in settings.json.
  - A new session, with no entry yet, tries regular `seed % n`, then the next ones in order, and takes the first that no session holds (who holds one is below).
  - With all regulars held, it's a patron.
- **Who holds a regular** (Q4, answered). A session holds its regular while it's in the Snapshot, not trashed, and its history is still on disk. An ended session keeps its regular, however long it has been idle, until its history is deleted from `~/.claude/`, that is, until its transcript is gone. The 24-hour rule is dropped.
- **How Switchboard learns a transcript is gone.** Today it doesn't. What the code does:
  - **Sessions are never deleted.** The repo has no `DELETE FROM sessions`. At launch, core loads every stored session (`repo.listSessions()`, `src/main/core.ts:579`) into the map the Snapshot lists (`core.ts:758`). So an ended session stays in the Snapshot for good, and "leaves the Snapshot" never happens in practice.
  - **Retention keeps the row.** It runs at launch and daily (`core.ts:570-574`, `:600`). `pruneRetention` (`src/main/store/retention.ts:6`) calls `repo.pruneInactive` (`src/main/store/repo.ts:422`), which deletes the old thread items and closed asks of inactive sessions, and never the session row. It never looks at the transcript file either.
  - **Followers only watch live sessions.** The session registry follows only sessions `claude agents --json` lists (`src/main/sessions/registry.ts:128-143`).
    - A local follower whose watch errors, as when the file is deleted while followed, stops and calls `onStopped` (`src/main/transcript/follow.ts:49-53`, `registry.ts:142`). That's treated as "stopped", not "deleted".
    - A remote follower runs `tail -F` (`follow.ts:103`), which outlives a deletion.
  - **Removing a session keeps its files.** `trashedAt`'s own comment says its `~/.claude` files stay (`src/shared/types.ts:55`).
- **The smallest signal to add, in main and never in the window or a theme:** `Session.historyGone?: number`, the time main found the transcript missing.
  - It's Snapshot-only, like `waitingFor` and `activity`, and never stored: launch checks again.
  - **Where it's set.** In the retention pass, at launch and daily (`core.ts:570-600`), for each session that isn't live, `fs.stat(transcriptPath)` sets it on `ENOENT` only. Any other error, or an empty `transcriptPath`, means "unknown", and the session keeps its regular.
  - **Remote machines.** One batched `test -e` over the machine's runner, only while it's connected. A machine that's offline leaves it unknown.
  - **A fast path:** when a local follower's watch errors and `stat` then says `ENOENT`, it's set at once.
  - **It can be cleared.** A transcript that reappears (restored from a backup) clears it on the next pass.
  - That's about 30 lines in core, plus a unit test with a temporary folder.
- **Release.** When `historyGone` is set, the session's entry is deleted from the map, and the regular is free for the next new session. An ended session isn't drawn anyway (5.2, row 4), so nothing on screen changes.
- **Remove (trash) still releases, and that's consistent.**
  - A trashed session isn't drawn (5.2, row 1), so it can't hold a place in the café. Its regular is free for live agents.
  - Its map entry is kept, though, so **Restore** (or ⌘Z) reclaims the same regular if it's still free. If it's been taken meanwhile, it gets a patron.
  - The user's rule is about ended sessions, which stay visible. Remove is the user hiding one, so the two don't conflict.
- **A session that comes back** (an ended one resuming) still holds its regular, because it never let go.
- **The cost:** ended sessions can hold all 8 regulars for as long as their transcripts exist, so new agents become patrons. That's the user's choice, and it keeps who's who stable.
- **Pruning.** A map entry is also deleted if its session is ever absent from the Snapshot, which is a safety net. Today it never happens.
- **Patrons** are `patronOf(pool, seed)` (4.3). They're pure, so they need no storage.
- **The player** is always `cast.player`, never assigned to an agent.
- **The result:** the same session gets the same character across redraws, Snapshot order, reconnects and restarts, for as long as its history exists. The only exception is a trashed session whose regular was taken before it was restored.

### 5.5 The 25 on screen

- **The cap.** At most 25 agent characters are drawn, plus the player. The order is:
  1. `atTable`;
  2. `queued`, in line order, up to the line's capacity;
  3. `working`, then `resting`, each by `lastActivity`, newest first, then `outside`, by `archivedAt`, newest first. This runs until 25, or until the spots run out.
- **The chip.** The rest go to one chip, `copy.moreInside` (e.g. "+6 more inside"), on the noticeboard. It opens a list of buttons: agent name, state word, machine chip. Each one opens that agent's thread. `away` agents (5b) are listed there too, under "Outside", and aren't counted in the chip's number.
- **Joining and leaving the 25.** A character that moves into or out of the 25 fades in or out where it stands. It doesn't walk, so a busy morning isn't a parade.

### 5.6 Seats

- **Which seat.** A character keeps its seat while its state's area doesn't change. When it needs a new seat, it takes the free seats of the right area in order, starting at `seed % count`. When there's no free seat, it uses a standing cell.
- **Why.** The same agent tends to sit in the same place, so you learn where to look.
- **Seated characters face their seat's `face`, at its `y`.**

### 5.7 Transitions

`moves(prev, next, ctx)` compares the model's last output with the new one and returns one move per character: `place`, `walk`, `enter`, `exit`, `thank` or `fade`. Every walk follows a path from `path.ts` (5.9). The scene plays moves only while `shown`.

| From → to | Move |
|---|---|
| (none) → any | `enter`: appear at `door.outside`, walk in through `door.inside` to its spot. Only if every *walk-in condition* below holds; otherwise `place`. |
| `working` ↔ `resting`, or a seat change | `walk` |
| any → `queued`; the line moving up; the line reordering after a sort change (5.3) | `walk` to its queue cell |
| `queued` → `atTable` | `walk` (when called to the table, 5.10) |
| `atTable` → `queued`, because someone new was called | `walk` back to its queue cell, at the same time as the new guest walks in |
| `outside` → `away`, or `away` → `outside` (a newer archive pushes it past `beta.cafeArchivedShown`, or the setting changes) | `fade` where it stands |
| a `dependencies` entry appears or goes (5.14) | `walk` to the cell behind the blocker, or back to its seat |
| `queued` or `atTable` → `working`, `resting` or `outside`, because its ask closed (answered, handled or answered in the terminal) | `thank`, then `walk` to its seat |
| any → `outside` | `walk` to `door.inside`, out to `door.outside`, then along the street to its `outside` cell |
| `outside` → anything | `walk` back along the street to `door.outside`, then `enter` |
| any → `gone` | `walk` to `door.inside`, out to `door.outside`, then fade and remove. If the agent is gone and its ask closed in the same diff, `exit` wins and there's no thank-you. |
| `gone` → back (restored with ⌘Z, or an ended session resuming) | `enter` |

**Walk-in conditions,** all of which must hold for `enter`:

1. There was a previous model output in this visit. The first Snapshot of a visit places everyone.
2. The view was `shown` for both Snapshots.
3. The session's machine was connected in the previous Snapshot too, so a reconnect isn't an arrival.
4. `snap.importing` is absent. The first-launch import places everyone.
5. At most 5 `enter` moves are in this diff. Past that, they all become `place` (a fade), as a guard against any big reload.

**No re-entry parade.** Each rule above covers a case:

- An app restart is a new visit (rule 1).
- Switching to the Café from another view is a new visit (rule 1). The pane is emptied, as `resetVisit` handles today.
- Coming back from a hidden or minimized window places everyone at their targets and doesn't replay what happened (rule 2).
- A machine reconnecting places its agents (rule 3).
- A Snapshot equal to the last one makes no moves, renders no frame and writes no DOM (6.1).
- **The 30 s clock redraw** (`setInterval(refresh, CLOCK_TICK_MS)`, `src/renderer/main.ts:51`) makes no moves and renders no frame. It writes only the text of the clocks that are shown, as Home's do (Option B, `docs/designs/cafe-clocks.html`). A shown clock is:
  - a queued character's `!` bubble, while it's open on hover, on focus, or with the player next to it;
  - a row of the quest log, while the log is open.
  
  Each is a `<span data-since>` whose text is `clock(since)` (`src/renderer/format.ts:42`), written only when the text differs. Clocks that aren't shown aren't updated, and they're computed fresh when shown.

### 5.8 Input: keys, focus and the clash check

**The game's focus target** is `.cafe-map`, a `tabindex="0"` element over the canvas with `role="application"`. Its `aria-label` is "Corner Café. Arrow keys or WASD walk; Space or Enter talks; Q opens your quests." The Café handles movement keys only while focus is on that element itself. Once focus moves to a character's button, the dialogue, the quest log or any field, the map's keys stop.

| Key (no ⌘, ⌃ or ⌥) | While `.cafe-map` has focus |
|---|---|
| ↑ ↓ ← →, W A S D | Walk one cell in the grid direction that points most nearly that way on screen, turning first. With the 45° camera, ties go clockwise, so the mapping is fixed per camera and computed once. Holding a key keeps walking. Walking into a blocked cell just turns. |
| Space, Enter | Talk to the character or noticeboard the player faces, if it's next to the player; else the nearest one next to it; else nothing. |
| Q | Open or close the quest log (5.11). |
| Y | Open or close the You panel (5.16), while `beta.cafePoints` is on. |
| Escape | Not handled: it goes on to the window's own Escape handlers. |

**How the keys are captured without clashing:**

- **The listener is on `.cafe-map`, not on `document`.** It acts only when `e.target === map`, with no `metaKey`, `ctrlKey` or `altKey`, and not while `e.isComposing`. It also skips when `typing(document.activeElement)` is true, as a belt and braces: a Reply field is never inside the map.
- **When it acts, it calls `preventDefault()`.** The one global key listener (`palette.ts:51`) skips `defaultPrevented` events, so a bare key the game used never also runs a binding. Arrow keys don't scroll the pane either.
- **Every ⌘ binding passes through untouched,** because the game never handles a key with ⌘, ⌃ or ⌥: ⌘1–⌘4, ⌘B, ⌘↑ and ⌘↓, ⌘Z, ⌘P, ⌘⇧P, ⌘, and ⌘⇧F. No default binding uses the bare keys the game takes (2).
- **A user's own bare-key binding** to one of those keys doesn't fire while the map has focus. The Keyboard shortcuts screen's note says so.
- **Held keys** are tracked from `keydown` to `keyup` (repeats are ignored). They're cleared on `blur` of the map and on `visibilitychange`, so the player never keeps walking after focus leaves.

**The pointer:**

- **Click-to-walk.** A click on the floor is raycast against the floor plane only, never the skinned meshes, so it's one cheap intersection. That gives a cell, and the player walks there by the path-finder. A click on a blocked cell walks to the nearest reachable cell next to it.
- **A click on a character or the noticeboard** walks to the nearest free cell next to it, turns to face it, and talks. That's its overlay button's click (6.3), so the keyboard and screen readers get the same action, and no 3D picking is needed.
- **The player can't stop on another character's cell.** It stops one cell short.

**Typing in the dialogue never moves the player.** The dialogue and its Reply field sit outside `.cafe-map`, and the map's listener only handles events whose target is the map itself. Enter in the Reply field sends, through `cards.ts:341` as in Home. Arrow keys in it move the caret. While the dialogue is open, the player doesn't move.

### 5.9 Path-finding

- **Breadth-first search on the 4-connected nav grid** (`path.ts`, about 25 lines). Every step costs the same, so BFS finds a shortest path, and a 24 × 16 grid is 384 cells: well under a millisecond.
- **The rig smooths the turns,** so walks don't look like a grid.
- **Blocked cells** come from `nav.ts` (4.3). Characters don't block each other's paths (Q13, answered): depth sorting in 3D lets one pass another. A destination already taken (a seat, a queue cell) is decided by the model, not the path-finder.
- **The one exception is a real dependency** (5.14). An agent that is truly waiting on another stands behind it. That's a place the model chooses, not a collision the path-finder knows about.
- **No path.** An unreachable target, which 4.2's checks rule out for spots, gives the nearest reachable cell by Manhattan distance, ties broken by row then column, so the result is stable.

### 5.10 Talking, and the dialogue box

**Starting a talk:**

- **From your seat, Space or Enter on the first in line calls it to your table.** `seated` is set to its ask. The character walks to `myTable.guest` and sits, and the dialogue opens.
  - If a guest is already sitting there, it walks back to its place in the line, and the new one takes the seat (5.2).
  - Space or Enter facing the guest reopens its dialogue.
- **Talking to anyone else, you walk to them; they don't come to you** (Q2, answered). You start the talk by:
  - clicking them;
  - choosing them in the quest log;
  - Enter on their overlay button;
  - walking up with the keys and pressing Space or Enter.
  
  In each case the player walks to the nearest free cell next to them, faces them, and the dialogue opens where they stand. A queued agent stays in line; the table's guest stays seated.
- **When a talk away from the table ends** (Bye, Escape, or its ask closing), the player walks back to `myTable.player` and sits. Under reduced motion, it jumps there. A walk you start yourself during the talk's closing beat cancels the walk back.
- **The noticeboard** works the same way: you walk to it, and it opens a machine ask's dialogue or the "+N more inside" list.

**The box.** The dialogue is real DOM (`<section class="cafe-dlg" role="region">`, labelled "Talking with ‹agent name›"), docked at the bottom of the game, over the scene:

- **The name plate:**
  - the character's portrait, a 128 × 128 head-and-shoulders view. It's rendered once per character per visit by the same renderer into a render target, copied to a 2D `<canvas>` (`aria-hidden`), and cached.
  - the character's name, then the agent's name as `nameBtn` (it opens the thread), and its machine chip;
  - an empty `<span class="cafe-voice" hidden>` slot kept for a mic button.
- **One decorative line** with the character's `voice` (`aria-hidden`, styled apart), so the joke never reads as the agent's words.
- **The body** is `needCard(ask)` (`cards.ts:161`), drawn inside the Café's `.hpane` root and reskinned by CSS (`.cafe-dlg .fc`): its `.who` row is hidden behind the name plate, and its `.acts` row becomes a vertical list of choices.
- **Because it's the real card inside `.hpane`,** the card listener (`cards.ts:305`) and Enter-to-send (`cards.ts:341`) work unchanged. Every choice goes through `answer` and `handle` (`state.ts:54`, `:86`). Receipts land in `home.visit`, and held sends show "Not sent: …". There's no new answer path.

**The text types out.**

- The agent's message, rendered as Markdown, reveals its text nodes 40 characters a second, and the rig's `talking(true)` plays meanwhile.
- Any key or click on the box shows the rest at once, and that key does nothing else.
- Under reduced motion, or after 4 s, the whole text shows at once.
- Screen readers get the full text from the start: the typing copy is `aria-hidden`, and a visually hidden full copy is the choices' `aria-describedby`.

**Choices, mapped from `quick()` (`cards.ts:131`) and the card's actions:**

| The ask | Its choices, in order |
|---|---|
| `text` | each of its options; Reply… (opens the card's own reply field in the box) |
| `question-prompt` | its numbered options, and the digits 1–9 pick them |
| `permission`, `trust` | Yes, No |
| `review` | Open review |
| `failure` | Tell it to continue, Show in terminal, Reply… |
| `machine` (the noticeboard) | Sign in to AWS, I've signed in |
| every ask, after those | Open thread, Mark handled, then `copy.bye` (closes the box; nothing is sent) |
| an agent with no open ask | Ask for status (`askStatus(id)`, `status.ts:116`), Open thread, `copy.bye`. Its line is its latest activity (`s.activity`), stripped of Markdown. |

**Keys in the box:**

- ↑ and ↓ move between choices (a roving `tabindex`), and Enter or Space picks.
- Escape closes the box and returns focus to `.cafe-map`. A seated guest stays seated (5.2). Away from the table, you walk back to your seat.
- Focus goes to the first choice when the box opens.

**When the ask closes anywhere** (here, Home, a panel or the terminal):

- the character plays `thank`;
- the box closes;
- focus returns to `.cafe-map`;
- a seated guest walks to its seat, and the next in line steps up. It isn't seated until you call it;
- away from the table, you walk back to your seat.

**Drafts.** The game's DOM is built once per visit and updated in place, so it can't use `paint()`, which rewrites the whole root. The box's subtree is written with the same draft-keeping logic: factor `paint`'s body into `paintInto(el, html)` (`views/home.ts:23`), used by both, so a reply draft survives a Snapshot.

**The voice mode hook** (not designed or built):

- the name plate's empty mic slot;
- `rig.talking(on)`, already used by the typing text;
- answering through `answer(ask, { text })` and `handle(askId)`, the same functions the choices call.

A voice mode adds input and output, not a new way to answer.

### 5.11 The quest log

- **What it is.** A toggleable DOM panel (`<aside class="cafe-quests" aria-label="Quests">`). It opens with the "Quests (N)" button in the Café's header, or Q on the map, and closes with Escape. N is the count of open asks.
- **Its order is the line's, and Home's.** It's `needsOrder(openNeeds(asks, sessions), homePrefs(settings).sortOrder)`, the same list and order as Home's "Needs you", minus this visit's answers (5.3).
- **The toggle.** The panel's header carries Home's own by Oldest / by Newest toggle, `sortToggle()` (`cards.ts:120`). Its `data-h="sort"` button already works inside `.hpane` (`cards.ts:336`). Flipping it reorders the log in place and the line by walking (5.3).
- **Each quest** is a button: the `kindOf` icon and words, the agent's name and character, the question's first line, and its waiting clock (`clock(a.since)`). A blocked quest says "Blocked". While the log is open, the 30 s tick rewrites each row's clock text, and nothing else (5.7). Closed, it isn't touched, and opening it computes every clock fresh.
- **Choosing a quest** closes the log, walks the player to that agent (or the noticeboard), and opens its dialogue on arrival. When the talk ends, you walk back to your seat (5.10). Under reduced motion, the player jumps there and back. An agent past the 25 has no character, so its quest opens its thread instead.
- **It's also the screen reader's list** of everything waiting, in the same words Home uses.

### 5.12 The rendering loop: on demand

- **One canvas,** one `WebGLRenderer` with `antialias: true`. Its pixel ratio is `min(devicePixelRatio, 2)`, and it's sized to the pane by a `ResizeObserver`.
  - The camera fits its current frame (follow or whole, 5.15) to the pane, and a resize renders one frame.
  - There are no shadow maps; characters and props get blob shadows (`lighting.blobShadows`).
  - Light and dark switch the lights and the background, then render one frame.
- **Render only when asked.** The scene keeps a `needsRender` flag and a set of awake rigs:
  - `scene.wake()` requests one `requestAnimationFrame` if none is pending. Nothing uses `setAnimationLoop` with a callback, and there's no free-running loop.
  - Each frame calls `update(dt)` on the awake rigs, the walking player and a moving camera only. Asleep rigs' mixers aren't touched, so their bones stay as they were. Then it renders once, and updates the overlay positions of rigs that moved.
  - While the camera moves, every on-screen overlay button is repositioned in that frame. It's still one transform each, and only until the camera settles.
  - When no rig is awake, the camera is settled, and nothing else asked, no next frame is requested. **A still scene renders nothing and runs nothing.**
  - Other causes of a single render: a Snapshot whose moves change anything, a resize, a mode change, a portrait render, and a fade's last step.
- **Working agents don't animate** (Q11, answered). A busy agent sits still with its laptop, and the `…` over its head is the whole signal. There's no ambient loop and no timer for it, so a café full of working agents costs the same as an empty one (P2).
- **An ambient loop is documented as off and not built.** If it's ever wanted, it would be a setting, off by default. It would keep working rigs awake at a capped 10 frames a second, only while the window is focused and visible and motion is allowed, with P2's old budget (renderer ≤ 2 points and GPU ≤ 3 points above Home). Nothing in v1 depends on it.
- **Paused when hidden.**
  - On `visibilitychange` to hidden, the scene cancels the pending frame, finishes the typing text, stops any sound, and drops held keys.
  - On `blur`, walks finish.
  - On becoming visible, every rig is placed at its target, with no catch-up, and one frame is rendered.
- **Leaving the view** disposes everything: every rig, the asset cache's geometries, materials and textures, and `renderer.dispose()`. The canvas is removed. The next visit loads the assets again, from disk, which is fast (6.2).
- **Context loss** (`webglcontextlost`): the scene stops, shows "The café is taking a break…" over the canvas, and rebuilds on `webglcontextrestored`. After 2 s without one, it shows the 4.4 notice. The overlay, the quest log and the dialogue keep working throughout.
- **A test hook** that costs nothing per frame: the canvas element carries plain JS properties, `cafeFrames` (frames rendered) and `cafeInfo` (the last `renderer.info.render` calls and triangles), read with `page.evaluate`. They never write to the DOM. `window.cafeRenderers` counts live renderers made and not yet disposed.

### 5.13 Sounds

Sounds are off by default (Q6, answered 2026-12-14: user's later choice), with a Sounds pill in the Café's own controls to turn them on and off.

- **Which sounds,** from the theme's `sounds`, all short CC0 clips (4.7):
  - `door`: someone comes in or goes out;
  - `bell`: someone joins the line;
  - `thanks`: the thank-you beat;
  - `blip`: the dialogue's text starting to type, once per message, not per letter.
- **When they play.** Only while `beta.cafeSounds` is on and the Café is shown, focused and visible. At most one sound every 2 s; one that comes sooner is dropped, not queued. Never for a `place` move, so a visit's first draw, a reconnect or a return from hidden makes no noise.
- **The mute button** sits in the Café's header, next to Quests: a `<button aria-pressed>` with a speaker icon, labelled "Sounds" and titled "Sounds on (click to mute)" or "Sounds off". It writes `beta.cafeSounds` with `updateSettings`, the same setting as Settings → Beta's Sounds switch (3.2), so both always agree.
- **How they play.** Each file is decoded once per visit into an `AudioBuffer` and played through one `AudioContext` at a modest gain. The context is created on the first sound after a user gesture in the Café, and closed when the view is left. The files are same-origin, so the CSP's `default-src 'self'` covers them.
- **Reduced motion doesn't mute sounds**; `beta.cafeSounds` does. Sounds never carry information on their own: everything they mark is also on screen and in the text equivalent.

### 5.14 Real dependencies between agents

Characters pass each other freely (5.9), unless one agent really is blocking another (Q13, answered). Switchboard has no such data today, so this is designed as **shown only when a real dependency is known**: `dependencies(snap)` returns an empty map until a source exists.

- **The source: Claude Code agent teams** (Q16, answered: option (a), parent and child sessions). Two other sources were considered and are **not planned**: an ask that names another session, and a link you set yourself.
- **What Claude Code exposes.** Field names were observed in Claude Code's own files on this Mac on 2026-12-09. Claude Code doesn't document them, so they may change, and they're parsed as untrusted, like `parseAgentsJson` (`src/main/sessions/discover.ts:33-39`): an unexpected shape gives no links, never an error.
  - **Hooks carry no parent.** Switchboard's own hook message has no parent field (`HookMessage`, `src/shared/types.ts:517-532`), and Claude Code's Stop and Notification hook input carries the session's own id, transcript path and cwd, but no parent session. So hooks aren't the source.
  - **Subagents aren't sessions.** A Task-tool subagent writes `~/.claude/projects/<project>/<sessionId>/subagents/agent-*.jsonl`. Its lines carry `agentId`, `isSidechain` and a `sessionId` equal to the parent's (50 of 50 files checked). Switchboard already folds them into their session: the import skips subagent folders (`src/main/transcript/import.ts:42`), and the parser skips sidechain lines (`src/main/transcript/parse.ts:227`). So a subagent is part of its session's character and needs no link.
  - **Agent teams are separate sessions, and they're the real parent-and-child case.** `~/.claude/teams/<team>/config.json` holds `leadSessionId` and `leadAgentId`, and `members[]` with `agentId`, `name`, `agentType`, `tmuxPaneId`, `cwd` and `backendType`. Each teammate is its own top-level session, and its transcript lines carry `agentName`.
- **Recording it.** `Session.parentId?: string`, Snapshot-only like `waitingFor`, and never stored, because the team files are the source of truth.
  - **Where.** A small `teams.ts` in main reads the team configs on each poll (`every('poll')`, `core.ts:596`). It stats first, and reads a config only when its mtime changes, so a quiet poll is a few `stat`s. It's local only in v1; remote machines would use the same files over the machine's runner later.
  - **Matching a member to a session:**
    - first by pane: a local session whose `target` is tmux with `pane === member.tmuxPaneId`;
    - otherwise by name: a session whose transcript's `agentName` equals `member.name` and whose `cwd` equals `member.cwd`. The transcript parser records the first `agentName` it sees on the session, in memory.
    
    A member that matches nothing, or matches more than one session, gets no link.
  - **The parent.** A matched member's session gets `parentId = leadSessionId`, if that's a known session. The lead never gets a parent from its own team.
- **Deriving "waits on its open children."** `dependencies(snap)` maps parent P to child C when all of these hold:
  - P isn't trashed or ended, its status is `idle` (not `busy`), and it has no open ask. An ask puts it in the line instead.
  - C has `parentId === P.id`, isn't trashed or ended, and is `busy` or has an open ask.
  - With several open children, P waits behind the one with the newest `lastActivity`, and its name says "waiting on ‹name› and 2 more".
  - P being busy, or every child being idle or ended, means no link.
  
  The function is pure (`model.ts`), so it's unit-tested without files.
- **How it looks:**
  - the waiting character stands one cell behind the blocker (the free cell nearest the blocker's back), `idle` and facing it, instead of at its seat;
  - a small chain-link mark over its head, and a thin dashed line on the floor between the two;
  - its name tag and accessible name say "waiting on ‹blocker's name›".
  
  When the dependency ends, it walks back to its seat. If the blocker isn't on screen (gone, `away`, past the 25), the waiter stays at its seat, and its name says "waiting on ‹name› (not in the café)".
- **Precedence.** An open ask beats a dependency: an agent waiting on you is in the line, not behind someone. It also doesn't apply to `outside`, `gone` or `atTable`.
- **Cycles** (A waits on B, B waits on A) are shown at their seats, with both names saying "waiting on each other". Nobody walks.

### 5.15 The camera: following you, or the whole café

The view is a "true 3D RPG" (Q12, answered): by default, the camera follows the player. A **Whole café** toggle zooms out to the fixed view of the whole room.

- **Following.**
  - The camera keeps `camera.follow.frame` in view, centred on the player.
  - While the player stays inside the dead zone (the middle `deadZone` of the view, such as 0.5), the camera doesn't move.
  - When the player leaves the dead zone, the camera eases after it, critically damped, settling in about 0.3 s. It's clamped so it never shows past the room's walls or the street.
  - The angle (yaw and pitch) never changes, only the position, so ↑ always walks the same way on screen.
- **Whole café** is a toggle button in the Café's header, next to Quests and Sounds: `aria-pressed`, labelled "Whole café", titled "Off: the camera follows you. On: it shows the whole café."
  - On, the camera eases (0.4 s) to `camera.target` and `camera.frame` and stays fixed there, as the earlier design was.
  - Off, it eases back to the player.
  - The choice is remembered with the player's place, as `whole` in `localStorage['cafe.player.<themeId>']` (5.1).
- **Keeping everything reachable** (A4). Characters out of the follow view keep their overlay buttons and stay in the Tab order. Focusing one, or choosing its quest, pans the camera to show it, and the quest walk follows. The text equivalent and the quest log never depend on what's in view.
- **The loop.** A moving camera is awake (5.12), and it sleeps once it settles. A still player with a settled camera renders nothing, so P1 holds in both modes.
- **Reduced motion:** the camera jumps instead of easing, and following moves it only when the player leaves the dead zone, in one step.
- **The pure part** is `cameraGoal(player, room, follow, whole)` → target and frame, with the dead zone and clamping, in `cafe/camera.ts`, unit-tested (7.1).

### 5.16 Points and levels

On by default (`beta.cafePoints`, Q10, answered). It has three parts, a daily tally, badges and levels, and **only actual responses count**.

**What counts as a response:**

| Counts | Doesn't count |
|---|---|
| An answer typed into the agent: an option of a `text` ask, or a reply (Reply…, the dialogue's or Home's) to an ask | Mark handled |
| An option or permission choice pressed in its prompt, once the prompt closed | A choice whose prompt is still on screen (`outcome === 'open'`, `core.ts:1804-1806`) |
| "Tell it to continue" on a failure | Asks answered in the terminal (`answered-in-terminal`) |
| An Ask for status that was typed in (`asked: true`, `core.ts:1738`) | Held sends that never went out, and resends given up on |
| | Dismissing a panel, Bye, closing a dialogue |
| | Free text from the composer with no ask (it isn't a response to anything) |

**Where it's counted.** In main, at the one place every typed response is confirmed: `receipt()` (`src/main/core.ts:1810`).
- Its callers are `typeIn` (`core.ts:1666`), for every typed send including resends once they're typed, and `answerOption` (`core.ts:1792`), for key prompts, with `close` false while the prompt is still up.
- `receipt` gains a `status` flag from `typeIn`, and records a response when `close` is true and (`askId` is set or `status`).
- A response is **quick** when the ask's `since` was under 60 s before.
- So answers from Home, Focus, a panel, the terminal command or the Café all count the same: the Café is only where it's shown.

**What's stored, and why it needs its own store.** Closed asks are pruned by retention (`repo.pruneInactive`, `src/main/store/repo.ts:422`), so the tally and experience can't be derived from asks later. Migration 9 (`src/main/store/db.ts`, after `user_version = 8`) adds:

```sql
CREATE TABLE points_days (     -- one row per local day
  day TEXT PRIMARY KEY,        -- 'YYYY-MM-DD'
  responses INTEGER NOT NULL,  -- responses that day
  quick INTEGER NOT NULL,      -- of which within a minute of the ask
  raised INTEGER NOT NULL,     -- asks raised that day
  longest_wait_ms INTEGER NOT NULL  -- the longest any ask waited open that day
);
CREATE TABLE points_sessions ( -- all-time, per session, for regulars' badges and agent levels
  session_id TEXT PRIMARY KEY,
  responses INTEGER NOT NULL,
  quick INTEGER NOT NULL,
  turns INTEGER NOT NULL       -- finished turns, counted at each turn-end (setTurnEnd, core.ts:1366)
);
CREATE TABLE badges (
  id TEXT NOT NULL,            -- a badge id from the fixed set below
  scope TEXT NOT NULL,         -- 'you', or 'regular:<themeId>:<regularId>'
  earned_at INTEGER NOT NULL,
  PRIMARY KEY (id, scope)
);
```

- **Never any message text,** question or answer: only dates, counts, session ids, badge ids and times.
- **Retention never prunes these tables.** Reset progress (3.2) empties them.
- **Your experience** is derived from `points_days`: 10 points per response, the same for slow and quick ones. So it's persisted through the daily counts and needs no extra row.
- `raised` is counted where asks open. `longest_wait_ms` is updated when an ask closes (`closedAt − since`), and at local midnight for asks still open, so a long wait is charged to the days it spanned.
- **The Snapshot carries `points?`** while `beta.cafePoints` is on:
  - `today` (responses, quick);
  - `xp`, `level` and the points to the next level;
  - `last7` (each day's responses and quick count);
  - `badges` (id, scope, earnedAt);
  - `bySession` (each session's responses, quick and turns).
  
  It's built from the three tables, and pushed only when they change, like the rest of the Snapshot (`1d2cc04`).
- With `beta.cafePoints` off, nothing new is recorded, and the existing rows stay.

**The daily tally** reads from today's row: "Today: 14 answered, 3 in under a minute". With none yet, it's "Today: nothing answered yet", with no nudge.

**Badges: a small, named set.** Each has a name, an icon and the sentence that says how it's earned. They're earned once, and never lost.

| Badge | For | Earned by |
|---|---|---|
| First cup | you | your first response |
| Steady hands | you | 5 days in a row, each with at least one response and nothing waiting over an hour (`longest_wait_ms < 3,600,000`) |
| Open all week | you | 7 such days in a row |
| Clean slate | you | a day when every ask raised got a response (`responses ≥ raised > 0`) |
| Century | you | 100 responses in all |
| Regular's favourite | a regular | 10 quick responses to that regular's agents |
| Old friends | a regular | 50 responses to that regular's agents |

- **Your badges** are checked in main as each response is recorded, and at midnight for the streaks.
- **A regular's badges** need the session → regular map, which lives in the window (5.4). The window sums `points_sessions` over the sessions that hold, or held, that regular in its map. When a threshold is passed, it calls `points.recordBadge` (main checks the id and the scope's form). So a regular's badge survives its session going.

**Levels:**
- **Yours.** Experience is 10 per response. Level L starts at 25 · L · (L − 1) points, so level 2 is 5 responses, level 3 is 15, level 5 is 50, and level 10 is 225. That's `level = ⌊(1 + √(1 + 0.16 · xp)) / 2⌋`, shown as "Level 4 · 320 of 500 to level 5".
- **An agent's**, from its session's activity, not its age (age would reward sessions left idle): `level = min(9, 1 + ⌊log₂(1 + turns / 5)⌋)` on its finished turns. So 0–4 turns is level 1, 5–14 is level 2, and 15–34 is level 3. It's shown as a small "Lv 3" by its name. Sessions that existed before migration 9 start counting at 0.

**Where it shows** (all while `beta.cafePoints` is on):
- **The Café's header:** the tally line and "Level 4", next to Quests, Whole café and Sounds.
- **A "You" panel:** a header button, also opened with Y on the map. It's a DOM `<aside aria-label="You">` holding:
  - your level and experience, as text and a bar with its numbers;
  - today's tally;
  - the last 7 days as a list ("Tue: 9 answered, 2 quick");
  - your badges earned, each with its date and how it was earned;
  - the ones not yet earned, each with how to earn it.
  
  Escape closes it.
- **Name tags:** an agent's "Lv N", and its regular's badges as small icons, each with its name in the tag's text.
- **The dialogue's name plate:** the same level and badges, with each badge's name.

**Accessibility.** Every number and badge is text: "Level 4", "Regular's favourite", not a colour or an icon alone. Each badge icon has its name next to it or as its accessible name. Earning a badge updates the text equivalent once ("You earned Steady hands."). No badge, tally or level is ever only on the canvas.

**Speed over care, and no nagging:**
- Speed affects only the quick count and the badges built on it, and those count only real responses. Mark handled, a still-open prompt or a held send can never be quick.
- Experience is the same for a slow, careful answer as for a quick one, and nothing is ever taken away.
- Nothing nags: no notifications, no sounds, no "you'll lose your streak", nothing in Home or the panels. It's only in the Café and the You panel.
- A broken streak just starts again, unmentioned.

## 6. Requirements (each one testable)

### 6.1 CPU and GPU

Every CPU figure is measured against Home on the same fixture, in the same run, with `app.getAppMetrics()`, for both the renderer process and the GPU process. A relative measure survives a loaded Mac.

- **P1. A still scene costs nothing.** With the Café shown, nobody walking, no typing text, and no Snapshot changes:
  - 0 frames are rendered over 5 s, including across a 30 s clock redraw, which changes DOM text only (5.7);
  - no Café timer is pending;
  - the renderer's average `percentCPUUsage` is within **0.5 points of Home's**, and the GPU process's within **0.5 points**.
- **P2. Working agents are free.** With 25 characters, 12 of them working, and no Snapshot changes, P1 holds exactly: 0 frames over 5 s, and within 0.5 points of Home for both processes. Busy agents don't animate (5.12). The documented-but-off ambient loop would have its own budget, if it's ever built.
- **P3. Moving is bounded.** With 25 characters walking at once:
  - the 95th percentile of a frame's CPU time (rig updates, overlay, and render submission, `performance.measure`) is at most **6 ms** on the development Mac;
  - a frame is at most **150 draw calls** and **250,000 triangles** (`renderer.info`);
  - the loop stops within one frame of the last arrival.
- **P4. Paused when not seen.** While `document.visibilityState === 'hidden'`, no frame is rendered and no Café timer is pending (`cafeFrames` is unchanged over 5 s). Showing the window again renders exactly one frame and plays no move.
- **P5. Unchanged Snapshots are free.**
  - A Snapshot that changes nothing the model reads causes 0 frames and 0 DOM mutations under the game's root (a `MutationObserver` count).
  - One that moves one character mutates only that character's overlay elements.
  - The 30 s clock tick is the one other writer. It may change only the text nodes of shown clocks (`[data-since]`), and with no clock shown it changes nothing. It never renders a frame.
- **P6. Opening is quick and only when asked.**
  - From ⌘4 to the first frame is at most **1.5 s** on the development Mac, including the lazy three.js chunk and every GLB.
  - With `beta.cafe` off, no Café chunk or asset is ever requested (a build test, and an e2e check of loaded URLs).

### 6.2 Memory and size

- **M1. While shown,** with 25 characters, the Café adds at most **150 MB** to the renderer's working set and at most **200 MB** to the GPU process's (`app.getAppMetrics()` memory), compared with Home before entering.
  - Characters share geometry through the asset cache. Only materials, skeletons and recoloured palette textures (one per distinct swap set, 512 × 512) are per character. Patrons draw from a small swatch pool, so 25 characters stay under 25 textures.
  - Textures are at most 1024 px a side.
- **M2. After leaving,** within 30 s, both processes are back within **30 MB** of their working set before entering. That's checked after three enter-and-leave cycles, so a leak shows as growth.
- **M3. Size.**
  - The three.js chunk is at most **800 KB** raw, and it's not in the entry chunk.
  - Corner Café's `assets/`, sounds included, is at most **8 MB** raw.
  - The repo holds no source art files.

### 6.3 Accessibility and keyboard

- **A1. The DOM overlay.**
  - Over the canvas, `.cafe-overlay` holds one transparent `<button>` per character, at its `rig.box`, plus the noticeboard's buttons. Each shows the app's focus ring (`var(--focus)`).
  - Each character's head mark, name tag and kind bubble are DOM inside its button.
  - The overlay is a sibling of `.cafe-map`, not inside it, so a focused button never moves the player.
  - The canvas is `aria-hidden`.
- **A2. Tab order:** `.cafe-map`, the Quests button, then the groups: the line, the table, the room, outside, and the noticeboard. The arrow keys move within a group (a roving `tabindex`), so 25 characters are at most 7 Tab stops.
- **A3. Accessible names.**
  - Each character's button is named "‹agent name›, ‹state words›, on ‹machine label›. ‹character name›".
  - The state words are: "first in line, blocked on you, permission prompt"; "at your table"; "working"; "relaxing"; "outside (archived)"; "offline"; "waiting on docs-91" (5.14).
  - The name tag (agent name and machine chip) shows on hover and focus.
- **A4. Every action without walking.**
  - Enter or Space on a character's button does what walking up and talking does: the player walks there (or jumps there under reduced motion), and the dialogue opens.
  - The quest log reaches every open ask.
  - No task needs the arrow keys, the pointer on the canvas, or working 3D. The overlay, quest log and dialogue work with the 4.4 notice in place of the scene.
- **A5. Keys.**
  - The Café's keys are those in 5.8 and 5.10.
  - ⌘1–⌘4 and every other ⌘ binding keep working with focus anywhere in the Café.
  - Typing in the Reply field never moves the player.
- **A6. A text equivalent.**
  - The game's root has `aria-live="off"`, which overrides the main pane's polite region (`index.html:21`), so movement and typing text are never announced.
  - A visually hidden `<p aria-live="polite">` holds the one sentence that is announced: "3 waiting in line: ml-pipeline, question-bot, docs-91. 4 working, 2 relaxing, 1 outside. devbox is signed out."
  - The sentence is rewritten only when its text changes. It names the line in its current order.
- **A7. Reduced motion.** Under `prefers-reduced-motion: reduce`:
  - every `walk` (agents' and the player's), including the line reordering, is a 150 ms fade at the destination;
  - clips snap rather than cross-fade;
  - `reducedMotion.still` props hold still;
  - the dialogue's text shows whole;
  - `thank` is a held wave pose with its line.
  
  Test: emulate the media feature, then check `cafeFrames` and the move log.
- **A8. Colour is never the only signal.**
  - States differ by place, pose and the glyph over the head (`!`, `…`, `z`, the thought bubble).
  - Blocked asks have the bold burst `!` and the word.
  - Offline is faded and has the word.
- **A9. Contrast.** Name tags, marks, the dialogue box, the quest log and chips use the app's palette and meet 4.5:1, checked with the contrast helper the palette tests use. Marks have a 1 px outline, so they read over any part of the scene.
- **A10. Modes and sizes.**
  - Dark mode uses `lighting.dark` and `scene.background.dark`, and the DOM parts follow the app's palette under `prefers-color-scheme`.
  - From 1280 × 800 with the sidebar open up to large screens, the follow view fits its frame to the pane, and "Whole café" fits the whole room with nothing cropped.
  - The dialogue and the quest log are DOM text, legible at every size.
- **A11. Points are text.** The tally, levels and badges are DOM text with names, never colour or an icon alone. Earning a badge is announced once through the text equivalent. Nothing about points interrupts, sounds or notifies (5.16).

## 7. Testing

### 7.1 Unit (vitest)

- **`tests/unit/renderer/cafe-model.test.ts`**
  - Each row of 5.2 and each modifier, and the precedence cases:
    - trashed with an open ask → `gone`;
    - archived with an open ask → `queued`;
    - ended with an open ask → `queued`;
    - a machine ask makes no character but a noticeboard note;
    - only the `beta.cafeArchivedShown` most recent archives are `outside`, the rest `away`, and 0 makes them all `away`;
    - a `dependencies` entry places the waiter behind its blocker, loses to an open ask, and is ignored for a blocker not on screen. A cycle stays at its seats.
  - The line's order equals `needsOrder` with `'oldest'` and with `'newest'`, with one entry per session, blocked first in both. The quest log's order is the same, on the home e2e fixture's asks.
  - The 25 cap and the chip's list, and the line's overflow.
  - Seat choice is stable when other characters come and go.
- **`tests/unit/renderer/cafe-moves.test.ts`**
  - Every row of 5.7.
  - Each walk-in condition alone turns `enter` into `place`: the first output, hidden, reconnect, importing, more than 5.
  - Gone and closed in one diff → `exit`, with no `thank`.
  - Flipping `sortOrder` gives only `walk`s within the line, none for the seated guest, and none counted by the burst guard.
  - Calling a new guest walks the old one back to its unchanged place in line.
  - A talk away from the table ends with the player's walk back to `myTable.player`.
- **`tests/unit/renderer/cafe-path.test.ts`** (also covers `nav.ts`)
  - Footprints are rotated and offset correctly.
  - A shortest path around furniture.
  - Blocked targets → the nearest reachable cell, with stable tie-breaking.
  - Next-to-a-character targets.
  - A 64 × 64 grid under 1 ms.
- **`tests/unit/core.points.test.ts`** (on an in-memory repo)
  - Each "counts" row of 5.16 records exactly one response, and each "doesn't count" row records none: Mark handled; an option with `outcome === 'open'`; answered in the terminal; a held send; a resend given up on; a composer send with no ask.
  - A resend that's typed later counts once, when typed.
  - Quick is under 60 s from `since`.
  - Status asks count.
  - Migration 9 creates the tables, and retention leaves them alone.
  - No column holds text beyond ids and dates.
  - `beta.cafePoints` off records nothing.
  - Reset empties all three tables.
- **`tests/unit/renderer/cafe-points.test.ts`** (pure)
  - The level curve at its edges (xp 0, 49, 50, 149, 150).
  - The agent level from turns.
  - Each badge's rule, including streaks broken by a day with a wait over an hour, and a day with no response.
  - Regulars' badges summed over the map's sessions, and `points.recordBadge` called once per threshold.
- **`tests/unit/teams.test.ts`** (main, on a temporary `~/.claude/teams` folder)
  - A valid config links members by pane, and by `agentName` plus `cwd` when the pane doesn't match.
  - Malformed JSON, missing fields, a member matching two sessions, and an unknown `leadSessionId` give no links and no throw.
  - An unchanged mtime isn't read again.
  - A removed team file clears its links on the next poll.
- **`dependencies` in `cafe-model.test.ts`:**
  - An idle parent with a busy child waits behind it.
  - A busy parent, a parent with an open ask, and an ended or trashed child give no link.
  - Of two open children, the parent waits behind the newest, and its name says "and 1 more".
- **`tests/unit/renderer/cafe-camera.test.ts`.** `cameraGoal`: no move inside the dead zone, clamped at the walls, and "whole" returns `camera.target` and `frame`.
- **`tests/unit/renderer/cafe-keys.test.ts`.** The pure `mapKey(e, ctx, camera)` → `walk(dir)`, `talk`, `quests` or null:
  - bare arrows and WASD walk, mapped through the camera's yaw;
  - any key with ⌘, ⌃ or ⌥ → null;
  - the target not being the map → null;
  - typing → null;
  - composing → null.
  
  Also: `resolveKey` on every key the game takes, with the default bindings and `betaCafe`, finds no binding (the clash check, kept true by the test).
- **`tests/unit/renderer/cafe-cast.test.ts`**
  - The same assignment for shuffled `sessions` orders.
  - Probing on a collision.
  - Release on trash, with the entry kept, so Restore reclaims the regular if it's free, and a patron if it's not.
  - Release on `historyGone`, with the entry deleted.
  - An ended session idle for weeks with its transcript present keeps its regular.
  - An unknown `historyGone` (an offline machine, or a non-ENOENT error) keeps it too.
- **`tests/unit/core.history-gone.test.ts`.** On a temporary `~/.claude` folder:
  - deleting an ended session's transcript sets `historyGone` on the next retention pass;
  - `EACCES` leaves it unset;
  - a live session isn't checked;
  - a transcript put back clears it;
  - the follower's watch error with `ENOENT` sets it at once.
  - Reclaiming the remembered regular.
  - The `localStorage` round trip for the character map and for the player's place, including a remembered cell that's no longer free.
  - `patronOf` is deterministic for 1000 seeds, and its picks are spread across the pool. No two patrons on screen share a name.
  - `beta.cafePlayer`: an unknown model or slot falls back, and a look equal to a regular's is refused.
- **`tests/unit/renderer/cafe-rig.test.ts`.** `threeRig`'s logic in Node: three's `Object3D`, `AnimationClip` and `AnimationMixer` need no WebGL, so it uses a tiny skinned model built in the test.
  - `walk` follows the path and resolves.
  - `awake()` is false once a cross-fade settles.
  - `update` isn't needed after that, so the bones don't change with no calls.
  - `animate: false` snaps.
  - `beat` resolves after 1.2 s.
  - `faded` sets the opacity and holds the clip.
  - `destroy` frees cloned materials.
  - The scene's own tests use a fake rig that records its calls.
- **`tests/unit/renderer/cafe-theme.test.ts`** (for every built-in theme)
  - The manifest rules of 4.2, including the JSON round trip and reachability.
  - The file rule and the GLB rules of 4.5, read from each GLB's JSON chunk.
  - The clips present in every character model.
  - Every asset credited, every credit `CC0-1.0`, and each pack's licence file present.
  - The size budget (M3).
- **`tests/unit/build-cafe.test.ts`** (on the built renderer, like `build-monaco.test.ts`)
  - `three` is not in the entry chunk.
  - The Café chunk is at most 800 KB.
  - The theme's assets are emitted.
  - `resources/THIRD-PARTY-NOTICES.md` names three.js and Monaco.
- **Config**
  - `settings-complete.test.ts` and `json-schemas.test.ts` cover the six new settings once the schema copies are regenerated.
  - `keybindings.test.ts` checks that `cmd+4 → view.cafe` has `when: 'betaCafe'`.

### 7.2 End to end (Playwright on FakeCore)

`tests/e2e/cafe.spec.ts`, using `launchHome` and `patchSnapshot` (`tests/e2e/app.ts:83`). Electron's Chromium gives WebGL, through SwiftShader where there's no GPU, so the tests run headless; the perf tests need the real GPU (7.2, last item).

- **Flag off:** no 4th button, ⌘4 does nothing, the palette has no "Show The Café", and no Café chunk or asset URL is requested.
- **Flag on through Settings → Beta:** the button shows, ⌘4 opens the Café, and ⌘1 leaves it, including while `.cafe-map` has focus. Turning the flag off while the Café shows lands on the last feed view.
- **Ten agents in every state** are at the right spots. Each overlay button has `data-state` and `data-cell`.
- **The line follows the sort setting:**
  - with `home.sortOrder` set to `newest`, the line's `data-cell` order matches Home's Needs you;
  - flipping the quest log's toggle walks the queued characters to swapped places, leaves the seated one alone, and matches Home again;
  - under reduced motion, the same flip fades them.
- **Walking:** with the map focused, → moves the player one cell (the map's `data-player-cell`, written once per step). A click on a far floor point walks there around the furniture.
- **Talking and answering:**
  - Space next to the first in line, at the table, seats it and opens the box.
  - Picking option 1 makes FakeCore record `asks.answerOption`.
  - Patching the ask closed plays `thank`, closes the box, and returns focus to the map.
  - Reply…, typing (including arrows and WASD, which don't move the player), Enter-to-send, Mark handled and Escape all work.
- **The quest log:** Q opens it in Home's order. Choosing a quest walks to that agent and opens its dialogue, and Bye walks the player back to its seat.
- **The camera:** walking past the dead zone moves the camera, and it settles, after which `cafeFrames` stops. "Whole café" shows every character, and is still on after a relaunch. Tab to a character out of view pans to it.
- **Points:**
  - Answering an option from the Café, and one from Home, each add 1 to "Today", and Mark handled adds nothing.
  - The You panel lists First cup after the first response.
  - A regular's name tag shows its badge's name once FakeCore's `points_sessions` passes 10 quick responses.
  - Turning `beta.cafePoints` off hides the tally, the panel button and the badges.
- **The clock tick:** with a bubble and the quest log open, advancing the window's clock 30 s leaves `cafeFrames` unchanged. A `MutationObserver` on the game's root sees only `characterData` or `childList` changes inside `[data-since]` elements. With neither open, it sees none.
- **Teams:** patching `parentId` on a session whose parent is idle walks the parent behind the child, with "waiting on ‹name›"; patching the child to idle walks it back.
- **The guest swap:** with a guest seated, Space on the new first in line sends the guest back to its place in line and seats the new one.
- **Remembered:** after walking somewhere, leaving the Café and relaunching the app, the player is in the same cell, and every agent has the same character.
- **Archived:** with 7 archived agents and the default setting, 5 stand outside. Setting `beta.cafeArchivedShown` to 0 empties the street, and the chip lists all 7 under Outside.
- **Sounds:** the mute button flips `beta.cafeSounds` and Settings → Beta's switch follows. With sounds on, a stubbed `AudioContext` records `door` on an `enter` and nothing on a `place`.
- **Your character:** picking a model, a hair swatch, glasses and the wheelchair writes nothing until Save. Save writes all four to `beta.cafePlayer`, and the open Café's player changes in place. Reset then Save restores the theme's player.
- **A draft survives a Snapshot** while the box is open.
- **The text equivalent's** sentence is right, and the game's root is `aria-live="off"`.
- **Reduced motion:** `page.emulateMedia({ reducedMotion: 'reduce' })` gives fades and whole text, and the walk to a far agent and back are jumps.
- **Pause:** `BrowserWindow.hide()` through `app.evaluate` stops `cafeFrames`. Showing the window again adds exactly one frame and plays no move.
- **No parade:** reloading the window, and patching a machine from unreachable to connected, both log no `enter`.
- **No WebGL:** launching with `--disable-gpu --disable-software-rasterizer`, or a forced context loss, shows the notice, and the quest log still answers an ask.
- **CPU, GPU, frames and memory (P1–P4, M1, M2):** tagged `@perf`, run on their own on the development Mac with its GPU, because load on the Mac skews them.

### 7.3 demo-web, for recording

- A take turns the Café on through Settings → Beta, which records fine because it's the real screen. The `demo` fixture leaves the flag off, so other features' recordings show three buttons.
- To raise and close asks mid-take, demo-web needs a dev-only `POST /demo/patch` that takes a `Partial<Snapshot>`, as e2e's `inbox:__patch` does. Today it has only `/demo/invoke`, `/demo/reset` and the event stream. Add it in phase 4 and document it in `docs/demo-web.md`.
- The browser-driving tool can walk the player with key presses and clicks, as a viewer would. The recording browser needs WebGL; headless Chromium has it through SwiftShader.
- `?theme=dark|light` already covers both modes, including the evening lighting.

## 8. Build plan

Each phase merges on its own behind the flag.

0. **Install.** This is pre-approved (Q15). Install `three` pinned (and `@types/three` if needed) as devDependencies (4.6), and add the CC0 Kenney packs' files (4.7). Name each one, with its version, in the commit and to the first user.
1. **Flag, shell and spike.**
   - The seven settings, Settings → Beta (with The Café group and About the art), the 4th button, `view.cafe`, ⌘4 and `betaCafe`.
   - The lazy chunk, with the Corner Café room rendered once (props, lighting, the camera) and no characters.
   - The text equivalent, and the chip listing every agent.
   - The spike settles three things: the GLB texture path under the CSP (4.6 a/b/c), the Mini Characters' clips in the files (4.7), and first P1, P6 and M1 numbers.
   
   Done when the e2e flag-off and flag-on cases pass, and the spike's results are written into this spec.
   
   **Spike results (phase 1, 2026-12-09):**
   - **CSP and textures (4.6):** Option (a) holds. Character GLBs (`characters/character-female-a.glb`) and furniture GLBs (`furniture/table.glb`) load successfully under the real CSP with their textures complete. No CSP violations detected, no `blob:` additions needed.
   - **Clips in files (4.7):** All required clips exist in the Kenney Mini Characters 2.0 GLBs: `idle`, `walk`, `sit`, `emote-yes`. Additional clips found include wheelchair animations (`wheelchair-move-forward`, `wheelchair-move-back`, `wheelchair-move-left`, `wheelchair-move-right`, `wheelchair-look-left`, `wheelchair-look-right`, `wheelchair-sit`), interactions, and others.
   - **First performance numbers** (development Mac, load avg 14.06–15.53):
     - **P1 (still room):** 0 frames over 5 s. Renderer CPU 0.04% (Home: 0.02%), GPU CPU 0.02% (Home: 0.01%) — within 0.5 points.
     - **P6 (open time):** 208 ms from ⌘4 to first frame — under 1.5 s.
     - **M1 (memory):** Renderer +2 MB, GPU +11 MB over Home — well within +150 MB and +200 MB limits.
2. **Model and still game.**
   - `model.ts` with 5.1–5.6, the line in Home's order, the cast and seats, and `patronOf`.
   - `threeRig` placing characters with `pose` only, and the asset cache and disposal.
   - The DOM overlay and its names (A1–A3, A6, A8–A10), the archived count (5.2), and `dependencies` wired to an empty source (5.14).
   - The character map and the player's place in `localStorage`, and Your character (3.4).
   - The dialogue box with `needCard`, `paintInto` and portraits, and the quest log with the sort toggle.
   - Talking only through the overlay buttons and the quest log, with the player fixed at the table.
   
   This is the reduced-motion experience, and it's fully usable. Done with 7.1 (but the moves and the path-finder) and the e2e state, sort, talking, quest, draft, text and no-WebGL cases.
3. **The player and motion, and dependencies.** `teams.ts`, `Session.parentId` and `dependencies()` (5.14), with waiting behind a blocker. `path.ts` and `nav.ts`, keys and click-to-walk (5.8–5.9), walking, `moves()` and 5.7 (including the line reordering on a sort change), the thank-you beat, the typing text, the on-demand loop, pausing and context loss (5.12), the walk to an agent and back (5.10), and the guest swap (5.2), and the no-parade rules (P1–P5, M1–M2, A4, A5, A7). Done with the path, keys, moves, rig, teams and dependencies unit tests, and the e2e walking, teams, reduced-motion, pause, no-parade and perf cases. If P3 or M1 fails, phase 3b builds the sprite rig and its bake script (4.4) before phase 4 (Q17).
4. **Points, and polish.**
   - **Points and levels** (5.16): migration 9, counting in `receipt()`, the badge checks, `points.recordBadge`, the Snapshot's `points` summary, the header tally, the You panel, levels and badges on name tags and the name plate, `beta.cafePoints`, and Reset progress. Done with the points unit tests and the e2e points cases.
   - **Polish:** the cast as in the characters deliverable (the 8 regulars unchanged; the patron pool and swatches), the dark-mode lighting, sounds and the mute button (5.13), `/demo/patch`, and a recorded demo.
5. **Later, not planned:**
   - external themes (data only, Q5) loaded from `~/.switchboard/themes` (4.1), and `contributes.cafeThemes` once plugins exist. This needs the plugin spec's "Themes as plugins" non-goal lifted for data-only themes, as an edit to that spec;
   - voice mode, through the hook in 5.10;
   - a second built-in theme (the bar), as the proof that a theme is just a folder;
   - remote machines' team files (5.14), over the machine's runner;
   - `cafe` in `view.default`, when the Café leaves beta (3.3).

## 9. Open questions for the first user

### Answered

1. ~~**Which order should the line use?**~~ **Answered:** Home's sort setting (`home.sortOrder`, by Oldest / by Newest), with blocked asks first, as on Home. The quest log uses the same order. When the setting changes, people swap places by walking, or by a fade under reduced motion (5.3).
2. ~~**Should talking to someone away from the table pull them to your table?**~~ **Answered:** no. You walk to them, and when the talk ends you walk back to your table. Calling someone new to your table sends the current guest back in line (5.2, 5.10).
3. ~~**Should `view.default` offer The Café?**~~ **Answered:** yes, once it's out of beta (3.3).
6. ~~**Sounds?**~~ **Answered:** yes, with a mute button in the Café's own controls, kept in `beta.cafeSounds` (3.1, 5.13).
7. ~~**Archived agents outside?**~~ **Answered:** only the 5 most recently archived, set by `beta.cafeArchivedShown` (default 5, 0 hides them) (3.1, 5.2).
8. ~~**Signed-out machines?**~~ **Answered:** a note by the door, on the noticeboard (5.2).
11. ~~**Ambient?**~~ **Answered:** no ambient loop. The `…` marker is enough, and working characters don't animate. The loop stays documented as off (5.12, P2). The sprite-fallback half of this question is now Q17.
12. ~~**Should your position persist, and should the camera stay fixed?**~~ **Answered:** your position is remembered between visits (5.1). The camera follows the player, "true 3D RPG" as in the mockup, and "Whole café" zooms out to the fixed view (5.15).
15. ~~**Do you approve `three` and the Kenney packs?**~~ **Answered:** installs for Switchboard are pre-approved. Name what's installed when it happens (4.6, 8 phase 0).
13. ~~**Should characters block each other's paths?**~~ **Answered:** no, unless one agent really is blocking another. That's shown only when a real dependency is known (5.14). Its data source is Q16.
14. ~~**Which CC0 character family?**~~ **Answered:** the first user approved the cast on 2026-12-09: Kenney Mini Characters 2.0, the 8 regulars as on the cast sheet, the patron generator and Your character (4.7).
5. ~~**May external themes be allowed later?**~~ **Answered:** yes, external themes are allowed later, as data only. The plugin spec's "Themes as plugins" non-goal is to be lifted for data-only themes. Loading them stays phase 5, and isn't planned now (4.1, 4.5).
9. ~~**Would you ever allow WebAssembly in the window?**~~ **Answered:** WebAssembly is not allowed now. The CSP stays without `'wasm-unsafe-eval'`, so there's no Draco, meshopt, Rive or dotLottie for now (4.4, 4.5).
4. ~~**When does an ended session give up its regular?**~~ **Answered:** it keeps its regular until its history is deleted from `~/.claude/` (its transcript is gone), not after 24 h idle. Switchboard has no such signal today, so main adds a Snapshot-only `historyGone`, set by a transcript check in the retention pass (5.4). Remove still releases it, and Restore reclaims it if it's free.
- ~~**Is the session-to-character map kept?**~~ **Answered:** saved, so it survives restarts, in the window's `localStorage`, the precedent the palette and the sidebar set (5.4).
- ~~**Can you choose your own character?**~~ **Answered:** yes. Settings → Beta → The Café → Your character picks a model and colours from the cast pack, saved in `beta.cafePlayer` (3.4). The regulars' lineup stays as it is, and Noor stays without a hijab.

10. ~~**Points and levels?**~~ **Answered:** yes, all three: a daily tally, badges and levels, on by default (`beta.cafePoints`). Only actual responses count; Mark handled, dismissals, asks answered in the terminal and held sends earn nothing. It's stored in main's own tables (migration 9), never with message text (5.16).
16. ~~**Where should real dependencies come from?**~~ **Answered:** (a), parent and child sessions, from Claude Code's agent-team files, matched to sessions by tmux pane or agent name (5.14). (b), an ask naming another session, and (c), your own link, are not planned.
17. ~~**Is the baked sprite fallback acceptable?**~~ **Answered:** yes, used only if P3 or M1 fails (4.4, phase 3b).

### Still open

None. Every question has been answered.
