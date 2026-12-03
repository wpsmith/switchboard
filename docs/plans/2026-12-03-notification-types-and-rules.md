# Plan: notification types, dynamic titles and rules (2026-12-03)

Spec: docs/specs/2026-12-03-notification-types-and-rules-design.md. Each task is TDD: red, green, then commit.
Branch `notify-classify` in .worktrees/notify-classify.

1. **Types and settings.** Add `'info'` to `NotifyEvent`, change the defaults, and add the `Schedule` and `Snooze`
   types and the new `notify` keys. Add the new BUILTIN_SETTINGS with their JSON Schemas, and `NOTIFY_LABEL`.
   Tests: tests/unit/config (schema and defaults), json-schemas.
2. **The rules engine.** `decide`, `windowEnd`, `addSnooze`, `resume` and `snoozeUntil` in policy.ts. Tests:
   tests/unit/notify/policy.test.ts, covering precedence, agent overrides, snooze scopes and expiry, schedules
   across midnight, by start day, all day, and DST under TZ=America/New_York, plus quiet hours as a schedule and
   holdUntil.
3. **Titles.** `rulesTitle`, `grounded`, `parseTitle` and `TITLE_SYSTEM` in src/main/notify/titles.ts, and
   `title()` in createClassifier. Tests: tests/unit/notify/titles.test.ts, and classifier.test.ts with a stub
   `MessagesClient`.
4. **Core.** Async `notify` with the 1 s wait and the `retitle` event; Stop text; the Notification info request.
   Hook forwarding. Tests: core.test.ts with a stub `titles`, run on fake timers.
5. **main and panels.** `deliveryFor` with the agent, held blocked asks, `retitle`, the panel page's title, subtitle
   and dot, the snooze button and `panelMenu`. Tests: panels unit tests and the e2e in panels.spec.ts.
6. **Menus and commands.** `notifyMenu`, the agent-menu submenu, `showAgentMenu(id, 'notify')` for the bell, and
   the `notify.snooze` and `notify.resume` commands. Tests: menu unit tests and commands.
7. **Settings → Notifications.** Types, Schedules, Snoozed now and Agents. Tests: e2e in
   tests/e2e/notif-rules.spec.ts on FakeCore.
8. **Int-model.** The title call against the Testcontainers Ollama returns a grounded title or null.
9. **Hand-off.** Typecheck, unit tests and targeted e2e (never test:impact), then commit and message
   batch-builder and main.
