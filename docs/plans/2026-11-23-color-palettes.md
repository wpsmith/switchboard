# Colour Palettes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ten built-in colour palettes, each light and dark, a mode (Light, Dark, Match system), and a palette editor for custom palettes, chosen in Settings → Appearance and applied live to the window and the notification panels with no flash at launch.

**Architecture:**
- `src/shared/appearance.ts` holds the palette data and turns `settings.appearance` into one CSS string (`:root:root{…}` plus a `prefers-color-scheme: dark` block).
- Main sets `nativeTheme.themeSource` from the mode and pushes the CSS to every window. Each preload fetches the CSS with `sendSync` and inserts it with `webFrame.insertCSS` before the page parses, then swaps it when main pushes a new one.
- The renderer adds the Appearance screen to the settings modal, and the palette editor under it.

**Tech Stack:** Electron, TypeScript, Vitest, Playwright against FakeCore. No new dependencies.

**Spec:** `docs/specs/2026-11-23-color-palettes-design.md` ("the spec"). The mockup is `docs/designs/color-palettes.html` on branch `palette-design`, commit `2dc637a`. Its `PALETTES` constant is the data. Its colour-maths block, `DERIVE`, `GROUPS`, `LABELS`, `ROWPAIRS`, `editorHTML`, `importText` and `editorAct` are the algorithms and copy to port. Read them with `git show 2dc637a:docs/designs/color-palettes.html`. Where the mockup and the spec differ, the spec wins.

## Execution: waves of parallel subagents

Each task gets one implementer subagent and then one reviewer subagent. The reviewer checks the task against this plan and the spec, and the next wave doesn't start until every task in the current wave has passed review and is merged. Tasks in the same wave touch disjoint files and run in parallel.

- Each task runs on its own branch, `palette-t<N>`, in its own worktree, `.worktrees/palette-t<N>`, branched from `main` at the start of its wave.
- Each task merges into `main` through `integrator-queue`.
- Every task leaves `main` shippable: until the Appearance screen lands, palettes can only be set in `settings.json`.

