# Switchboard: colour palettes, light and dark, and custom palettes — design

Date: 2026-11-23. The ten palettes and the Appearance screen were approved by the first user 2026-11-23 in Lavish ("design approved"), and the palette editor with them ("Consider palette designer approved when the latest design completes"). Builds on the main design (`2026-11-19-agent-inbox-design.md`, "the main spec", section 6.11 light and dark) and the settings modal being built on branch `settings-modal`.

Mockup: `docs/designs/color-palettes.html` on branch `palette-design` (commit `2dc637a`). Its `PALETTES` constant is the palette data, token for token; its editor code (`DERIVE`, `GROUPS`, `LABELS`, `ROWPAIRS`, `editorHTML`, `importText`, `editorAct`) is the editor's behaviour and copy. Where this document and the mockup disagree, this document wins.

The user's words: "New feature: create 10 different design palettes for a user to choose between, all with a light and dark experience." "Show lavish design screens for the color palettes." "Also, add a settings screen for someone to create their own palette." On the mockup: "design approved". Then: "Consider palette designer approved when the latest design completes."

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
- A "Below AA" note on palette cards (question 6 offers it as optional; the approved cards don't have it).
- Recolouring the app's bundle icon in Finder and Launchpad. The Dock icon follows only while the app runs (5.7).

**Anti-goals: failure even if it works**
- A palette where waiting and late, or late and the accent, look the same.
- A panel that pops up in the old palette after a switch, or in light while the window is dark.
- A white frame at launch before a dark palette paints.
- A custom palette value that escapes its CSS declaration (a value like `red;} body{display:none` or `url(…)`) because it went into a stylesheet unchecked.
- An edit in progress in the palette editor lost because a Snapshot redrew the screen.

## 3. Constraints and facts found

- **Colour today** (`src/renderer/styles.css` lines 9–48): every colour is a custom property on `:root`, 59 colour tokens plus `--ui` and `--mono`; a `@media (prefers-color-scheme: dark)` block overrides 53 of them. `tests/unit/renderer/contrast.test.ts` reads the file, checks 13 text pairs at 4.5:1 in both modes, and fails on any literal colour outside the variable definitions.
- **The mockup's `PALETTES`** (the same in `39bc30e` and `2dc637a`) holds all 59 tokens for light and dark in each palette. Palette 1 is today's values with three light-mode fixes (5.1). Checked while writing this spec: every palette passes the 13 pairs plus `--teal` on `--teal-soft` at its bar, both modes.
- **Mode today**: `nativeTheme.themeSource` stays `'system'` (`src/main/index.ts:67`). `windowBackground()` picks `#181B20` or `#FFFFFF` before the page paints. Monaco reads `prefers-color-scheme` (`src/renderer/claude/monaco.ts:45`). `tests/e2e/theme.spec.ts` stands in for a system change by setting `nativeTheme.themeSource` from the test.
- **The main window shows at once** (`show: !BACKGROUND`, no `ready-to-show` wait), so the palette must be in the page before its first paint, not after the first Snapshot.
- **Panels** are their own `BrowserWindow`s with their own sandboxed preload (`src/preload/panel.ts`); a sandboxed preload can't share a chunk with the other preload, so the two can't import a common module (comment in `panel.ts`).
- **Both pages' CSP** allow `style-src 'self' 'unsafe-inline'`.
- **Settings**: `settings.json` at `~/Library/Application Support/Switchboard/User/settings.json`, flat dotted keys declared in `BUILTIN_SETTINGS` (`src/main/config/schema.ts`), with types `boolean | string | number | enum | map`; there's no list type yet. A value of the wrong type is a warning and the default is used. `SettingsStore.update` writes only changed keys and removes a key equal to its default. Core and FakeCore apply a patch with `deepMerge`, which replaces an array whole. All settings (`src/renderer/views/all-settings.ts`) shows a `map` as read-only JSON with no Reset.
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
- **Bars**: 4.5:1 for every palette's text pairs; 7:1 for `contrast`. Colour-blind separation between `teal`, `wait` and `late` (Machado 2009, severity 1, OKLab distance): at least 0.06 for typical vision, protanopia and deuteranopia, 0.04 for tritanopia.
- Keep all ten (question 4).

### 5.2 Settings

| Key | Type | Values | Default |
|---|---|---|---|
| `appearance.palette` | string | a built-in id, or a custom palette's id | `"switchboard"` |
| `appearance.mode` | enum | `"system"`, `"light"`, `"dark"` | `"system"` |
| `appearance.markFollowsAccent` | boolean | | `true` (question 2, the user's call in review) |
| `appearance.customPalettes` | list | custom palettes (5.10) | `[]` |

- Category `Appearance`, so All settings lists them too. `list` is a new setting type: it fits any array, and All settings shows it as read-only JSON with no Reset, as it does a `map`.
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
- Main's CSS sets them per mode: **on** (the default) → `var(--teal)`, `var(--mark-wait)`, `var(--brand)`; **off** → palette 1's `teal`, `mark-wait` and `brand` for that mode, so the mark stays Switchboard teal in every palette.
- **The Dock icon** while the app runs: with the switch on, the renderer draws `build/icon.svg` with its two cable teals (`#3DBDB0`, `#0E7C74`) replaced by the palette's dark and light `teal`, and hands main a PNG for `app.dock.setIcon`. Turning the switch off draws it with palette 1's teals, which is the bundle icon. Nothing is drawn while the icon would still look like the bundle icon (Switchboard in use, or the switch off, since launch). Not in test runs (no Dock).

### 5.8 The Appearance screen

A screen in the settings modal, listed after Notifications: `{ kind: 'appearance' }`, label "Appearance", `settings.open` screen argument `appearance`. Copy, verbatim from the mockup:

- Heading "Appearance".
- **Mode**, hint "Match system follows the macOS appearance, live, as the app does today." Three buttons: "Light", "Dark", "Match system".
- **Palette**, hint "Every palette has a light and a dark version, and keeps waiting (amber) and over an hour (red) apart from the accent." Ten cards in a radio group labelled "Palette": a mini window in the palette and the mode in effect, the name with a check when chosen, six swatches (`win`, `side`, `ink`, `teal`, `wait`, `late`). Under each, "Duplicate and edit" (5.9).
- **Your palettes**, hint "Palettes you make or import; add as many as you like. Yours can be edited and deleted; the ten built-in ones can only be duplicated." Custom cards (radios in the same group) with "Edit" and "Delete" under each. Then a "New palette" card, "Starts as a copy of {current palette's name}", with "Import JSON…" under it.
- **Logo mark follows the accent**, a switch, hint "On: the patch-cable mark in the title bar, the Dock icon's badge tile and the notification panel's tile take the palette's accent. Off: they stay Switchboard teal in every palette." Beside it, the mark drawn both ways, labelled "On" and "Off".
- Each choice writes at once through `updateSettings({ appearance: { … } })`; there's no Save on this screen.
- The cards are native radio inputs, so arrow keys move the choice.

### 5.9 The palette editor

Its own screen under Appearance: `{ kind: 'appearance', edit: … }`, with a live preview beside the controls. Layout and copy from the mockup's `editorHTML` (commit `2dc637a`).

**Opening it**
- "Duplicate and edit" under a built-in card, and "New palette" (a copy of the palette in use), open a **new** palette: named "{name} copy", based on the palette copied (a copy of a custom palette is based on what that one was based on), with the copy's tokens and overrides.
- "Edit" under a custom card opens that palette as it was saved.
- "Import JSON…" opens a new palette with the Import box open, named "Imported palette".
- The header: "‹ Appearance" (back), "/", then "New palette" or "Edit palette", and a close button. Back and close discard unsaved changes, as the mockup does.

**The top**
- "Name", a text field (at most 40 characters), then "Based on {name}". Save is disabled while the name is blank.
- "Editing", a Light | Dark switch, hint "Light and dark are separate sets; edit each." It starts on the mode in effect.

**The colours, grouped by meaning** (the mockup's `GROUPS`, `LABELS`):

| Group | Hint | Base colours | Worked out from them |
|---|---|---|---|
| Background & surfaces | The page, window, sidebar, cards and fields. Fills and tints follow them. | page, win, side, card, field | bar-2, fill, fill-2, fill-3, rv-page, col, conn, todo-bg, field-off, mark-jack, panel |
| Text | Three strengths of text. Code blocks and idle dots follow. | ink, ink-2, ink-3 | on-ink, code-bg, code-ink, idle, off-ring, send-off |
| Accent | Buttons, links, the selection, running dots. | teal, on-teal | teal-soft, col-now, brand |
| Waiting | Waiting on you: amber-ish, and clearly apart from the accent. | wait | wait-soft, wait-line, mark-wait |
| Over an hour | An ask waiting more than an hour, and failures: red-ish, apart from waiting. | late | late-soft, late-line, failed-bg |
| Focus & lines | Dividers, field borders and the keyboard focus ring. | line | divider, field-line, dash, focus |

- Each base row: a native colour input, a hex field, the label (Page, Window, Sidebar & title bar, Cards, Fields & chips, Text, Secondary text, Quiet text, Accent, Text on accent, Waiting, Over an hour, Lines) with its `--token`, and an AA chip for each pair the base takes part in (the mockup's `ROWPAIRS`): "{fg} on {bg} {ratio} ✓ AA" or "✗ below AA".
- Under the base rows, "Worked out from these (auto unless you override)": each derived token with its swatch, value, "auto" (titled "Worked out from {from}"), and "Override". An overridden one has inputs and "Back to auto", which recomputes it.
- **Re-deriving**: setting a token recomputes every derived token that isn't overridden and depends on it, directly or through another recomputed one, in `DERIVE` order (the mockup's `setTok`). Setting a derived token's value overrides it. A duplicate keeps the original's tuned values until a base they come from changes (question 8).
- Hex tokens take `#rgb` or `#rrggbb` (normalised to `#RRGGBB`); the overlay tokens (palette 1 value not hex) also take `rgb(…)`/`rgba(…)` and have a wide text field and no colour input. A value that doesn't fit is marked invalid and changes nothing.
- **Advanced**: a `<details>`, "Advanced: every token (59)", hint "Everything the app declares, including the shared overlays and shadows. Rows marked auto follow their base colour." Every token in `TOKENS` order: base tokens with inputs, the rest as their auto/override rows.

**Checks: warn, never block** (question 6), above the groups:
- "✓ All 14 text pairs pass AA (4.5:1) in {mode}." or "{n} text pair(s) below AA" with each pair and ratio, then "You can still save."
- "{Dark|Light} has {n} below AA", "Switch to it to see where.", when the other mode fails any.
- "Too close": "{A} and {B} may look alike with {typical vision, protanopia, …}. Waiting and late still differ by label and clock, and you can still save." for any of accent/waiting, accent/late, waiting/late under 0.06 (0.04 for tritanopia) for typical vision or a kind of colour blindness. Names: "the accent", "waiting", "over an hour".
- No "Fix contrast" button (question 7).

**Live preview**: "Live preview, {mode}", with a "Home feed" | "Open thread" switch. A scaled mock window (title bar, sidebar, and the home feed or a thread, with the mockup's sample content) drawn in the draft's tokens for the mode being edited. Only the preview follows the draft; the app changes on save.

**The footer**
- "Save and use" until the palette is saved, then "Save". Saving writes it to `appearance.customPalettes` and makes it `appearance.palette`; the message reads "Saved. It is the palette in use now."
- "Revert", enabled when there are unsaved changes: back to the saved version ("Back to the saved version.") or, never saved, to where editing started ("Back to where you started.").
- "Delete" (saved custom palettes only) asks inline: "Delete “{name}”?", "Delete", "Keep". Deleting returns to Appearance; if it was the palette in use, the one it was based on is chosen, or Switchboard.
- "Export JSON" toggles a box: hint "The palette as JSON, with the same token names as the built-in palettes. Paste it into settings.json under "appearance.customPalettes": [ … ], or share it.", a "Download {slug}.json" link, and the JSON read-only.
- "Import JSON" toggles a box: hint "Paste a palette's JSON (one exported here, or an entry from appearance.customPalettes), or choose a file. Tokens it leaves out come from the palette it is based on; unknown ones are ignored.", a text area, a file chooser (`.json`), "Import" and "Cancel".

**Import rules** (the mockup's `importText`)
- Accepts a palette object, an array of them (the first is taken), or an object holding `"appearance.customPalettes"` (likewise). Token names may carry a leading `--`. Files are read up to 256 KB.
- Errors: "That isn't valid JSON: {parser message}" and "No palette found: expected an object with "light" and/or "dark" token sets."
- Tokens left out come from `basedOn` (Switchboard if that isn't a built-in palette); unknown tokens are ignored; values that don't fit (as above) are skipped. Overrides naming a non-derived token are dropped. The name is cut to 40 characters, "Imported palette" if missing.
- The message: "Imported “{name}”." then " Ignored {n} unknown: {list}." and " Skipped {n} invalid: {mode} {token}, …." when there are any, then " Save to keep it."
- An import whose `id` matches a saved custom palette replaces that one on save; otherwise it's a new palette. Nothing is written until Save.

**Redraws**: each Snapshot redraws the settings screen. The editor's draft lives in the view's module state, and a redraw only updates what follows the colours (swatches, values, chips, checks, preview), never the inputs, so typing and an open colour picker survive (the mockup's `updEditor`).

**Deleting from a card**: "Delete" under a custom card on the Appearance screen removes it the same way, after the same inline "Delete “{name}”?" (section 8, call 2).

### 5.10 Custom palettes in settings.json

```jsonc
"appearance.palette": "custom:night-shift",
"appearance.customPalettes": [
  {
    "id": "custom:night-shift",
    "name": "Night shift",
    "basedOn": "slate",
    "light": { "page": "#D4DDEA", "teal": "#39718F", … },
    "dark":  { "page": "#18202D", "teal": "#69B2CE", … },
    "overrides": { "light": ["teal-soft"], "dark": [] }
  }
]
```

- **Ids**: `custom:` plus a slug of the name (lowercase; runs of other characters become `-`; at most 40 characters; `palette` if empty), with `-2`, `-3`… on a clash. An entry whose `id` doesn't match `^custom:[a-z0-9-]{1,40}$`, or repeats an earlier entry's id, is ignored.
- **The same token names** as the built-ins, without `--`. The editor saves all 59 per mode and its overrides; a hand-written entry may leave tokens out, and they come from `basedOn` (or Switchboard if that isn't a built-in).
- **Validation, where values enter CSS** (`customToPalette`, used by main for the CSS and by the renderer for the cards): a token whose palette 1 value is a hex colour accepts only `#rgb` or `#rrggbb`; the overlay tokens also accept `rgb(…)`/`rgba(…)` made of numbers only. Anything else falls back to the base palette's value. Unknown tokens are dropped. The name is at most 40 characters and always escaped where it's drawn. An entry that isn't an object is ignored.
- **Saving and deleting** write the whole list (`updateSettings({ appearance: { customPalettes: [...] } })`); `deepMerge` replaces arrays, so a deleted entry is gone.
- The export is the entry exactly as stored.

### 5.11 Code layout

| File | What it holds |
|---|---|
| `src/shared/appearance.ts` | `TOKENS`, `PALETTES`, `appearanceOf`, `isColour`, `customToPalette`, `resolvePalette`, `paletteCss`, `customId`. Imported by main and the renderer, never by a preload. |
| `src/main/config/schema.ts`, `src/renderer/views/all-settings.ts` | The `list` setting type. |
| `src/main/appearance.ts` | Main's side: the `appearance:css` channel, `applyAppearance`, `windowBackground`. |
| `src/preload/index.ts`, `src/preload/panel.ts` | The same five lines each: insert at load, swap on push. |
| `src/renderer/views/appearance.ts` | The Appearance screen and its mini window. |
| `src/renderer/colour.ts` | WCAG contrast, OKLab mix, `DERIVE`, colour-blind separation. Editor and card checks. |
| `src/renderer/palette-json.ts` | Export and import (`exportJson`, `importJson`): pure, no DOM. |
| `src/renderer/views/appearance-editor.ts` | The editor, drawn by the appearance view when `edit` is set. |
| `src/renderer/dock-icon.ts` | Draws the Dock icon in the accent. |

### 5.12 Order of work

The plan runs in waves; tasks in a wave touch different files and run in parallel.
1. Palette data, `styles.css` (palette 1 fixes, mark tokens), contrast tests over every palette.
2. Settings keys and the `list` type, resolve, CSS, validation · colour maths.
3. Main and preloads (no flash, live, panels) · import and export functions.
4. Dock icon · the Appearance screen (needs the `settings-modal` branch merged).
5. The palette editor.

## 6. Testing

- **Unit (Vitest)**:
  - `contrast.test.ts` extended: every palette, both modes, the 13 existing pairs plus `teal` on `teal-soft`, at 4.5:1 (7:1 for `contrast`); colour-blind separation at the bars in 5.1; `styles.css` `:root` and dark block equal `PALETTES[0]`; light deuteranopia separation of today's old `wait`/`late` is under 0.06 (why the fix).
  - `appearance.test.ts`: resolving, fallbacks, validation (every injection shape in 5.10), CSS shape, mark tokens on and off, ids.
  - Schema: the four keys, and the `list` type (an array fits; an object doesn't).
  - `colour.test.ts`: mix endpoints, derive and re-derive, the editor's checks.
  - `palette-json.test.ts`: the import rules of 5.9, export round trip.
- **E2E (Playwright, FakeCore)**, `tests/e2e/appearance.spec.ts`: launch with a fixture palette and dark mode, and the window background and first computed colours are that palette's; switch palette and mode live with no reload; a panel opened after a switch is in the new palette and mode; the Appearance screen's controls write the settings; the mark follows the accent when on and stays teal when off. `tests/e2e/appearance-editor.spec.ts`: duplicate, edit light and dark separately, warnings that don't block, save and use, revert, delete, export and import, and a draft surviving a Snapshot redraw.
- `theme.spec.ts` keeps passing unchanged.

## 7. Decided by the first user

- Ten palettes, each light and dark, chosen in a new Appearance screen; the mockup approved as shown.
- The mockup's recommended answers, accepted with the approval: panels follow palette and mode; keep all ten; palette 1's three fixes; one app-wide choice in `settings.json`; custom palettes in `settings.json` as `appearance.customPalettes`, a list; saving allowed with warnings; no Fix contrast button; duplicates keep their tuned colours until a base changes.
- The logo mark follows the accent **on** by default (the user's call in review).
- The palette editor as designed (approved with the latest design, 2026-11-23).

## 8. The builder's calls (for the first user to review)

1. **The Dock icon follows only while the app runs**; Finder, Launchpad and the Dock before launch show the bundle icon.
2. **"Delete" under a custom card asks first** ("Delete “{name}”?", Delete, Keep), as the editor's Delete does. The mockup deletes from the card at once, and there's no undo.
3. The mockup's "Saved to settings.json: …" footer under the Appearance screen is left out; it explained the mockup.

## 9. Left to the builder

- The mini window and card markup and CSS, ported from the mockup (`mini()`, `.pcard`, `.mini …`), with every colour a palette variable.
- How the redraw keeps focus on the control that was used.
