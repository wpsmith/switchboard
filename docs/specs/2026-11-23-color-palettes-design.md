# Switchboard: colour palettes, light and dark, and custom palettes — design

Date: 2026-11-23. The ten palettes and the Appearance screen were approved by the first user 2026-11-23 in Lavish ("design approved"). The custom palette editor (section 5.9) is **pending the user's review of the editor screen**. Builds on the main design (`2026-11-19-agent-inbox-design.md`, "the main spec", section 6.11 light and dark) and the settings modal being built on branch `settings-modal`.

Mockup: `docs/designs/color-palettes.html` on branch `palette-design` (commit `39bc30e`). Its `PALETTES` constant is the palette data, token for token. Where this document and the mockup disagree, this document wins.

The user's words: "New feature: create 10 different design palettes for a user to choose between, all with a light and dark experience." "Show lavish design screens for the color palettes." "Also, add a settings screen for someone to create their own palette." On the mockup: "design approved".

## 1. Why

Switchboard has one palette, in a light and a dark version that follow macOS (main spec 6.11). Some people want warmer pages for long reads, some want higher contrast, some just want the app to look like theirs. Ten tuned palettes cover most of that; a palette editor covers the rest.

## 2. Goals, non-goals, anti-goals

**Goals**
- Ten built-in palettes, each with a light and a dark version, chosen in Settings → Appearance.
- A mode: Light, Dark or Match system. Match system is today's behaviour and the default.
- The choice applies everywhere the app draws: the main window, the Settings modal, and the floating notification panels.
- Switching is live: no reload, no lost state, no flicker.
- No flash of the wrong palette at launch, in the window or a panel.
- Every built-in palette meets WCAG AA (4.5:1) for its text pairs in both modes; High contrast meets 7:1.
- Waiting (amber) and over an hour (red) stay apart from the accent and from each other, including for red-green colour blindness.
- People can make their own palette: duplicate one, edit light and dark, see contrast checks and a preview live, save it, and share it as JSON.

**Non-goals (for now)**
- A palette per machine, per window or per agent (mockup question 9: one app-wide choice).
- A "Fix contrast" button in the editor (question 7: not in the first version).
- Recolouring Monaco (the Claude settings editor keeps its own light and dark themes; it follows the mode) or the review web view (a Lavish page with its own styles).
- Recolouring the app's bundle icon in Finder and Launchpad. The Dock icon follows only while the app runs (5.7).

**Anti-goals: failure even if it works**
- A palette where waiting and late, or late and the accent, look the same.
- A panel that pops up in the old palette after a switch, or in light while the window is dark.
- A white frame at launch before a dark palette paints.
- A custom palette value that escapes its CSS declaration (a value like `red;} body{display:none` or `url(…)`) because it went into a stylesheet unchecked.
- An edit in progress in the palette editor lost because a Snapshot redrew the screen.

## 3. Constraints and facts found

- **Colour today** (`src/renderer/styles.css` lines 9–48): every colour is a custom property on `:root`, 59 colour tokens plus `--ui` and `--mono`; a `@media (prefers-color-scheme: dark)` block overrides 53 of them. `tests/unit/renderer/contrast.test.ts` reads the file, checks 13 text pairs at 4.5:1 in both modes, and fails on any literal colour outside the variable definitions.
- **The mockup's `PALETTES`** holds all 59 tokens for light and dark in each palette. Palette 1 is today's values with three light-mode fixes (5.1). Checked while writing this spec: every palette passes the 13 pairs plus `--teal` on `--teal-soft` at its bar, both modes.
- **Mode today**: `nativeTheme.themeSource` stays `'system'` (`src/main/index.ts:67`). `windowBackground()` picks `#181B20` or `#FFFFFF` before the page paints. Monaco reads `prefers-color-scheme` (`src/renderer/claude/monaco.ts:45`). `tests/e2e/theme.spec.ts` stands in for a system change by setting `nativeTheme.themeSource` from the test.
- **The main window shows at once** (`show: !BACKGROUND`, no `ready-to-show` wait), so the palette must be in the page before its first paint, not after the first Snapshot.
- **Panels** are their own `BrowserWindow`s with their own sandboxed preload (`src/preload/panel.ts`); a sandboxed preload can't share a chunk with the other preload, so the two can't import a common module (comment in `panel.ts`).
- **Both pages' CSP** allow `style-src 'self' 'unsafe-inline'`.
- **Settings**: `settings.json` at `~/Library/Application Support/Switchboard/User/settings.json`, flat dotted keys declared in `BUILTIN_SETTINGS` (`src/main/config/schema.ts`), with types `boolean | string | number | enum | map`. A value of the wrong type is a warning and the default is used. `SettingsStore.update` writes only changed keys and removes a key equal to its default. Core and FakeCore apply a patch with `deepMerge`, where a `null` inside a map is kept as `null`.
- **The settings modal** (branch `settings-modal`, not merged yet): `SCREENS` and `SCREEN_ARG` in `src/renderer/views/settings-modal.ts`, `SETTINGS_KINDS` in `src/renderer/router.ts`. A screen is an ordinary registered view drawn in the modal's pane, redrawn on every Snapshot.
- `src/renderer/views/palette.ts` is the **command palette**. Colour palette code uses the word "appearance" in file names to stay clear of it.