| Wave | Task | Depends on | Files it touches (C = creates) |
|---|---|---|---|
| 1 | 1. Palette data, styles.css, contrast | — | `src/shared/appearance.ts` (C), `src/renderer/colour.ts` (C), `src/renderer/styles.css`, `tests/unit/appearance.test.ts` (C), `tests/unit/renderer/contrast.test.ts` |
| 2 | 2. Settings, resolve, CSS | 1 | `src/shared/types.ts`, `src/shared/defaults.ts`, `src/main/config/schema.ts`, `src/renderer/views/all-settings.ts`, `src/shared/appearance.ts`, `tests/unit/appearance.test.ts`, `tests/unit/config/schema.test.ts` |
| 2 | 3. Colour maths | 1 | `src/renderer/colour.ts`, `tests/unit/renderer/colour.test.ts` (C) |
| 3 | 4. Main and preloads | 2 | `src/main/appearance.ts` (C), `src/main/index.ts`, `src/preload/index.ts`, `src/preload/panel.ts`, `tests/e2e/app.ts`, `tests/e2e/appearance.spec.ts` (C), `docs/specs/2026-11-19-agent-inbox-design.md` |
| 3 | 5. Import and export functions | 2, 3 | `src/renderer/palette-json.ts` (C), `tests/unit/renderer/palette-json.test.ts` (C) |
| 4 | 6. Dock icon | 4 | `src/renderer/dock-icon.ts` (C), `src/renderer/main.ts`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/main/appearance.ts`, `tests/unit/renderer/dock-icon.test.ts` (C) |
| 4 | 7. Appearance screen | 2, 4, **`settings-modal` merged** | `src/renderer/router.ts`, `src/renderer/views/settings-modal.ts`, `src/renderer/views/appearance.ts` (C), `src/renderer/styles.css`, `tests/e2e/appearance-screen.spec.ts` (C) |
| 5 | 8. Palette editor | 3, 5, 7 | `src/renderer/views/appearance-editor.ts` (C), `src/renderer/views/appearance.ts`, `src/renderer/styles.css`, `tests/e2e/appearance-editor.spec.ts` (C) |

**The `settings-modal` dependency:** Task 7 adds a screen to the settings modal that another agent is building on branch `settings-modal` (`SCREENS` and `SCREEN_ARG` in `src/renderer/views/settings-modal.ts`, `SETTINGS_KINDS` in `src/renderer/router.ts`). Task 7 starts only once `git log main` shows `settings-modal` merged. Until then, Task 6 runs alone in wave 4 and Task 7 waits. Don't build or copy a modal.

## Global Constraints

- No new runtime or dev dependencies.
- Commit messages are plain, with no Co-Authored-By or AI attribution.
- Preloads import nothing from `src/shared`, and their channel names are spelled out: a sandboxed preload can't load a shared chunk (see `src/preload/panel.ts`).
- `styles.css` uses only palette variables, and `contrast.test.ts` fails on literal colours. Mini windows and the editor preview set their variables inline from palette data.
- Palette ids, names, characters and token values are verbatim from spec 5.1 and the mockup's `PALETTES`. UI copy is verbatim from spec 5.8 and 5.9.
- **Settings** (spec 5.2), category `Appearance`:

  | Key | Type | Default |
  |---|---|---|
  | `appearance.palette` | `string` | `"switchboard"` |
  | `appearance.mode` | `enum` `["system", "light", "dark"]` | `"system"` |
  | `appearance.markFollowsAccent` | `boolean` | `true` |
  | `appearance.customPalettes` | `list` (new type) | `[]` |

- Bars: 4.5:1 for text pairs, 7:1 for `contrast`. Colour-blind separation 0.06 for typical vision, protanopia and deuteranopia; 0.04 for tritanopia.
- Switching never reloads a page. Main sets `nativeTheme.themeSource` only when `appearance.mode` changes, so `tests/e2e/theme.spec.ts` keeps passing unchanged (it sets `themeSource` from the test as a stand-in for macOS).
- Fixture palette names: "Night shift", "Paper copy", "Imported palette". No personal names.
- Tests: Vitest units (`npm test`) and Playwright e2e against FakeCore (`npm run build && npx playwright test --project=e2e <file>`). There's no external service to put in a container, so there are no Testcontainers tests.
- Playwright forces a light colour scheme on each page. An e2e test that checks dark mode through `nativeTheme` first calls `page.emulateMedia({ colorScheme: null })` on that page.

## Review Focus

1. **A custom palette value that tries to leave its declaration** (`red;} body{display:none`, `url(…)`, `expression(…)`, a `;` inside `rgba()`): the CSS may contain only validated values, with the base palette's value used instead. Test in Task 2.
2. **A hand-edited `settings.json` with an unknown palette id, a `customPalettes` that isn't a list, or an entry with a bad or repeated id**: the app launches in Switchboard (or the first entry with that id), with no crash and no blank page. Tests in Task 2 and Task 4.
3. **A Snapshot redraw while the editor is open** (a new ask arrives): the draft, the focused hex field and its half-typed value survive. Test in Task 8.
4. **Deleting the palette in use**, from the editor or a card: the app switches to the palette it was based on, never to an id that doesn't resolve; the card's Delete asks first. Tests in Task 7 and Task 8.
5. **Choosing a palette with the arrow keys**: focus stays on the newly chosen card after the Snapshot redraw, so the next arrow press keeps going. Test in Task 7.

---

### Task 1: The palette data, styles.css, and contrast over every palette (wave 1)

**Files:**
- Create: `src/shared/appearance.ts` (data only), `src/renderer/colour.ts` (contrast and colour-blind separation only)
- Modify: `src/renderer/styles.css` (`:root` at `:9-28`, `.mark` rules at `:62-65`, `.ntf .ic` at `:431`)
- Test: `tests/unit/appearance.test.ts`, `tests/unit/renderer/contrast.test.ts`

**Interfaces:**
- Produces, in `src/shared/appearance.ts`:
  - `type Tokens = Record<string, string>` (token name without `--` → CSS colour)
  - `interface Palette { id: string; name: string; character: string; light: Tokens; dark: Tokens }`
  - `const PALETTES: readonly Palette[]`, the ten in spec 5.1 order
  - `const TOKENS: readonly string[]`, the 59 names in `PALETTES[0].light` key order
- Produces, in `src/renderer/colour.ts`:
  - `contrast(a: string, b: string): number`, the WCAG ratio of two `#rgb`/`#rrggbb` colours
  - `type Cvd = 'protanopia' | 'deuteranopia' | 'tritanopia'`
  - `const CVD_MIN: Record<Cvd | 'typical', number>` = `{ typical: 0.06, protanopia: 0.06, deuteranopia: 0.06, tritanopia: 0.04 }`
  - `cvdGap(v: Pick<Tokens, 'teal' | 'wait' | 'late'>, kind: Cvd | 'typical'): number`, the smallest OKLab distance among the three pairs as `kind` sees them
  - `dE(a: string, b: string, kind: Cvd | 'typical'): number`, the distance for one pair

- [ ] **Step 1: Write the failing tests**

In `tests/unit/appearance.test.ts`:
```ts
test('ten palettes, in order, each mode holding exactly the 59 tokens', () => {
  expect(PALETTES.map((p) => p.id)).toEqual(['switchboard', 'paper', 'slate', 'contrast', 'solar', 'forest', 'dusk', 'graphite', 'rose', 'ocean']);
  expect(TOKENS).toHaveLength(59);
  for (const p of PALETTES) for (const m of ['light', 'dark'] as const) expect(Object.keys(p[m]).sort()).toEqual([...TOKENS].sort());
});
```
In `tests/unit/renderer/contrast.test.ts`, keeping its own `luminance` and `contrast` and the existing tests:
- Add `['teal', 'teal-soft']` to `PAIRS`, making 14.
- `test('styles.css :root is palette 1, light and dark')`: for each `t` in `TOKENS`, `light[t] === PALETTES[0].light[t]` and `dark[t] === PALETTES[0].dark[t]`.
- `describe.each` over every palette and mode, `test.each(PAIRS)('--%s on --%s meets the bar')`: `contrast(v[fg], v[bg]) >= (p.id === 'contrast' ? 7 : 4.5)`.
- `test.each(PALETTES)('%s keeps accent, waiting and late apart')`: for each mode and each kind, `cvdGap(p[m], kind) >= CVD_MIN[kind]`.
- `test("today's light waiting and late collide for deuteranopia")`: `cvdGap({ teal: '#0E7C74', wait: '#996102', late: '#BA3E0C' }, 'deuteranopia') < 0.01`.
- `test('the mark and the panel tile use the mark tokens')`: `CSS` matches `/\.mark \.cable \{ stroke: var\(--mark-accent\)/`, `/\.mark \.plug \{ fill: var\(--mark-accent\)/`, `/\.mark \.wait \{ fill: var\(--mark-dot\)/` and `/\.ntf \.ic \{[^}]*background: var\(--brand-tile\)/`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/appearance.test.ts tests/unit/renderer/contrast.test.ts`
Expected: FAIL, `src/shared/appearance` and `src/renderer/colour` not found.

- [ ] **Step 3: Create `src/shared/appearance.ts`**

Copy the mockup's `const PALETTES = [` block verbatim, typed as `Palette[]`, with each token map kept as a one-line JSON object.

- [ ] **Step 4: Create `src/renderer/colour.ts`**

Port the mockup's colour maths, the block under `/* ---- colour maths`: `lin`, `gam`, `rgb`, `lum`, `ratio` (as `contrast`), `oklab`, the Machado `CVD` matrices, `sim`, `dE` and `sep` (as `cvdGap`). Expand `#rgb` before parsing.

- [ ] **Step 5: Update `styles.css`**

- Light `--late: #AB2C39`, `--late-line: #F6C9C2`, `--teal-soft: #E6F7F5` (spec 5.1). Update the header comment's `--late` value to match.
- Add to `:root`: `--mark-accent: var(--teal); --mark-dot: var(--mark-wait); --brand-tile: var(--brand);`.
- `.mark .cable` and `.mark .plug` use `--mark-accent`, `.mark .wait` uses `--mark-dot`, and `.ntf .ic` uses `--brand-tile`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/appearance.test.ts tests/unit/renderer/contrast.test.ts && npm run build && npx playwright test --project=e2e tests/e2e/theme.spec.ts`
Expected: PASS. Every palette was checked against these bars while the spec was written, so a failure here means the copy differs from the mockup.

- [ ] **Step 7: Commit**

```bash
git add src/shared/appearance.ts src/renderer/colour.ts src/renderer/styles.css tests/unit/appearance.test.ts tests/unit/renderer/contrast.test.ts
git commit -m "feat(appearance): ten palettes, light and dark; palette 1 contrast and colour-blind fixes"
```

---

### Task 2: Settings, resolving a palette, and its CSS (wave 2)

**Files:**
- Modify: `src/shared/types.ts` (`Settings`), `src/shared/defaults.ts`, `src/main/config/schema.ts` (`SettingSpec.type`, `fits`, `expected`, `BUILTIN_SETTINGS`), `src/renderer/views/all-settings.ts` (`editor` and `rowHtml`: `list` drawn like `map`), `src/shared/appearance.ts`
- Test: `tests/unit/appearance.test.ts`, `tests/unit/config/schema.test.ts`

**Interfaces:**
- Consumes: `PALETTES`, `TOKENS`, `Palette`, `Tokens` (Task 1).
- Produces, in `src/shared/types.ts`:
  - `interface CustomPalette { id: string; name: string; basedOn: string; light: Record<string, string>; dark: Record<string, string>; overrides: { light: string[]; dark: string[] } }`
  - `Settings.appearance: { palette: string; mode: 'system' | 'light' | 'dark'; markFollowsAccent: boolean; customPalettes: CustomPalette[] }`
  - `SettingSpec['type']` gains `'list'`
- Produces, in `src/shared/appearance.ts`:
  - `appearanceOf(s: { appearance?: Partial<Settings['appearance']> }): Settings['appearance']`, defaults for missing fields (old fixtures have no `appearance`)
  - `isColour(token: string, v: unknown): v is string`
  - `normColour(v: string): string`, a hex value as uppercase `#RRGGBB`, anything else trimmed
  - `customToPalette(c: unknown): Palette | null`
  - `customPalettes(a: Settings['appearance']): Palette[]`, the valid entries in list order, the first of any repeated id
  - `resolvePalette(a: Settings['appearance']): Palette`
  - `paletteCss(p: Palette, markFollowsAccent: boolean): string`
  - `customId(name: string, taken: Iterable<string>): string`

- [ ] **Step 1: Write the failing tests**

In `tests/unit/appearance.test.ts`:
- `appearanceOf({})` → `{ palette: 'switchboard', mode: 'system', markFollowsAccent: true, customPalettes: [] }`. `appearanceOf({ appearance: { customPalettes: {} as never } })` has `customPalettes: []`.
- `resolvePalette`: `palette: 'nope'` → `PALETTES[0]`; `'paper'` → `PALETTES[1]`; a custom id that's in the list → that palette; a custom id that isn't → `PALETTES[0]`.
- `customToPalette({ id: 'custom:night-shift', name: 'Night shift', basedOn: 'slate', light: { teal: '#abc' }, dark: {} })`: `light.teal === '#AABBCC'`, `light.page === PALETTES[2].light.page`, `dark` equals `PALETTES[2].dark`, `character === 'Your palette, based on Slate.'`.
- An unknown `basedOn` takes its gaps from Switchboard. A 60-character name is cut to 40. A token `evil` is dropped.
- `customToPalette` of `{ id: 'paper', … }`, `{ id: 'custom:Bad Id', … }`, `null` and `'str'` → `null`.
- `customPalettes` with two entries sharing `custom:a` returns one, the first.
- **Review Focus 1:** `test.each(['red;} body{display:none', 'url(x)', 'expression(1)', '#12345', 'rgba(0,0,0,.2); x:y', 'rgb(1,2,3)', 42])('%s for teal falls back to the base')`: `light.teal === PALETTES[0].light.teal`, and `paletteCss(p, false)` contains none of `display:none`, `url(`, `expression(` or `x:y`. `rgb()` is rejected for `teal` because its palette 1 value is hex.
- `hover: 'rgba(1,2,3,.5)'` is accepted; `hover: 'rgba(1,2,3,.5);}'` falls back.
- `paletteCss(PALETTES[0], false)` starts with `':root:root{--page:#DCE1E6;'` and contains `'@media (prefers-color-scheme: dark){:root:root{--page:#0D1014;'`.
- `paletteCss(PALETTES[1], false)`: the light block contains `--mark-accent:#0E7C74;--mark-dot:#C48509;--brand-tile:#009999` and the dark block `--mark-accent:#3DBDB0;--mark-dot:#F2B84B;--brand-tile:#009999`.
- `paletteCss(PALETTES[1], true)` contains `--mark-accent:var(--teal);--mark-dot:var(--mark-wait);--brand-tile:var(--brand)` in both blocks.
- `customId('Night shift', [])` → `'custom:night-shift'`; with `['custom:night-shift']` taken → `'custom:night-shift-2'`; `customId('!!!', [])` → `'custom:palette'`; a 60-character name gives a slug of at most 40 characters.

In `tests/unit/config/schema.test.ts`:
- `test('the appearance settings are in the schema')`: the four ids, with the types and defaults in Global Constraints.
- `test('a list setting takes an array and warns on anything else')`: `fromFlat({ 'appearance.customPalettes': {} }, BUILTIN_SETTINGS)` warns `"appearance.customPalettes" should be a list; the default is used.`, and an array is kept.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/appearance.test.ts tests/unit/config/schema.test.ts`
Expected: FAIL, `appearanceOf` is not exported and the schema ids are missing.

- [ ] **Step 3: Add the settings and the `list` type**

- `CustomPalette` and `Settings.appearance` go in `types.ts`.
- In `DEFAULT_SETTINGS`: `appearance: { palette: 'switchboard', mode: 'system', markFollowsAccent: true, customPalettes: [] }`.
- In `schema.ts`: `fits` takes `Array.isArray(v)` for `'list'`, and `expected` gives `'a list'`. In `all-settings.ts`, `'list'` is drawn as read-only JSON with no Reset, like `'map'`.
- Four `spec(…)` lines with these descriptions:
  - palette: `"The colour palette: switchboard, paper, slate, contrast, solar, forest, dusk, graphite, rose, ocean, or a custom palette's id."`
  - mode: `'Light, dark, or match the macOS appearance.'`
  - markFollowsAccent: `"The logo mark in the title bar, the Dock and notification panels takes the palette's accent."`
  - customPalettes: `'Palettes made in Settings → Appearance.'`

- [ ] **Step 4: Implement the functions in `src/shared/appearance.ts`**

- `isColour`: if `PALETTES[0].light[token]` starts with `#`, only `/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i`; otherwise that or `/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/`. The value is trimmed before the test.
- `customToPalette`: `c` must be a non-null object whose `id` matches `/^custom:[a-z0-9-]{1,40}$/`. The base is `PALETTES.find((p) => p.id === c.basedOn) ?? PALETTES[0]`. Each mode is `TOKENS` mapped to `normColour` of the custom value if `isColour`, else to the base's value. `name` is `String(c.name ?? '')`, trimmed, at most 40 characters, `'Untitled palette'` if empty.
- `paletteCss`: one `--name:value;` per token in `TOKENS` order, then the three mark tokens (spec 5.7), with no spaces; the light block first, then the dark block inside the media query.
- `customId`: the mockup's `slug`, cut to 40 characters, then `-2`, `-3`… until it isn't in `taken`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/unit && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/shared src/main/config/schema.ts src/renderer/views/all-settings.ts tests/unit/appearance.test.ts tests/unit/config/schema.test.ts
git commit -m "feat(appearance): appearance settings, palette resolving and its CSS, with checked custom values"
```

---

### Task 3: Colour maths for the editor (wave 2)

**Files:**
- Modify: `src/renderer/colour.ts`
- Test: `tests/unit/renderer/colour.test.ts`

**Interfaces:**
- Consumes: `contrast`, `dE`, `CVD_MIN`, `Cvd` (Task 1); `Tokens`, `PALETTES` (Task 1).
- Produces:
  - `mix(a: string, b: string, t: number): string`, an OKLab mix as uppercase `#RRGGBB`
  - `const DERIVE: Record<string, { from: string[]; f: (v: Tokens, dark: boolean) => string }>`, the mockup's `DERIVE` table: 30 tokens, in its order, where later entries read earlier ones
  - `setToken(v: Tokens, pinned: Set<string>, dark: boolean, token: string, value: string): void`, the mockup's `setTok`. It sets `token`, pins it if it's derived, and recomputes every unpinned derived token that depends on it, directly or through another recomputed one, in `DERIVE` order. It mutates `v` and `pinned`.
  - `const TEXT_PAIRS: readonly [string, string][]`, the mockup's `ALL_PAIRS`: the 14 pairs of `contrast.test.ts`
  - `failingPairs(v: Tokens, bar?: number): { fg: string; bg: string; ratio: number }[]`, where `bar` defaults to 4.5
  - `closeColours(v: Tokens): { a: 'teal' | 'wait'; b: 'wait' | 'late'; kinds: (Cvd | 'typical')[] }[]`: the pairs among `teal`, `wait` and `late` closer than `CVD_MIN` for at least one kind

- [ ] **Step 1: Write the failing tests**

- `mix('#000000', '#FFFFFF', 0)` → `'#000000'`; with `t = 1` → `'#FFFFFF'`.
- `Object.keys(DERIVE)` has length 30. `DERIVE.brand.f(PALETTES[1].light, false)` is `PALETTES[1].light.teal`. `DERIVE['on-ink'].f(v, d)` is `v.win`.
- `setToken(v = {...PALETTES[0].light}, pinned = new Set(), false, 'teal', '#3355AA')`: `teal-soft`, `col-now`, `brand` and `focus` each equal `DERIVE[t].f(v, false)`, while `page` and `wait-soft` keep their input values. With `pinned` holding `teal-soft`, `teal-soft` keeps its input value. Setting `teal-soft` directly adds it to `pinned`.
- `failingPairs(PALETTES[0].light)` → `[]`. With `'ink-3': '#AAAAAA'`, it includes `{ fg: 'ink-3', bg: 'win' }`.
- `closeColours({ ...PALETTES[0].light, late: '#BA3E0C' })` includes `{ a: 'wait', b: 'late' }`, whose `kinds` contain `'deuteranopia'`. `closeColours(PALETTES[0].light)` → `[]`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/renderer/colour.test.ts`
Expected: FAIL, `mix` is not exported.

- [ ] **Step 3: Port the mockup's `labHex`, `mix`, `rgba`, `DERIVE` and `setTok`, then write `failingPairs` and `closeColours`**

`DERIVE` entries in the mockup are `[deps, fn]`; here they are `{ from, f }`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/renderer`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/colour.ts tests/unit/renderer/colour.test.ts
git commit -m "feat(appearance): colour mixing, derived tokens and the editor's checks"
```

---

### Task 4: Applying it: launch without flash, live switching, panels (wave 3)

**Files:**
- Create: `src/main/appearance.ts`, `tests/e2e/appearance.spec.ts`
- Modify:
  - `src/main/index.ts`: `windowBackground` at `:66-69`, and the `whenReady` chain at `:505-517`
  - `src/preload/index.ts` and `src/preload/panel.ts`
  - `tests/e2e/app.ts`: add `launchWithAppearance`
  - `docs/specs/2026-11-19-agent-inbox-design.md` section 6.11: add one sentence pointing to the palettes spec

**Interfaces:**
- Consumes: `appearanceOf`, `resolvePalette`, `paletteCss` (Task 2); `CoreApi.getSnapshot` and `CoreApi.onSnapshot`.
- Produces, in `src/main/appearance.ts`:
  - `const APPEARANCE_CHANNEL = 'appearance:css'`. `sendSync` on it returns the current CSS, and main pushes new CSS on it.
  - `startAppearance(api: CoreApi, mainWindow: () => BrowserWindow | null): Promise<void>`. It registers the channel's `ipcMain.on` handler (`e.returnValue` is the current CSS, or `''` before the first resolve), applies the first Snapshot's settings, and subscribes to later Snapshots.
  - `windowBackground(): string`: the resolved palette's `win` for `nativeTheme.shouldUseDarkColors`
- Produces, in `tests/e2e/app.ts`:
  - `launchWithAppearance(a: Partial<Settings['appearance']>): Promise<FakeApp>`. It writes a temp copy of `FIXTURE` with `settings.appearance = a`, then calls `launchFake`.

- [ ] **Step 1: Write the failing e2e tests**

Read colours with `getComputedStyle(document.documentElement).getPropertyValue('--win').trim()`. `bgOfMain` works as in `theme.spec.ts`.
- `test('launches in the chosen palette and mode, background first')`: `launchWithAppearance({ palette: 'paper', mode: 'dark' })`. `bgOfMain()` matches `/^#261f19$/i`. After `emulateMedia({ colorScheme: null })`, `--win` is `#261F19` and `matchMedia('(prefers-color-scheme: dark)').matches` is true.
- `test('an unknown palette, and customPalettes that is not a list, launch in Switchboard')` (Review Focus 2): `launchWithAppearance({ palette: 'nope', customPalettes: {} as never })`. Under the forced light scheme, `--teal` is `#0E7C74`.
- `test('palette and mode switch live, without a reload')`: set `window.__same = true`, then `emulateMedia({ colorScheme: null })`.
  - `window.inbox.updateSettings({ appearance: { palette: 'forest', mode: 'light' } })`: poll `--teal` until it is `#00663E`.
  - Then `mode: 'dark'`: `--teal` is `#4CB483` and `bgOfMain()` matches `/^#162019$/i`.
  - Then `mode: 'system'`: `nativeTheme.themeSource` is `'system'` (read with `f.app.evaluate`).
  - `__same` is still true.
- `test('panels follow: an open one switches, a new one opens in the new palette')`:
  - Notify as in `theme.spec.ts`, then call `emulateMedia({ colorScheme: null })` on the panel.
  - Set `{ palette: 'rose', mode: 'dark' }`: poll the panel's `--win` until it is `#271A1F`.
  - Dismiss the panel and notify again. After `emulateMedia({ colorScheme: null })`, the new panel's first read of `--win` is `#271A1F`.
- `test('the mark follows the accent, and stays teal when switched off')`: `launchWithAppearance({ palette: 'dusk', mode: 'light', markFollowsAccent: false })`. `.bar .mark .cable` stroke is `rgb(14, 124, 116)`. Then `markFollowsAccent: true` → `rgb(124, 83, 175)`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance.spec.ts`
Expected: FAIL: the background is `#181b20` or `#ffffff`, and `--teal` stays palette 1's.

- [ ] **Step 3: Implement `src/main/appearance.ts`**

On each apply, run `appearanceOf(settings)`, then `resolvePalette`, then `paletteCss`.
- If `mode` differs from the last mode applied, set `nativeTheme.themeSource = mode`.
- If the CSS differs from the last CSS, send it on `APPEARANCE_CHANNEL` to every `BrowserWindow`'s `webContents` that isn't destroyed, and set the main window's background to `windowBackground()`.

- [ ] **Step 4: Wire it in `src/main/index.ts`**

Replace the local `windowBackground` with the import; the `nativeTheme.on('updated')` handler stays. Call `await startAppearance(api, () => mainWindow)` after `registerReviewIpc(api)` and before `startTray` and `showWindow`.

- [ ] **Step 5: Add the same lines to both preloads, before anything else in the file**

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
If `insertCSS` throws at preload time, or doesn't apply before the first paint, stop and report it. Don't move it to `DOMContentLoaded`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance.spec.ts tests/e2e/theme.spec.ts tests/e2e/panels.spec.ts`
Expected: PASS, with `theme.spec.ts` unchanged.

- [ ] **Step 7: Commit**

```bash
git add src/main/appearance.ts src/main/index.ts src/preload tests/e2e/app.ts tests/e2e/appearance.spec.ts docs/specs/2026-11-19-agent-inbox-design.md
git commit -m "feat(appearance): palette and mode applied before first paint, live in the window and panels"
```

---

### Task 5: Import and export functions (wave 3)

**Files:**
- Create: `src/renderer/palette-json.ts`, `tests/unit/renderer/palette-json.test.ts`

**Interfaces:**
- Consumes: `PALETTES`, `TOKENS`, `isColour`, `normColour` (Task 2); `CustomPalette` (Task 2); `DERIVE` (Task 3).
- Produces:
  - `interface Imported { id: string | null; name: string; basedOn: string; light: Tokens; dark: Tokens; overrides: { light: string[]; dark: string[] }; ignored: string[]; skipped: string[] }`. `id` is the matching saved palette's id, or `null`. `skipped` entries read `"{mode} {token as given}"`.
  - `importJson(text: string, saved: readonly CustomPalette[]): Imported | { error: string }`
  - `importMessage(i: Imported): string`
  - `exportJson(c: CustomPalette): string`, which is `JSON.stringify(c, null, 2)`
  - `const IMPORT_MAX = 256 * 1024`

- [ ] **Step 1: Write the failing tests**

- `importJson(exportJson(c), [])` returns `c`'s name, `basedOn`, tokens and overrides with `id: null`. With `saved = [c]`, it returns `id: c.id`.
- `importJson(JSON.stringify({ name: 'Imported palette', basedOn: 'ocean', light: { '--teal': '#123456', evil: '#000000', ink: 'red;}' }, overrides: { light: ['teal-soft', 'ink'] } }), [])`:
  - `light.teal` is `#123456`, and `light.ink` is Ocean's.
  - `ignored` is `['evil']` and `skipped` is `['light ink']`.
  - `dark` equals Ocean's, and `overrides.light` is `['teal-soft']`.
- An array, and `{ "appearance.customPalettes": [x] }`, both import `x`.
- `'not json'` returns `{ error }` starting `"That isn't valid JSON: "`. `'{}'` returns `{ error: 'No palette found: expected an object with "light" and/or "dark" token sets.' }`.
- Text longer than `IMPORT_MAX` returns `{ error }`.
- A missing name becomes `'Imported palette'`, and a 60-character name is cut to 40.
- `importMessage`: `'Imported “Imported palette”. Ignored 1 unknown: evil. Skipped 1 invalid: light ink. Save to keep it.'`, and `'Imported “X”. Save to keep it.'` when nothing was ignored or skipped.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/renderer/palette-json.test.ts`
Expected: FAIL, the module isn't found.

- [ ] **Step 3: Implement per spec 5.9's import rules**

Port the mockup's `importText`, with `basedOn` resolved against the built-in palettes only.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/renderer/palette-json.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/palette-json.ts tests/unit/renderer/palette-json.test.ts
git commit -m "feat(appearance): import and export custom palettes as JSON"
```

---

### Task 6: The Dock icon follows the accent (wave 4)

**Files:**
- Create: `src/renderer/dock-icon.ts`, `tests/unit/renderer/dock-icon.test.ts`
- Modify:
  - `src/renderer/main.ts` (`take`)
  - `src/preload/index.ts` (`api.setDockIcon`)
  - `src/shared/ipc.ts` (`InboxApi.setDockIcon`)
  - `src/main/appearance.ts` (the handler)

**Interfaces:**
- Consumes: `appearanceOf`, `resolvePalette`, `PALETTES` (Task 2); `startAppearance`'s `mainWindow` getter (Task 4).
- Produces:
  - `dockIconSvg(svg: string, light: string, dark: string): string`: `build/icon.svg` with every `#0E7C74` replaced by `light` and every `#3DBDB0` by `dark`, case-insensitively
  - `dockIconKey(prev: string | null, a: Settings['appearance'], p: Palette): string | null`: the `"light|dark"` teals to draw, or `null` when there's nothing to do
  - `syncDockIcon(s: Settings): void`, called from `take` on every Snapshot
  - `InboxApi.setDockIcon(pngDataUrl: string): Promise<void>` on channel `'app:setDockIcon'`, handled in `src/main/appearance.ts`

- [ ] **Step 1: Write the failing tests**

- `dockIconSvg(svg, '#7C53AF', '#BD8AF8')` leaves no `#0E7C74` or `#3DBDB0`, and contains each new colour as many times as the old one appeared.
- `dockIconKey(null, on, switchboard)` → `null`, because the icon is already the bundle icon. `dockIconKey(null, off, dusk)` → `null` too.
- `dockIconKey(null, on, dusk)` → `'#7C53AF|#BD8AF8'`. Called again with that `prev`, it returns `null`.
- `dockIconKey('#7C53AF|#BD8AF8', off, dusk)` → `'#0E7C74|#3DBDB0'`, back to Switchboard.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/unit/renderer/dock-icon.test.ts`
Expected: FAIL, the module isn't found.

- [ ] **Step 3: Implement**

- `syncDockIcon` draws `dockIconSvg` of `build/icon.svg?raw` onto a 1024 × 1024 canvas through an `Image` with a `data:image/svg+xml` URL, then calls `window.inbox.setDockIcon(canvas.toDataURL('image/png'))`.
- Main's handler ignores the call unless all of these hold: the sender is the main window, the argument is a string starting `data:image/png;base64,` of at most 8 000 000 characters, and the run isn't `BACKGROUND`. Otherwise it calls `app.dock?.setIcon(nativeImage.createFromDataURL(url))`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/unit/renderer/dock-icon.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/dock-icon.ts src/renderer/main.ts src/preload/index.ts src/shared/ipc.ts src/main/appearance.ts tests/unit/renderer/dock-icon.test.ts
git commit -m "feat(appearance): the Dock icon takes the accent while the app runs"
```

---

### Task 7: The Appearance screen (wave 4; needs `settings-modal` merged)

**Precondition:** `git log main` shows branch `settings-modal` merged. If it isn't, stop and report that; don't start.

**Files:**
- Create: `src/renderer/views/appearance.ts`, `tests/e2e/appearance-screen.spec.ts`
- Modify:
  - `src/renderer/router.ts` (`View`, `SETTINGS_KINDS`)
  - `src/renderer/views/settings-modal.ts` (`SCREENS`, after Notifications; `SCREEN_ARG.appearance`)
  - `src/renderer/styles.css` (cards, mini window, switch)

**Interfaces:**
- Consumes: `PALETTES`, `appearanceOf`, `customPalettes`, `resolvePalette` (Task 2); `launchWithAppearance` (Task 4); `registerView` and `snapshot` (router).
- Produces:
  - `View` gains `{ kind: 'appearance'; edit?: 'new' | 'import' | string; from?: string }`. This task draws the screen when `edit` is unset; Task 8 draws the editor when it's set.
  - `renderAppearance(root: HTMLElement, v: View & { kind: 'appearance' }): void`, which Task 8 extends
  - Card markup: each card is `<label class="pcard"><input type="radio" name="palette" value="{id}">…</label>`. Under each card are buttons `[data-act="dup"|"edit"|"delete-card"][data-from="{id}"]`, and below the cards are `[data-act="new"]` and `[data-act="new-import"]`.

- [ ] **Step 1: Write the failing e2e tests**

Open the screen with `window.inbox.executeCommand('settings.open', { screen: 'appearance' })`.
- `test('Appearance is listed after Notifications')`: in the modal's nav, `Appearance` is the button right after `Notifications`.
- `test('mode and palette write their settings and apply')`:
  - Click "Dark": `fakeCalls` includes `updateSettings` with `{ appearance: { mode: 'dark' } }`, and "Dark" has `aria-pressed="true"`.
  - Click the Paper card: `fakeCalls` includes `{ appearance: { palette: 'paper' } }` and Paper's radio is checked. After `emulateMedia({ colorScheme: null })`, `--teal` is `#85A1FE` (Paper dark).
- `test('ten cards in order, with names, characters and Duplicate and edit')`: the radios' values are the ten ids in order. Each card shows its name and character from spec 5.1, and has "Duplicate and edit" under it.
- `test('arrow keys move the choice and keep focus')` (Review Focus 5): focus the checked radio and press ArrowRight twice. `appearance.palette` ends as `slate`, and `document.activeElement` is the `slate` radio after the redraw.
- `test('the mark switch writes markFollowsAccent')`: the switch starts on; toggling it writes `{ appearance: { markFollowsAccent: false } }`.
- `test('custom palettes are listed under Your palettes, and Delete asks first')` (Review Focus 4):
  - Launch with `{ palette: 'custom:night-shift', customPalettes: [{ id: 'custom:night-shift', name: 'Night shift', basedOn: 'slate', light: {}, dark: {}, overrides: { light: [], dark: [] } }] }`. The card shows "Night shift", with "Edit" and "Delete" under it.
  - Click "Delete": "Delete “Night shift”?" appears, and nothing has been written yet.
  - Click "Keep": still nothing is written.
  - Click "Delete", then "Delete": `updateSettings` is called with `{ appearance: { customPalettes: [], palette: 'slate' } }`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance-screen.spec.ts`
Expected: FAIL; there's no Appearance screen yet.

- [ ] **Step 3: Implement the screen**

- Markup and copy follow spec 5.8, taken from the mockup's `appearanceHTML`, `card`, `mini` and `MARK`. Each mini window sets its palette's variables inline (`style="--win:…;…"`), in the mode in effect.
- Choices call `window.inbox.updateSettings({ appearance: { … } })`.
- The buttons navigate as follows (Task 8 draws the editor these open):
  - "Duplicate and edit" → `{ kind: 'appearance', edit: 'new', from: id }`
  - "New palette" → `{ kind: 'appearance', edit: 'new', from: <palette in use> }`
  - "Edit" → `{ kind: 'appearance', edit: id }`
  - "Import JSON…" → `{ kind: 'appearance', edit: 'import' }`
- After a redraw, focus goes back to the control with the same `name`/`value` or `data-act`/`data-from` that had it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance-screen.spec.ts tests/e2e/settings-modal.spec.ts tests/e2e/all-settings.spec.ts && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/renderer tests/e2e/appearance-screen.spec.ts
git commit -m "feat(appearance): the Appearance screen in Settings: mode, palettes and the logo mark"
```

---

### Task 8: The palette editor (wave 5)

**Files:**
- Create: `src/renderer/views/appearance-editor.ts`, `tests/e2e/appearance-editor.spec.ts`
- Modify: `src/renderer/views/appearance.ts` (draw the editor when `edit` is set), `src/renderer/styles.css`

**Interfaces:**
- Consumes: `customId`, `customToPalette`, `customPalettes`, `isColour`, `normColour`, `PALETTES`, `TOKENS` (Task 2); `DERIVE`, `setToken`, `TEXT_PAIRS`, `failingPairs`, `closeColours`, `contrast` (Task 3); `importJson`, `importMessage`, `exportJson`, `IMPORT_MAX` (Task 5); the `View` and `renderAppearance` (Task 7).
- Produces:
  - `renderEditor(root: HTMLElement, v: { edit: string; from?: string }): void`
  - `GROUPS`, `LABELS` and `ROWPAIRS`, copied from the mockup as spec 5.9 lists them
  - The draft lives in module state while the editor is open and is dropped on Back or close: `{ id: string | null; name; basedOn; sets: { light: Tokens; dark: Tokens }; pinned: { light: Set<string>; dark: Set<string> }; mode: 'light' | 'dark'; view: 'home' | 'thread'; start: string; saved: string | null; io: 'export' | 'import' | null; msg: string; confirm: boolean }`

- [ ] **Step 1: Write the failing e2e tests**

- `test('duplicate, edit the accent, save and use')`:
  - Click "Duplicate and edit" on Paper. The heading is "New palette", the name is "Paper copy", and the page shows "Based on Paper".
  - Type `#3355AA` into the Accent hex field. The preview's `--teal` is `#3355AA`, and the `teal-soft` row still says "auto" but with a new value.
  - Click "Save and use". `updateSettings` is called with `appearance.palette` `'custom:paper-copy'` and a `customPalettes` list holding an entry with `id: 'custom:paper-copy'` and `light.teal: '#3355AA'`. The message reads "Saved. It is the palette in use now." and the button now reads "Save".
- `test('light and dark are edited separately')`: switch "Editing" to Dark and change `ink`. The saved `light.ink` is unchanged.
- `test('a failing pair warns, and saving still works')`: set Quiet text to `#AAAAAA`. A warning "… below AA" appears with "You can still save.", Save stays enabled, and saving works.
- `test('too close warns')`: set Waiting to the Accent's value. "Too close" appears.
- `test('the draft survives a Snapshot redraw')` (Review Focus 3): type `#3355A` into the Accent hex field, then call `patchSnapshot(f.app, { asks: [...] })` with a new open ask. The field still has focus and still holds `#3355A`.
- `test('override and back to auto')`: click "Override" on `teal-soft`, set it, then change Accent: `teal-soft` keeps its set value. Click "Back to auto": the value is recomputed.
- `test('revert')`: change a colour and click "Revert". The message reads "Back to where you started." and Revert is disabled.
- `test('deleting the palette in use from the editor')` (Review Focus 4): with `custom:night-shift` (based on `slate`) in use, click "Edit", then "Delete". "Delete “Night shift”?" appears; click "Delete". `updateSettings` is called with `{ appearance: { customPalettes: [], palette: 'slate' } }`, and the Appearance screen shows.
- `test('Advanced lists every token')`: "Advanced: every token (59)" has 59 rows.
- `test('export and import')`:
  - Click "Export JSON". The read-only box parses to the draft's entry, and the link has `download="paper-copy.json"`.
  - Click "Import JSON", paste `{"name":"Imported palette","basedOn":"ocean","light":{"teal":"#123456"}}` and click "Import". The message reads "Imported “Imported palette”. Save to keep it.", nothing has been written, and the preview's `--teal` is `#123456`.
- `test('Import JSON… from the Appearance screen opens a new palette with the import box')`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance-editor.spec.ts`
Expected: FAIL: the buttons navigate, but no editor is drawn.

- [ ] **Step 3: Implement the editor**

- Layout and copy follow spec 5.9, taken from the mockup's `editorHTML`, `subRow`, `baseRow`, `inputs`, `summary`, `ccChip`, `previewWin` and `editorAct`.
- On input, update the draft with `setToken`. Refresh only the swatches, values, chips, summary and preview, as the mockup's `updEditor` does. Never rebuild the inputs while the editor is open, including on a Snapshot redraw.
- Save writes the whole list: the saved entries with this one added or replaced, along with `palette: id`.
- Delete writes the list without the entry. If the deleted palette was in use, it also writes `palette: basedOn`, or `'switchboard'` if `basedOn` isn't a built-in.
- The file chooser reads `File.text()` only if the file is `size <= IMPORT_MAX`.
- Check by hand once that "Download {slug}.json" opens a save dialog in the built app. If it doesn't, report it; the e2e test checks only the link.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run build && npx playwright test --project=e2e tests/e2e/appearance-editor.spec.ts tests/e2e/appearance-screen.spec.ts`
Expected: PASS.

- [ ] **Step 5: Run everything**

Run: `npm run typecheck && npm test && npm run build && npm run test:e2e`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/renderer tests/e2e/appearance-editor.spec.ts
git commit -m "feat(appearance): the palette editor: duplicate, edit light and dark, live checks, preview, import and export"
```
