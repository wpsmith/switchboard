# Colour Palettes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Execution:** subagent-driven. A fresh implementer subagent per task, then a fresh reviewer subagent per task that checks it against this plan and the spec before the next task starts; a whole-branch review at the end.

**Goal:** Ten built-in colour palettes, each light and dark, a mode (Light, Dark, Match system), and custom palettes, chosen in Settings → Appearance and applied live to the window and the notification panels with no flash at launch.

**Architecture:**
- `src/shared/appearance.ts` holds the palette data and turns `settings.appearance` into one CSS string (`:root:root{…}` plus a `prefers-color-scheme: dark` block).
- Main sets `nativeTheme.themeSource` from the mode and pushes the CSS to every window; each preload inserts it with `webFrame.insertCSS` before the page parses (fetched with `sendSync`) and swaps it on a push.
- The renderer adds the Appearance screen to the settings modal, and later the palette editor.

**Tech Stack:** Electron, TypeScript, Vitest, Playwright against FakeCore. No new dependencies.

**Spec:** `docs/specs/2026-11-23-color-palettes-design.md` ("the spec"). The mockup is `docs/designs/color-palettes.html` on branch `palette-design`, commit `39bc30e`: its `PALETTES` constant is the data and its colour-maths block is the algorithm to port. Where the mockup and the spec differ, the spec wins.

**Preconditions:**
- Tasks 1–5 branch from `main`.
- Task 6 needs branch `settings-modal` merged into `main` (the modal, `SCREENS`, `SCREEN_ARG`, `SETTINGS_KINDS`). If it isn't merged, stop before Task 6 and say so. Don't build a modal.
- Tasks 7–8 need the user's review of the editor screen in the mockup. If the review changes spec 5.9, update the spec first, then these tasks.

## Global Constraints

