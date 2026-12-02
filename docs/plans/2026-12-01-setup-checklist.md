# Setup and onboarding screen: plan (2026-12-01)

Spec: [../specs/2026-12-01-setup-checklist-design.md](../specs/2026-12-01-setup-checklist-design.md) (sections
cited as "spec 3.5"). Branch `setup-checklist`, worktree `.worktrees/setup-checklist`. TDD throughout: a failing
test first, then the code, then the test passes. Heavy runs go through `sh <main checkout>/scripts/gate-lock.sh`.
No personal names in code (`tests/unit/no-personal-names.test.ts`). Commit messages without attribution lines.

## T1. Pure pieces (no I/O beyond reading files)

Files: `src/shared/types.ts` (spec 2: `SetupId`, `SetupRow`, `SetupState`, `Snapshot.setup`, `Settings.setup`,
`setupOffered`), `src/shared/defaults.ts` (`setup: { checkUpdates: true }`), `src/main/config/schema.ts`
(`setup.checkUpdates`), `src/main/store/repo.ts` (`setupOffered` like `hooksOffered`),
`src/main/setup/pins.json`, `pins.ts`, `detect.ts` (parseVersion, newer, which-on-PATH, detect), `managed.ts`,
`folder.ts` (toolDir, path-line edit), `sources.ts` (resolvers; `fetch` injected).
Tests: `tests/unit/setup/{versions,detect,managed,folder,sources,pins}.test.ts` using `tests/fixtures/setup/*`
(already captured: herdr, gh, ollama release JSON and checksum files, claude latest, version outputs, the qwen3
registry manifest and a matching `/api/tags`).

## T2. Download, verify, install (`fetch.ts`, `verify.ts`, `install.ts`)

Spec 3.6, 3.7. Runner injected for `codesign`, `spctl`, `ditto`, `tar`. Tests:
`tests/integration/setup-install.int.test.ts` with an in-process HTTP fixture server on 127.0.0.1 (spec 6), plus
unit tests for the redirect allowlist and tar-listing check. Depends on T1's `managed.ts`, `folder.ts`, `pins.ts`.

## T3. The checklist and Core wiring

Spec 3.8, 3.9, 3.10. `src/main/setup/checklist.ts` (`Setup`), `src/main/core.ts` (deps, snapshot, CoreApi),
`src/shared/ipc.ts`, `src/preload/*`, `src/main/ipc-handlers.ts`, `src/main/index.ts` (construct `Setup`, the
6-hourly lookup, `offerSetup` and `#setup`), `src/main/fake-core.ts` (spec 3.9). Tests:
`tests/unit/setup/checklist.test.ts` (row mapping for every state, update rules, one action per row, cancel,
ghAuth code parsing from a fake process), `tests/unit/core.test.ts` additions (snapshot carries `setup`), FakeCore
unit coverage if the file has some. Depends on T1, T2.

## T4. The screen

Spec 4. `src/renderer/views/setup.ts`, `src/renderer/router.ts` (kind), `src/renderer/views/settings-modal.ts`
(first screen, `SCREEN_ARG`), the gear and nav dot, `src/renderer/views/ask-detection.ts` (card suppression,
spec 3.10), `src/renderer/styles.css` (`.chk` rows, states, progress, the dot), `#setup` first-run handling.
Tests: `tests/e2e/setup.spec.ts` (spec 6); update `tests/e2e/hook-setup.spec.ts` and
`tests/e2e/settings-modal.spec.ts` where first run or the screen list changed; renderer unit tests if the view
has pure helpers. Depends on T3's IPC and FakeCore.

## T5. Docs and maps

README and INSTALL (spec 5), `tests/impact-map.json` rules for the new files, CHANGELOG is made by ship. Then
`test:impact` (it will escalate: `types.ts`, `ipc.ts`, `core.ts`, `fake-core.ts` change), so the full gate runs
once on the branch before handoff.

## Order

T1 → T2 → T3 → T4 → T5, one subagent each, each reviewed before the next starts. Rebase on main before handoff;
hand the head to integrator-queue.