## 4. Approaches considered

**Getting the palette into a page before it paints**
1. *Renderer sets variables after the first Snapshot.* Simple, but the Snapshot arrives after first paint: a flash on every launch and every new panel. Rejected.
2. *A generated stylesheet per palette, swapped with a `<link>`.* No flash only if the link is in the HTML at load, which main can't vary per launch without rewriting files; and custom palettes would need files written. Rejected.
3. **Main builds the palette's CSS; each preload fetches it synchronously and inserts it with `webFrame.insertCSS` before the page parses, then swaps it on a push.** One code path for the window and the panels, works for custom palettes, no flash. Chosen.

**Mode**
- **`nativeTheme.themeSource` set from `appearance.mode`.** Every window's `prefers-color-scheme` follows, so the existing `@media` block, Monaco and native controls all follow with no renderer code. Chosen.
- A `data-mode` attribute on `<html>`: every page, Monaco and native widgets would each need wiring. Rejected.

## 5. Design

### 5.1 The palettes

| # | id | Name | Character (card subtitle, verbatim) |
|---|---|---|---|
| 1 | `switchboard` | Switchboard | The default: cool grey with the patch-cable teal. |
| 2 | `paper` | Paper | Warm cream pages and fountain-pen indigo; easy on the eyes for long reads. |
| 3 | `slate` | Slate | Blue-grey polar night with frosted, quiet accents. |
| 4 | `contrast` | High contrast | Black on white and white on black; heavier lines, AAA text. |
| 5 | `solar` | Solar | Sunbaked parchment by day, deep teal-navy by night, violet accent. |
| 6 | `forest` | Forest | Sage greys and pine green; late turns crimson so it never reads as green. |
| 7 | `dusk` | Dusk | Lavender greys and a plum night sky, orchid accent. |
| 8 | `graphite` | Graphite | Pencil-grey, no hue at all; colour only where it means something. |
| 9 | `rose` | Rose | Blush paper and raspberry; late stays brick-red so the two never blur. |
| 10 | `ocean` | Ocean | Sea-glass blues by day, deep navy by night, a bright azure accent. |