- No new runtime or dev dependencies.
- Commit messages are plain, with no Co-Authored-By or AI attribution.
- Preloads import nothing from `src/shared` (a sandboxed preload can't load a shared chunk; see `src/preload/panel.ts`). Channel names are spelled out in them.
- `styles.css` uses only palette variables (`contrast.test.ts` fails on literal colours). Mini previews set their variables inline from palette data.
- Palette ids, names, characters and token values are verbatim from spec 5.1 and the mockup's `PALETTES`. UI copy is verbatim from spec 5.8 and 5.9.
- **Settings** (spec 5.2), category `Appearance`:

  | Key | Type | Default |
  |---|---|---|
  | `appearance.palette` | `string` | `"switchboard"` |
  | `appearance.mode` | `enum` `["system", "light", "dark"]` | `"system"` |
  | `appearance.markFollowsAccent` | `boolean` | `false` |
  | `appearance.customPalettes` | `map` | `{}` |

- Bars: 4.5:1 for text pairs, 7:1 for `contrast`. Colour-blind separation 0.06 (protanopia, deuteranopia), 0.04 (tritanopia).
- Switching never reloads a page. Main sets `nativeTheme.themeSource` only when `appearance.mode` changes, so `tests/e2e/theme.spec.ts` (which sets it from the test as a stand-in for macOS) keeps passing unchanged.
- Fixture palette names: "Night shift", "Imported palette". No personal names.
- Tests: Vitest units (`npm test`), Playwright e2e against FakeCore (`npm run build && npx playwright test --project=e2e <file>`). There is no external service to run in a container, so there are no Testcontainers tests.
- Playwright forces a light colour scheme on each page. An e2e test that checks dark mode through `nativeTheme` first calls `page.emulateMedia({ colorScheme: null })` on that page.

## Review Focus

1. **A custom palette value that tries to leave its declaration** (`red;} body{display:none`, `url(…)`, `expression(…)`, a `;` inside `rgba()`): the CSS must contain only validated values, with the base palette's value instead. Test in Task 2.
2. **A hand-edited `settings.json` with an unknown palette id, or a custom entry that isn't an object**: the app launches in Switchboard, without a crash or a blank page. Tests in Task 2 (unit) and Task 3 (launch).
3. **A Snapshot redraw while the editor is open** (a new ask arrives): the draft, the focused hex field and its value survive. Test in Task 7.
4. **Deleting the palette in use**: the app switches to the palette it was based on, or Switchboard, never to an unresolved id. Test in Task 7.
5. **Choosing a palette with the arrow keys**: focus stays on the newly chosen card after the Snapshot redraw, so the next arrow press keeps going. Test in Task 6.

---

### Task 1: The palette data, styles.css, and contrast over every palette

**Files:**
- Create: `src/shared/appearance.ts` (data only in this task)
- Create: `src/renderer/colour.ts` (contrast and colour-blind separation only in this task)
- Modify: `src/renderer/styles.css:9-48` and the `.mark` rules (`:62-65`) and `.ntf .ic` (`:431`)
- Test: `tests/unit/renderer/contrast.test.ts`, `tests/unit/appearance.test.ts`

**Interfaces:**
- Produces, in `src/shared/appearance.ts`:
  - `type Tokens = Record<string, string>` (token name without `--` → CSS colour)
  - `interface Palette { id: string; name: string; character: string; light: Tokens; dark: Tokens }`
  - `const PALETTES: readonly Palette[]`, the ten in spec 5.1 order
  - `const TOKENS: readonly string[]`, the 59 names in `PALETTES[0].light` key order
  - `const DEFAULT_PALETTE = 'switchboard'`
- Produces, in `src/renderer/colour.ts`:
  - `contrast(a: string, b: string): number`, WCAG ratio of two `#rgb`/`#rrggbb` colours
  - `type Cvd = 'protanopia' | 'deuteranopia' | 'tritanopia'`
  - `const CVD_MIN: Record<Cvd, number>` = `{ protanopia: 0.06, deuteranopia: 0.06, tritanopia: 0.04 }`
  - `cvdGap(v: Pick<Tokens, 'teal' | 'wait' | 'late'>, kind: Cvd | null): number`, the smallest OKLab distance among the three pairs as `kind` sees them (`null` = typical vision)

- [ ] **Step 1: Write the failing tests**

In `tests/unit/appearance.test.ts`:
```ts
test('ten palettes, in order, each mode holding exactly the 59 tokens', () => {
  expect(PALETTES.map((p) => p.id)).toEqual(['switchboard', 'paper', 'slate', 'contrast', 'solar', 'forest', 'dusk', 'graphite', 'rose', 'ocean']);
  expect(TOKENS).toHaveLength(59);
  for (const p of PALETTES) for (const m of ['light', 'dark'] as const) expect(Object.keys(p[m]).sort()).toEqual([...TOKENS].sort());
});
```
In `tests/unit/renderer/contrast.test.ts` (keep its own `luminance`/`contrast`, and the existing tests):
- Add `['teal', 'teal-soft']` to `PAIRS`.
- `test('styles.css :root is palette 1, light and dark')`: for each token in `TOKENS`, `light[t] === PALETTES[0].light[t]` and `dark[t] === PALETTES[0].dark[t]`.
- `describe.each(PALETTES × ['light','dark'])('%s %s')`, `test.each(PAIRS)('--%s on --%s meets the bar')`: `contrast(v[fg], v[bg]) >= (p.id === 'contrast' ? 7 : 4.5)`.
- `test.each(PALETTES)('%s keeps accent, waiting and late apart')`: for each mode and each `Cvd`, `cvdGap(p[m], kind) >= CVD_MIN[kind]`, and `cvdGap(p[m], null) >= 0.06`.
- `test('today\'s light waiting and late collide for deuteranopia')`: `cvdGap({ teal: '#0E7C74', wait: '#996102', late: '#BA3E0C' }, 'deuteranopia') < 0.01`.
- `test('the mark and the panel tile use the mark tokens')`: `CSS` matches `/\.mark \.cable \{ stroke: var\(--mark-accent\)/`, `/\.mark \.plug \{ fill: var\(--mark-accent\)/`, `/\.mark \.wait \{ fill: var\(--mark-dot\)/`, `/\.ntf \.ic \{[^}]*background: var\(--brand-tile\)/`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/appearance.test.ts tests/unit/renderer/contrast.test.ts`
Expected: FAIL, `src/shared/appearance` and `src/renderer/colour` not found.

- [ ] **Step 3: Create `src/shared/appearance.ts` with the data**

Copy the mockup's `PALETTES` verbatim from `git show 39bc30e:docs/designs/color-palettes.html` (the `const PALETTES = [` block), typed as `Palette[]`. Each entry's token map stays a one-line JSON object, as in the mockup.

- [ ] **Step 4: Create `src/renderer/colour.ts`**

Port the mockup's colour maths (the block under `/* ---- colour maths`): `lin`, `gam`, `rgb`, `lum`, `ratio` as `contrast`, `oklab`, the Machado `CVD` matrices, `sim`, `dE`, `sep` as `cvdGap`. Expand `#rgb` before parsing.

- [ ] **Step 5: Update `styles.css`**

- Light `--late: #AB2C39`, `--late-line: #F6C9C2`, `--teal-soft: #E6F7F5` (spec 5.1). Update the header comment's mention of `--late` to the new value.
- Add to `:root`: `--mark-accent: var(--teal); --mark-dot: var(--mark-wait); --brand-tile: var(--brand);`.
- `.mark .cable`/`.mark .plug` use `--mark-accent`, `.mark .wait` uses `--mark-dot`, `.ntf .ic` uses `--brand-tile`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/appearance.test.ts tests/unit/renderer/contrast.test.ts`
Expected: PASS. (The palette data was checked against these bars while writing the spec; a failure here means the copy differs from the mockup.)

- [ ] **Step 7: Commit**

```bash
git add src/shared/appearance.ts src/renderer/colour.ts src/renderer/styles.css tests/unit/appearance.test.ts tests/unit/renderer/contrast.test.ts
git commit -m "feat(appearance): ten palettes, light and dark; palette 1 contrast and colour-blind fixes"
```

---

### Task 2: Settings, resolving a palette, and its CSS

**Files:**
- Modify: `src/shared/types.ts` (`Settings`), `src/shared/defaults.ts`, `src/main/config/schema.ts` (`BUILTIN_SETTINGS`), `src/main/config/settings-store.ts` (`update`)
- Modify: `src/shared/appearance.ts`
- Test: `tests/unit/appearance.test.ts`, `tests/unit/config/settings-store.test.ts`

**Interfaces:**
- Consumes: `PALETTES`, `TOKENS`, `Palette`, `Tokens`, `DEFAULT_PALETTE` (Task 1).
- Produces, in `src/shared/types.ts`:
  - `interface CustomPalette { name: string; basedOn: string; light: Record<string, string>; dark: Record<string, string>; overrides?: { light: string[]; dark: string[] } }`
  - `Settings.appearance: { palette: string; mode: 'system' | 'light' | 'dark'; markFollowsAccent: boolean; customPalettes: Record<string, CustomPalette | null> }`
- Produces, in `src/shared/appearance.ts`:
  - `appearanceOf(s: { appearance?: Partial<Settings['appearance']> }): Settings['appearance']`, defaults for missing fields (old fixtures have no `appearance`)
  - `isColour(token: string, v: unknown): v is string`
  - `customToPalette(id: string, c: unknown): Palette | null`
  - `customPalettes(a: Settings['appearance']): Palette[]`, the valid ones, by name
  - `resolvePalette(a: Settings['appearance']): Palette`
  - `paletteCss(p: Palette, markFollowsAccent: boolean): string`
  - `customId(name: string, taken: Iterable<string>): string`

- [ ] **Step 1: Write the failing tests**

In `tests/unit/appearance.test.ts`:
- `appearanceOf({})` → `{ palette: 'switchboard', mode: 'system', markFollowsAccent: false, customPalettes: {} }`.
- `resolvePalette` with `palette: 'nope'` → `PALETTES[0]`; `'paper'` → `PALETTES[1]`; with `customPalettes: { 'custom:night-shift': null }` and that palette → `PALETTES[0]`.
- `customToPalette('custom:night-shift', { name: 'Night shift', basedOn: 'slate', light: { teal: '#abc' }, dark: {} })`: `light.teal === '#AABBCC'`, `light.page === PALETTES[2].light.page`, `dark` equal to `PALETTES[2].dark`, `character === 'Your palette, based on Slate.'`.
- Unknown `basedOn` → gaps from Switchboard. Name of 60 characters → 40. A token `evil` is dropped.
- `customToPalette('paper', {...})`, `customToPalette('custom:Bad Id', {...})`, `customToPalette('custom:x', null)`, `customToPalette('custom:x', 'str')` → `null`.
- **Review Focus 1:** `test.each(['red;} body{display:none', 'url(x)', 'expression(1)', '#12345', 'rgba(0,0,0,.2); x:y', 'rgb(1,2,3)', 42])('%s for --teal falls back to the base')`: `light.teal === PALETTES[0].light.teal`, and `paletteCss(p, false)` contains none of `display:none`, `url(`, `expression(`, `x:y`. (`rgb()` is rejected for `teal` because its palette 1 value is hex.)
- `hover: 'rgba(1,2,3,.5)'` is accepted; `hover: 'rgba(1,2,3,.5);}'` falls back.
- `paletteCss(PALETTES[0], false)` starts with `':root:root{--page:#DCE1E6;'` and contains `'@media (prefers-color-scheme: dark){:root:root{--page:#0D1014;'`.
- `paletteCss(PALETTES[1], false)`: the light block contains `--mark-accent:#0E7C74;--mark-dot:#C48509;--brand-tile:#009999`, the dark block `--mark-accent:#3DBDB0;--mark-dot:#F2B84B;--brand-tile:#009999`.
- `paletteCss(PALETTES[1], true)` contains `--mark-accent:var(--teal);--mark-dot:var(--mark-wait);--brand-tile:var(--brand)` in both blocks.
- `customId('Night shift', [])` → `'custom:night-shift'`; with `['custom:night-shift']` taken → `'custom:night-shift-2'`; `customId('!!!', [])` → `'custom:palette'`; a 60-character name → slug part at most 40 characters.

In `tests/unit/config/settings-store.test.ts`:
- `test('a null map entry is removed, not written')`: update with two custom palettes, then `{ appearance: { customPalettes: { 'custom:a': null } } }`; the file has only `custom:b`. Then remove `custom:b` too; the file has no `appearance.customPalettes` key.
- `test('the appearance settings are in the schema')`: `BUILTIN_SETTINGS` has the four ids with the types and defaults in Global Constraints.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/appearance.test.ts tests/unit/config/settings-store.test.ts`
Expected: FAIL, `appearanceOf` not exported, schema ids missing.

- [ ] **Step 3: Add the settings**

`CustomPalette` and `Settings.appearance` in `types.ts`; `appearance: { palette: 'switchboard', mode: 'system', markFollowsAccent: false, customPalettes: {} }` in `DEFAULT_SETTINGS`; four `spec(…)` lines in `BUILTIN_SETTINGS`, category `'Appearance'`, descriptions:
- palette: `'The colour palette: switchboard, paper, slate, contrast, solar, forest, dusk, graphite, rose, ocean, or a custom palette\'s id.'`
- mode: `'Light, dark, or match the macOS appearance.'`
- markFollowsAccent: `'The logo mark in the title bar, the Dock and notification panels takes the palette\'s accent.'`
- customPalettes: `'Palettes made in Settings → Appearance: id -> palette.'`

- [ ] **Step 4: Drop null map entries in `SettingsStore.update`**

When `s.type === 'map'`, the value written is the merged map without its `null` entries; an empty result equals the default and removes the key, as today.

- [ ] **Step 5: Implement the functions in `src/shared/appearance.ts`**

- `isColour`: if `PALETTES[0].light[token]` starts with `#`, only `/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i`; otherwise that or `/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/`.
- `customToPalette`: id must match `/^custom:[a-z0-9-]{1,40}$/` and `c` be a non-null object; the base is `PALETTES.find(p => p.id === c.basedOn) ?? PALETTES[0]`; each mode is `TOKENS` mapped to the custom value if `isColour`, else the base's; hex values normalised to uppercase `#RRGGBB`. `name` is `String(c.name ?? '')`, trimmed, at most 40 characters, `'Untitled palette'` if empty.
- `paletteCss`: one `--name:value;` per token in `TOKENS` order, then the three mark tokens (spec 5.7), no spaces, light block, then the dark block in the media query.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/appearance.test.ts tests/unit/config && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/shared src/main/config tests/unit/appearance.test.ts tests/unit/config/settings-store.test.ts
git commit -m "feat(appearance): appearance settings, palette resolving and its CSS, with checked custom values"
```

---

### Task 3: Applying it: launch without flash, live switching, panels

**Files:**
- Create: `src/main/appearance.ts`
- Modify: `src/main/index.ts` (`windowBackground` at `:66-69`, the `whenReady` chain at `:505-517`), `src/preload/index.ts`, `src/preload/panel.ts`
- Modify: `docs/specs/2026-11-19-agent-inbox-design.md` section 6.11: one sentence pointing to the palettes spec.
- Test: `tests/e2e/appearance.spec.ts` (new)

**Interfaces:**
- Consumes: `appearanceOf`, `resolvePalette`, `paletteCss` (Task 2); `CoreApi.getSnapshot`, `CoreApi.onSnapshot`.
- Produces, in `src/main/appearance.ts`:
  - `const APPEARANCE_CHANNEL = 'appearance:css'`: `sendSync` returns the current CSS; main pushes the new CSS on it
  - `startAppearance(api: CoreApi, mainWindow: () => BrowserWindow | null): Promise<void>`: registers the channel's `ipcMain.on` handler (`e.returnValue` = current CSS, `''` before the first resolve), applies the first Snapshot's settings, subscribes to later ones
  - `windowBackground(): string`: the resolved palette's `win` for `nativeTheme.shouldUseDarkColors`

- [ ] **Step 1: Write the failing e2e tests**

In `tests/e2e/appearance.spec.ts`, a helper `launchWith(a: Partial<Settings['appearance']>)` writes a temp copy of `FIXTURE` with `settings.appearance = a` and calls `launchFake(file)`. Read colours with `getComputedStyle(document.documentElement).getPropertyValue('--win').trim()`. `bgOfMain` as in `theme.spec.ts`.
- `test('launches in the chosen palette and mode, background first')`: `launchWith({ palette: 'paper', mode: 'dark' })`; `bgOfMain()` matches `/^#261f19$/i`; after `emulateMedia({ colorScheme: null })`, `--win` is `#261F19` and `matchMedia('(prefers-color-scheme: dark)').matches` is true.
- `test('an unknown palette id launches in Switchboard')` (Review Focus 2): `launchWith({ palette: 'nope', customPalettes: { 'custom:x': 'str' } as never })`; `--teal` is `#0E7C74` under the forced light scheme.
- `test('palette and mode switch live, without a reload')`: set `window.__same = true`; `emulateMedia({ colorScheme: null })`; `window.inbox.updateSettings({ appearance: { palette: 'forest', mode: 'light' } })` → poll `--teal` to `#00663E`; then `mode: 'dark'` → `--teal` `#4CB483` and `bgOfMain()` `/^#162019$/i`; then `mode: 'system'` → `nativeTheme.themeSource` is `'system'` (`f.app.evaluate`); `__same` is still true.
- `test('panels follow: an open one switches, a new one opens in the new palette')`: notify as in `theme.spec.ts`; on the panel, `emulateMedia({ colorScheme: null })`; set `{ palette: 'rose', mode: 'dark' }` → poll the panel's `--win` to `#271A1F`; dismiss, notify again, the new panel's `--win` is `#271A1F` on its first read after `emulateMedia({ colorScheme: null })`.
- `test('the mark follows the accent only when switched on')`: `{ palette: 'dusk', mode: 'light' }`; `.bar .mark .cable` stroke is `rgb(14, 124, 116)`; then `markFollowsAccent: true` → `rgb(124, 83, 175)`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance.spec.ts`
Expected: FAIL: the background is `#181b20`/`#ffffff`, `--teal` stays palette 1.

- [ ] **Step 3: Implement `src/main/appearance.ts`**

On each apply: `appearanceOf(settings)`, `resolvePalette`, `paletteCss`. If `mode` differs from the last applied mode, set `nativeTheme.themeSource = mode`. If the CSS differs from the last, send it on `APPEARANCE_CHANNEL` to every non-destroyed `BrowserWindow`'s `webContents`, and set the main window's background to `windowBackground()`.

- [ ] **Step 4: Wire it in `src/main/index.ts`**

Replace the local `windowBackground` with the import (the `nativeTheme.on('updated')` handler stays). `await startAppearance(api, () => mainWindow)` after `registerReviewIpc(api)`, before `startTray` and `showWindow`.

- [ ] **Step 5: The same lines in both preloads, before anything else in the file**

```ts
import { ipcRenderer, webFrame } from 'electron';
// The palette (colour palettes spec 5.4): inserted before the page parses, so it never paints in the wrong one.
// 'appearance:css' is APPEARANCE_CHANNEL, spelled out: a preload can't share a chunk.
let palette = webFrame.insertCSS(String(ipcRenderer.sendSync('appearance:css') ?? ''));
ipcRenderer.on('appearance:css', (_e, css: string) => {
  webFrame.removeInsertedCSS(palette);
  palette = webFrame.insertCSS(css);
});
```
If `insertCSS` throws at preload time or doesn't apply before first paint, stop and report; don't move it to `DOMContentLoaded`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance.spec.ts tests/e2e/theme.spec.ts tests/e2e/panels.spec.ts`
Expected: PASS, `theme.spec.ts` unchanged.

- [ ] **Step 7: Commit**

```bash
git add src/main/appearance.ts src/main/index.ts src/preload tests/e2e/appearance.spec.ts docs/specs/2026-11-19-agent-inbox-design.md
git commit -m "feat(appearance): palette and mode applied before first paint, live in the window and panels"
```

---

### Task 4: The Dock icon follows the accent

**Files:**
- Create: `src/renderer/dock-icon.ts`
- Modify: `src/renderer/main.ts` (`take`), `src/preload/index.ts` (`api.setDockIcon`), `src/shared/ipc.ts` (`InboxApi.setDockIcon`), `src/main/appearance.ts` (handler)
- Test: `tests/unit/renderer/dock-icon.test.ts`

**Interfaces:**
- Consumes: `appearanceOf`, `resolvePalette`, `PALETTES` (Task 2).
- Produces:
  - `dockIconSvg(svg: string, light: string, dark: string): string`: `build/icon.svg` with every `#0E7C74` replaced by `light` and every `#3DBDB0` by `dark`, case-insensitive
  - `dockIconKey(prev: string | null, a: Settings['appearance'], p: Palette): string | null`: the `"light|dark"` teals to draw, or `null` for nothing to do
  - `syncDockIcon(s: Settings): void`, called from `take` on every Snapshot
  - `InboxApi.setDockIcon(pngDataUrl: string): Promise<void>` on channel `'app:setDockIcon'`, handled in `src/main/appearance.ts`

- [ ] **Step 1: Write the failing tests**

- `dockIconSvg(svg, '#7C53AF', '#BD8AF8')` has no `#0E7C74` or `#3DBDB0` left, and contains each new colour as often as the old one appeared.
- `dockIconKey(null, off, dusk)` → `null` (off from launch: nothing drawn).
- `dockIconKey(null, on, dusk)` → `'#7C53AF|#BD8AF8'`; the same again with that `prev` → `null`.
- `dockIconKey('#7C53AF|#BD8AF8', off, dusk)` → `'#0E7C74|#3DBDB0'` (back to Switchboard).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/renderer/dock-icon.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

- `syncDockIcon` draws `dockIconSvg` of `build/icon.svg?raw` into a 1024 × 1024 canvas through an `Image` with a `data:image/svg+xml` URL, then calls `window.inbox.setDockIcon(canvas.toDataURL('image/png'))`.
- Main's handler ignores the call unless the sender is the main window, the argument is a string starting `data:image/png;base64,` and at most 8 000 000 characters, and the run isn't `BACKGROUND`. Then `app.dock?.setIcon(nativeImage.createFromDataURL(url))`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/renderer/dock-icon.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/dock-icon.ts src/renderer/main.ts src/preload/index.ts src/shared/ipc.ts src/main/appearance.ts tests/unit/renderer/dock-icon.test.ts
git commit -m "feat(appearance): the Dock icon takes the accent while the app runs, when the mark follows it"
```

---

### Task 5: Colour maths for the editor and the cards

**Files:**
- Modify: `src/renderer/colour.ts`
- Test: `tests/unit/renderer/colour.test.ts`

**Interfaces:**
- Consumes: `contrast`, `cvdGap`, `CVD_MIN`, `Cvd` (Task 1); `Tokens`, `TOKENS` (Task 1).
- Produces:
  - `mix(a: string, b: string, t: number): string`, an OKLab mix as uppercase `#RRGGBB`
  - `const DERIVE: Record<string, { from: string[]; f: (v: Tokens, dark: boolean) => string }>`, the mockup's `DERIVE` table (30 tokens, in its order; later entries read earlier ones)
  - `rederive(v: Tokens, dark: boolean, changed: string, pinned: ReadonlySet<string>): Tokens`, a copy with every unpinned derived token whose `from` includes `changed` (or a token so recomputed) worked out again, in `DERIVE` order
  - `const TEXT_PAIRS: readonly [string, string][]`, the 14 pairs of `contrast.test.ts`
  - `failingPairs(v: Tokens, bar?: number): { fg: string; bg: string; ratio: number }[]`, `bar` defaults to 4.5
  - `closeColours(v: Tokens): { a: string; b: string; kinds: Cvd[] }[]`, pairs of `teal`, `wait`, `late` closer than `CVD_MIN` for some kind

- [ ] **Step 1: Write the failing tests**

- `mix('#000000', '#FFFFFF', 0)` → `'#000000'`; `t = 1` → `'#FFFFFF'`.
- `DERIVE.brand.f(PALETTES[1].light, false)` → `PALETTES[1].light.teal`; `DERIVE['on-ink'].f(v, d)` → `v.win`.
- `r = rederive(PALETTES[0].light, false, 'teal', new Set())`: `teal-soft`, `col-now`, `brand` and `focus` equal `DERIVE[t].f(r, false)`; `page` and `wait-soft` equal the input's. With `pinned = new Set(['teal-soft'])`, `teal-soft` equals the input's.
- `failingPairs(PALETTES[0].light)` → `[]`; with `'ink-3': '#AAAAAA'` it includes `{ fg: 'ink-3', bg: 'win' }`.
- `closeColours({ ...PALETTES[0].light, late: '#BA3E0C' })` includes `{ a: 'wait', b: 'late' }` with `kinds` containing `'deuteranopia'`; `closeColours(PALETTES[0].light)` → `[]`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/renderer/colour.test.ts`
Expected: FAIL, `mix` not exported.

- [ ] **Step 3: Port `labHex`, `mix`, `rgba` and `DERIVE` from the mockup's editor block; write `rederive`, `failingPairs`, `closeColours`**

The editor block isn't in commit `39bc30e`; take it from branch `palette-design` once it's committed there. If it isn't committed yet, stop and say so.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/renderer/colour.test.ts tests/unit/renderer/contrast.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/colour.ts tests/unit/renderer/colour.test.ts
git commit -m "feat(appearance): colour mixing, derived tokens and the editor's checks"
```

---

### Task 6: The Appearance screen

**Precondition:** `settings-modal` is merged into `main`, and this branch is rebased on it.

**Files:**
- Create: `src/renderer/views/appearance.ts`
- Modify: `src/renderer/router.ts` (`View`, `SETTINGS_KINDS`), `src/renderer/views/settings-modal.ts` (`SCREENS` after Notifications, `SCREEN_ARG.appearance`), `src/renderer/styles.css` (cards, mini window, switch)
- Test: `tests/e2e/appearance.spec.ts`

**Interfaces:**
- Consumes: `PALETTES`, `appearanceOf`, `customPalettes`, `resolvePalette` (Task 2); `failingPairs` (Task 5); `registerView`, `snapshot` (router).
- Produces:
  - `View` gains `{ kind: 'appearance'; edit?: string; from?: string }`. Task 7 draws the editor when `edit` is set; this task draws the screen when it isn't.
  - Card markup: each card is `<label class="pcard"><input type="radio" name="palette" value="{id}">…</label>`, which the tests use.

- [ ] **Step 1: Write the failing e2e tests**

Open the screen with `window.inbox.executeCommand('settings.open', { screen: 'appearance' })`.
- `test('Appearance is listed after Notifications')`: the modal's nav buttons in order include `Notifications`, `Appearance` next to each other.
- `test('mode and palette write their settings and apply')`: click "Dark" → `fakeCalls` has `updateSettings` with `{ appearance: { mode: 'dark' } }`, and `aria-pressed="true"` on "Dark"; click the Paper card → `{ appearance: { palette: 'paper' } }`, its radio checked, `--teal` `#85A1FE` (Paper dark, since Dark was clicked first; `emulateMedia({ colorScheme: null })` before reading).
- `test('ten cards in order, each with its name and character')`: the radios' values equal the ten ids in order, and each card shows the name and character from spec 5.1.
- `test('arrow keys move the choice and keep focus')` (Review Focus 5): focus the checked radio, press ArrowRight twice; `appearance.palette` ends as `slate`, and `document.activeElement` is the `slate` radio after the redraw.
- `test('the mark switch writes markFollowsAccent')`: toggle it → `{ appearance: { markFollowsAccent: true } }`.
- `test('a hand-written custom palette is listed under Your palettes, with Below AA when it fails')`: launch with `customPalettes: { 'custom:night-shift': { name: 'Night shift', basedOn: 'slate', light: { 'ink-3': '#AAAAAA' }, dark: {} } }`; its card shows "Night shift" and "Below AA".

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance.spec.ts`
Expected: the new tests FAIL; there is no Appearance screen.

- [ ] **Step 3: Implement the screen**

Markup and copy per spec 5.8, from the mockup's `appearanceHTML`, `card` and `mini`. The mini window sets its palette's variables inline (`style="--win:…;…"`). Choices call `window.inbox.updateSettings({ appearance: { … } })`. "Duplicate and edit", "Edit", "New palette" and "Import JSON…" navigate to `{ kind: 'appearance', edit: 'new', from: id }`, `{ kind: 'appearance', edit: id }` and `{ kind: 'appearance', edit: 'import' }`; until Task 7, leave them out of the markup. The redraw puts focus back on the control with the same `name`/`value` (or `data-*`) that had it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance.spec.ts tests/e2e/settings-modal.spec.ts tests/e2e/all-settings.spec.ts && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer tests/e2e/appearance.spec.ts
git commit -m "feat(appearance): the Appearance screen in Settings: mode, palette and the logo mark"
```

---

### Task 7: The palette editor (after the user reviews the editor screen)

**Files:**
- Create: `src/renderer/views/appearance-editor.ts`
- Modify: `src/renderer/views/appearance.ts` (the four buttons; draw the editor when `edit` is set), `src/renderer/styles.css`
- Test: `tests/e2e/appearance-editor.spec.ts` (new)

**Interfaces:**
- Consumes: `customId`, `customToPalette`, `PALETTES`, `TOKENS` (Task 2); `DERIVE`, `rederive`, `failingPairs`, `closeColours`, `contrast` (Task 5); the `View` in Task 6.
- Produces:
  - `renderEditor(root: HTMLElement, v: { edit: string; from?: string }): void`
  - `const GROUPS: { name: string; hint: string; base: string[]; derived: string[] }[]`, from the mockup, as spec 5.9 lists them
  - Draft state, kept by palette id (or `'new'`) until saved, reverted or the app quits: `{ name, basedOn, sets: { light: Tokens; dark: Tokens }, pinned: { light: Set<string>; dark: Set<string> }, mode: 'light' | 'dark', saved: string | null }`

- [ ] **Step 1: Write the failing e2e tests**

- `test('duplicate, edit the accent, save and use')`: "Duplicate and edit" on Paper → heading "New palette", name "Paper copy"; set the Accent hex field to `#3355AA` → the preview's `--teal` is `#3355AA` and `teal-soft` is marked auto with a new value; "Save and use" → `updateSettings` with `appearance.palette` `custom:paper-copy` and `customPalettes['custom:paper-copy'].light.teal === '#3355AA'`.
- `test('light and dark are edited separately')`: switch "Editing" to Dark, change `ink`; the saved `light.ink` is unchanged.
- `test('a failing pair warns but saving still works')`: set Quiet text to `#AAAAAA` → "1 text pair below AA" (or more) shows with "You can still save."; Save is enabled and saves.
- `test('the draft survives a Snapshot redraw')` (Review Focus 3): type `#3355A` into the Accent hex field; `patchSnapshot(f.app, { asks: [...] })` with a new open ask; the field still has focus and `#3355A`.
- `test('revert goes back to the saved version')`.
- `test('deleting the palette in use switches to its base')` (Review Focus 4): with `custom:night-shift` (based on `slate`) chosen, "Delete" → "Delete “Night shift”?" → "Delete" → `updateSettings` with `{ appearance: { customPalettes: { 'custom:night-shift': null }, palette: 'slate' } }`.
- `test('Advanced lists every token')`: "Advanced: every token (59)" has 59 rows.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance-editor.spec.ts`
Expected: FAIL, no "Duplicate and edit".

- [ ] **Step 3: Implement the editor**

Layout and copy from the reviewed mockup's `editorHTML`, per spec 5.9. Colour inputs update the draft with `rederive`, then only the swatches, checks, summary and preview are refreshed; inputs aren't rebuilt while one has focus. Hex fields accept `#rgb`/`#rrggbb` and mark anything else `aria-invalid` without changing the draft.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance-editor.spec.ts tests/e2e/appearance.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer tests/e2e/appearance-editor.spec.ts
git commit -m "feat(appearance): the palette editor: duplicate, edit light and dark, live checks and preview"
```

---

### Task 8: Import and export JSON

**Files:**
- Modify: `src/renderer/views/appearance-editor.ts`
- Test: `tests/unit/renderer/palette-json.test.ts`, `tests/e2e/appearance-editor.spec.ts`

**Interfaces:**
- Consumes: `customToPalette`, `TOKENS`, `PALETTES` (Task 2); the draft (Task 7).
- Produces, in `src/renderer/views/appearance-editor.ts`:
  - `exportJson(id: string, c: CustomPalette): string`: `JSON.stringify({ id, ...c }, null, 2)`
  - `importJson(text: string): { palette: CustomPalette; ignored: string[]; skipped: string[] } | { error: string }`

- [ ] **Step 1: Write the failing tests**

Unit:
- `importJson(exportJson(id, c))` gives back `c`'s tokens, with `ignored` and `skipped` empty.
- `{ name: 'Imported palette', basedOn: 'ocean', light: { teal: '#123456', evil: '#000000', ink: 'red;}' } }` → `light.teal` `#123456`, `light.ink` Ocean's, `ignored` `['evil']`, `skipped` `['ink']`, `dark` Ocean's.
- `'not json'` and `'[]'` → `{ error: … }`; text over 256 KB → `{ error: … }`.

E2E:
- `test('export, then import, round-trips')`: "Export JSON" shows the JSON; "Copy" puts it on the clipboard (`f.app.evaluate(({ clipboard }) => clipboard.readText())`); paste it into Import, "Import" → the message names the palette and says "Save to keep it."; the draft is unsaved.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/renderer/palette-json.test.ts`
Expected: FAIL, `importJson` not exported.

- [ ] **Step 3: Implement**

Import accepts one palette object in the export format, from the textarea or a chosen `.json` file (`File.text()`, at most 256 KB). The message, from the mockup: `Imported “{name}”.`, then ` Ignored {n} unknown: {list}.` and ` Skipped {n} invalid: {list}.` when non-empty, then ` Save to keep it.`

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/renderer && npm run build && npx playwright test --project=e2e tests/e2e/appearance-editor.spec.ts`
Expected: PASS.

- [ ] **Step 5: Run everything**

Run: `npm run typecheck && npm test && npm run build && npm run test:e2e`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/renderer tests/unit/renderer/palette-json.test.ts tests/e2e/appearance-editor.spec.ts
git commit -m "feat(appearance): import and export custom palettes as JSON"
```