- **Data**: each palette's `light` and `dark` token maps are copied verbatim from the mockup's `PALETTES` (commit `39bc30e`), 59 tokens each, token names without the `--`.
- **Palette 1 fixes** (question 5, accepted): light `--late` `#BA3E0C` → `#AB2C39`, light `--late-line` `#F6C9B0` → `#F6C9C2` (today's light waiting and late are 0.002 apart in OKLab for deuteranopia), light `--teal-soft` `#E1F2F0` → `#E6F7F5` (teal on it is 4.37:1 today, 4.6:1 after). Dark is unchanged. These land in `styles.css` too.
- **Shared by all palettes** as the mockup has them: traffic lights, `--scrim`/`--on-scrim`, shadows, the black/white alpha overlays; `--folder` stays blue.
- **Bars**: 4.5:1 for every palette's text pairs; 7:1 for `contrast`. Colour-blind separation between `teal`, `wait` and `late` (Machado 2009, severity 1, OKLab distance): at least 0.06 for protanopia and deuteranopia, 0.04 for tritanopia.
- Keep all ten (question 4).

### 5.2 Settings

| Key | Type | Values | Default |
|---|---|---|---|
| `appearance.palette` | string | a built-in id, or a custom palette's id | `"switchboard"` |
| `appearance.mode` | enum | `"system"`, `"light"`, `"dark"` | `"system"` |
| `appearance.markFollowsAccent` | boolean | | `false` (question 2) |
| `appearance.customPalettes` | map | id → custom palette (5.10) | `{}` |

- Category `Appearance`, so All settings lists them too.
- An unknown or deleted palette id falls back to `switchboard`. It isn't a warning: a hand-typed id that matches nothing just shows Switchboard selected.
- One app-wide choice (question 9).

### 5.3 How a palette is applied

1. Main resolves the palette (built-in, or custom with its gaps filled from the palette it's based on) and builds one CSS string:
   `:root:root{--page:…;…;--mark-accent:…;--mark-dot:…;--brand-tile:…}@media (prefers-color-scheme: dark){:root:root{…the dark tokens…}}`.
   `:root:root` outranks `styles.css`'s `:root` in either block, whatever the insertion order.
2. Main sets `nativeTheme.themeSource` to `appearance.mode`, only when the mode setting changes (so `theme.spec.ts`'s stand-in for a system change still works).
3. The window's `backgroundColor` is the resolved palette's `win` for the mode in effect, at creation and on every palette or appearance change.
4. `styles.css` keeps palette 1 as its `:root` values: the fallback, and what the contrast test reads. A unit test keeps them equal to `PALETTES[0]`.

### 5.4 No flash at launch

- Main resolves the appearance from the first Snapshot before it creates the window.
- Each preload, first thing, calls `ipcRenderer.sendSync('appearance:css')` and `webFrame.insertCSS` with the answer, before any of the page parses. Main answers that channel from module load (an empty string until the first resolve), so a preload never blocks.
- The window's `backgroundColor` is already the palette's `win` (5.3).

### 5.5 Live switching

On every Snapshot, main rebuilds the CSS. If it changed, main sends it on `appearance:css` to every open `BrowserWindow` (the main window and each panel). Each preload removes its inserted CSS and inserts the new one. Nothing reloads; views don't redraw for it.

### 5.6 Notification panels

They follow the palette and the mode (question 1, accepted), by the same preload code as the window. A panel opened after a switch gets the new CSS from its own `sendSync`.

### 5.7 Logo mark follows the accent

- New tokens in `styles.css` `:root`: `--mark-accent: var(--teal); --mark-dot: var(--mark-wait); --brand-tile: var(--brand)`. `.mark .cable` and `.mark .plug` use `--mark-accent`, `.mark .wait` uses `--mark-dot`, `.ntf .ic` uses `--brand-tile`.
- Main's CSS sets them per mode: **on** → `var(--teal)`, `var(--mark-wait)`, `var(--brand)`; **off** → palette 1's `teal`, `mark-wait` and `brand` for that mode, so the mark stays Switchboard teal in every palette.
- **The Dock icon** while the app runs: with the switch on, the renderer draws `build/icon.svg` with its two cable teals (`#3DBDB0`, `#0E7C74`) replaced by the palette's dark and light `teal`, and hands main a PNG for `app.dock.setIcon`. Turning the switch off draws it with palette 1's teals, which is the bundle icon. With the switch off from launch, nothing is drawn. Not in test runs (no Dock).

### 5.8 The Appearance screen

A screen in the settings modal, listed after Notifications: `{ kind: 'appearance' }`, label "Appearance", `settings.open` screen argument `appearance`. Copy, verbatim from the mockup:

- Heading "Appearance".
- **Mode**, hint "Match system follows the macOS appearance, live, as the app does today." Three buttons: "Light", "Dark", "Match system".
- **Palette**, hint "Every palette has a light and a dark version, and keeps waiting (amber) and over an hour (red) apart from the accent." Ten cards in a radio group labelled "Palette": a mini window in the palette and the mode in effect, the name with a check when chosen, six swatches (`win`, `side`, `ink`, `teal`, `wait`, `late`). Under each, "Duplicate and edit" (5.9).
- **Your palettes**, hint "Palettes you make. They are saved in settings.json, and can be exported and imported as JSON." Custom cards (in the same radio group) with "Edit" under each, and "Below AA" on a card whose palette fails a text pair in either mode (question 6). Then a "New palette" card, "Starts as a copy of {current palette's name}", with "Import JSON…" under it.
- **Logo mark follows the accent**, a switch, hint "On: the patch-cable mark in the title bar, the Dock icon's badge tile and the notification panel's tile take the palette's accent. Off: they stay Switchboard teal in every palette." Beside it, the mark drawn both ways, labelled "On" and "Off".
- Each choice writes at once through `updateSettings({ appearance: { … } })`; there's no Save on this screen.
- The cards are native radio inputs, so arrow keys move the choice.

### 5.9 The palette editor — pending the user's review of the editor screen

The editor is its own screen under Appearance: `{ kind: 'appearance', edit: id, from?: id }`. The mockup's editor (being added to `docs/designs/color-palettes.html` by another agent) gives the layout and copy; until the user has reviewed it, this section is the direction, not a contract.

- **Open**: "Duplicate and edit" on a built-in (a copy named "{name} copy"), "New palette" (a copy of the current palette), "Edit" on a custom one. Heading "New palette" or "Edit palette", with "‹ Appearance" to go back.
- **Name** (required, at most 40 characters), "Based on {name}".
- **Light and dark separately**: an "Editing" switch, Light | Dark, hint "Light and dark are separate sets; edit each."
- **Grouped by meaning**: six groups, each with its base colours (a native colour input and a hex field) and the AA checks for the pairs each base takes part in, shown beside it:
  - Background & surfaces: `page`, `win`, `side`, `card`, `field`.
  - Text: `ink`, `ink-2`, `ink-3`.
  - Accent: `teal`, `on-teal`.
  - Waiting: `wait`.
  - Over an hour: `late`.
  - Focus & lines: `line`.
- **Derived tokens** are listed under their group, marked "auto". Changing a base recomputes the auto tokens it feeds, using the mockup's `DERIVE` formulas (OKLab mixes). Overriding one pins it, and "auto" puts it back. A duplicate keeps the original's tuned values until a base they come from changes (question 8).
- **Advanced**: "Advanced: every token (59)", every token, including the shared overlays and shadows.
- **Checks warn, never block** (question 6): a summary of text pairs below AA (4.5:1) in the mode being edited, a note when the other mode has any, and "Too close" when accent, waiting and late fall under the colour-blind bars of 5.1. Saving is always allowed.
- **Live preview**: a scaled window in the draft palette and the mode being edited, with Home feed and Open thread views. Only the preview changes while editing; the app changes on save.
- **Save** ("Save and use" for a new palette): writes the palette to `appearance.customPalettes`; a new one also becomes `appearance.palette`. **Revert** goes back to the saved version, or to where editing started. **Delete** (custom only) asks inline, "Delete “{name}”?" with Delete and Keep. Deleting the chosen palette chooses the one it was based on, or Switchboard.
- **Drafts survive redraws.** Each Snapshot redraws the screen; the draft lives in the view's module state, and only the parts that follow the colours are updated, never the inputs (a native colour picker would close). Leaving the editor keeps the draft in memory until it's saved or reverted, or the app quits; opening the same palette again resumes it.
- **Export JSON** shows the palette as JSON in a read-only box with a "Copy" button. **Import JSON** takes pasted text or a chosen `.json` file (at most 256 KB) in the export format. Tokens it leaves out come from the palette it's based on, unknown tokens are ignored, invalid values are skipped, and the message says how many of each. An import opens in the editor as unsaved.

### 5.10 Custom palettes in settings.json

```jsonc
"appearance.palette": "custom:night-shift",
"appearance.customPalettes": {
  "custom:night-shift": {
    "name": "Night shift",
    "basedOn": "slate",
    "light": { "page": "#D4DDEA", "teal": "#39718F", … },
    "dark":  { "page": "#18202D", "teal": "#69B2CE", … },
    "overrides": { "light": ["teal-soft"], "dark": [] }
  }
}
```

- **Ids**: `custom:` plus a slug of the name (`a-z`, `0-9`, `-`, at most 40 characters, `palette` if empty), with `-2`, `-3`… on a clash. An entry whose key doesn't match `^custom:[a-z0-9-]{1,40}$` is ignored.
- **The same token names** as the built-ins, without `--`. The editor saves all 59 per mode; a hand-written entry may leave tokens out, and they come from `basedOn` (or Switchboard if that isn't a built-in).
- **Validation, where values enter CSS** (`customToPalette`, used by main for the CSS and by the renderer for cards): a token whose palette 1 value is a hex colour accepts only `#rgb` or `#rrggbb`; the overlay tokens also accept `rgb(…)`/`rgba(…)` made of numbers only. Anything else falls back to the base palette's value. Unknown tokens are dropped. The name is at most 40 characters and is always escaped where it's drawn. An entry that isn't an object is ignored.
- **Deleting** writes the entry as `null`; `SettingsStore.update` drops `null` entries from a map before writing, so `settings.json` never keeps them.
- The editor's export is this entry plus its `id`.

### 5.11 Code layout

| File | What it holds |
|---|---|
| `src/shared/appearance.ts` | `TOKENS`, `PALETTES`, `appearanceOf`, `isColour`, `customToPalette`, `resolvePalette`, `paletteCss`, `customId`. Imported by main and the renderer, never by a preload. |
| `src/main/appearance.ts` | Main's side: the `appearance:css` channel, `applyAppearance`, `windowBackground`. |
| `src/preload/index.ts`, `src/preload/panel.ts` | The same five lines each: insert at load, swap on push. |
| `src/renderer/views/appearance.ts` | The Appearance screen and its mini window. |
| `src/renderer/colour.ts` | WCAG contrast, OKLab mix, `DERIVE`, colour-blind separation. Editor and card checks. |
| `src/renderer/views/appearance-editor.ts` | The editor, drawn by the appearance view when `edit` is set. |
| `src/renderer/dock-icon.ts` | Draws the Dock icon in the accent. |

### 5.12 Order of work

1. Palette data and `styles.css` (the palette 1 fixes, mark tokens), contrast tests over every palette.
2. Settings keys, resolve, CSS, validation.
3. Main and preloads: launch without flash, live switching, panels.
4. Dock icon.
5. The Appearance screen (needs `settings-modal` merged).
6. Colour maths.
7. The editor, then import and export (after the user reviews the editor screen).

## 6. Testing

- **Unit (Vitest)**:
  - `contrast.test.ts` extended: every palette, both modes, the 13 existing pairs plus `teal` on `teal-soft`, at 4.5:1 (7:1 for `contrast`); colour-blind separation at the bars in 5.1; `styles.css` `:root` and dark block equal `PALETTES[0]`; light deuteranopia separation of today's old `wait`/`late` is under 0.06 (why the fix).
  - `appearance.test.ts`: resolving, fallbacks, validation (every injection shape in 5.10), CSS shape, mark tokens on and off, ids.
  - `settings-store.test.ts`: `null` map entries dropped on write.
  - `colour.test.ts`: contrast, mix endpoints, derive, the editor's checks.
- **E2E (Playwright, FakeCore)**, `tests/e2e/appearance.spec.ts`: launch with a fixture palette and dark mode, and the window background and first computed colours are that palette's; switch palette and mode live with no reload; a panel opened after a switch is in the new palette and mode; the Appearance screen's controls write the settings; the mark follows the accent when on and stays teal when off. The editor's e2e lands with the editor.
- `theme.spec.ts` keeps passing unchanged.

## 7. Decided by the first user

- Ten palettes, each light and dark, chosen in a new Appearance screen; the mockup approved as shown.
- The mockup's recommended answers, accepted with the approval: panels follow palette and mode; logo mark follows the accent off by default; keep all ten; palette 1's three fixes; one app-wide choice in `settings.json`.
- A settings screen to create your own palette (asked for; its screen is pending review).

## 8. The builder's calls (for the first user to review)

1. **`appearance.customPalettes` is a map keyed by id**, not the array the editor mockup proposes. The settings schema already has maps (`hosts`, `cli.aliases`), ids can't clash, and save and delete are one-key patches. The JSON per palette is otherwise the mockup's.
2. **Export is Copy, not a file download.** A download link in an Electron window needs a save dialog wired up in main; the JSON in `settings.json` and on the clipboard covers sharing.
3. **Unsaved editor drafts are kept in memory** when you leave the editor, rather than lost or prompted about.
4. **The Dock icon follows only while the app runs**; Finder, Launchpad and the Dock before launch show the bundle icon.
5. The mockup's "Saved to settings.json: …" footer under the Appearance screen is left out; it explained the mockup.

## 9. Left to the builder

- The mini window and card markup and CSS, ported from the mockup (`mini()`, `.pcard`, `.mini …`), with every colour a palette variable.
- How the redraw keeps focus on the control that was used.
