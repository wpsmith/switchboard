# Spec: notification types, dynamic titles and rules (2026-12-03)

The design, with the reasons, is docs/designs/2026-12-03-notification-types-and-rules.md, and the mockups are in
docs/designs/notification-types-and-rules.html. This spec pins down the contracts the build follows. Its defaults
are the design's recommendations: Finished as a panel, blocked asks held while quiet, and "agent" meaning the
session name.

## 1. Types

- `NotifyEvent` gains `'info'`. `DEFAULT_SETTINGS.notify.delivery` gains `info: 'badge'`, and `turn-finished`
  becomes `'panel'`. The event is the type: the panel's dot, the menus and the rules all read `NotifyRequest.event`.
- Labels (`NOTIFY_LABEL` in src/shared/notify.ts): blocked "Needs you", went-ahead "Asked, carrying on",
  turn-finished "Finished", update "Update", failed "Failed", info "Informational", reminder "Reminder",
  machine "Machine", not-sent "Not sent".

## 2. Titles

- `NotifyRequest.title` is the whole title, shown as it is. The panel page loses its `WHAT` templates.
  `NotifyRequest` gains `subtitle?: string` and `ref?: string`, the id a late title is sent under.
- **Rules titles**: `rulesTitle(n: {event, name, kind?, question?, message?})` in src/main/notify/titles.ts, per the
  design's table. Text is cut to 60 characters at a word, with "…".
- **The model's title**: `ClassifierResult.title(input: TitleInput): Promise<TitleResult | null>`, where
  `TitleInput = {name, event, text}` and `TitleResult = {type?, title, subtitle?}`. It shares the client, warm-up,
  keep_alive and the 10 s limit with `classify`. A failed call counts against the setup, as `classify` does; an
  unreadable reply doesn't. While warming, or with no usable provider, it's null.
- **Parsing** (`parseTitle(text, input)`): the first JSON object with a string `title`. The title is trimmed and cut
  to 70 characters at a word. It must start with the session name, or the name is added in front with ": ".
  `grounded(title, text, name)` must pass, or the result is null. A subtitle that isn't grounded is dropped.
  `type` is kept only when it's allowed for the event: for `turn-finished`, one of turn-finished, failed or info,
  with the model's words finished, failed or info.
- **grounded**: every word of the title with four letters or more (`[A-Za-z][A-Za-z'-]{3,}`), apart from the name's
  words and FRAME_WORDS, must have its first five letters (lower-cased) at the start of some word of the text.
- **Core** (`notify`): with a `titles` dep and a session, it starts `titles({name, event, text})`, where text is the
  ask's question and context, the Stop's last agent message, or the body. It waits up to `TITLE_WAIT_MS` (1000).
  If the model answers in time, its title, subtitle and type are used. If not, Core emits the rules' request with a
  fresh `ref`, and when the call answers it emits `retitle {ref, title, subtitle}`. With no `titles` dep, the
  rules' request is emitted at once, as today.
- main forwards `retitle` to `PanelManager.retitle(ref, title, subtitle)`, which updates the request it holds and
  sends `PanelState {title, subtitle}` to the page. The page re-renders its card in place.

## 3. Hook

- The hook client forwards `last_assistant_message` (Stop) and `notification_type` (Notification) as
  `lastMessage` and `kind`. Both are optional in `HookMessage`.
- Stop: `turnFinished` uses `lastMessage`, else `repo.lastAgentSinceUser(id)?.text`, as the text it titles and as
  its body. With neither, the body is "Finished its turn".
- Notification: a permission one goes through the screen read and asks as today. Otherwise, unless its kind is
  `idle_prompt` or `auth_success` (or, with no kind, the message says "waiting for your input"), it raises an `info`
  request whose body is the message.

## 4. Rules engine

`decide(n, ctx): Decision` in src/main/notify/policy.ts, a pure function.

```ts
type Decision = { delivery: Delivery; why?: { kind: 'muted' | 'snooze' | 'schedule'; label: string }; holdUntil?: number };
decide(n: { event: NotifyEvent; agent?: string; sessionId?: string | null },
       ctx: { settings: Settings; muted: boolean; now: Date }): Decision
```

The design's order: configured (agent override, then global), off, muted, snooze, schedule, then configured.
`holdUntil` is set only for `blocked` and `reminder` under a snooze or schedule: the time the rule that held it ends
(the snooze's `until`, or the schedule window's end).

- **Schedules**: `[quiet as a schedule named "Quiet hours", ...notify.schedules]`. `windowEnd(sched, now)` returns
  the end time (ms) of the window covering `now`, or null. A window starts at `from` on a day in `days` (empty
  means every day), and ends at the next `to`. `from` = `to` means 24 hours. Times are local wall-clock times from
  `Date` setters, so DST is handled by the platform.
- **Snoozes**: an entry covers the request if `Date.parse(until) > now`, its `agent` (if set) is the request's
  agent, its `session` (if set) is the request's session, and its `types` (if set and not empty) include the event.
  Entries that don't parse are skipped.
- **Defensive reading**: hand-edited entries with the wrong shape are skipped, never thrown on.
- `deliveryFor` in panels.ts passes the session's name as `agent` and keeps the soundsOn rule.

## 5. Held blocked asks

main keeps `held: Map<askId, {n, until}>`. `onNotify` stores a request whose decision has `holdUntil`. A 60 s timer
checks each held entry: if the ask is no longer open (in the Snapshot), it's dropped. If `until` has passed, and
`decide` now gives a panel, it's shown as a `reminder` with the same title and dropped.

## 6. Snoozing

- `addSnooze(list, s, now)` drops ended entries and appends `s`. `resume(list, match, now)` drops matching and ended
  entries. Both are in policy.ts.
- `snoozeUntil(choice, now)`: `'1h'` is now plus an hour, `'tomorrow'` is the next 08:00 local, and `'off'` (until
  turned back on) is `9999-12-31T00:00:00Z`.
- Command `notify.snooze` {type?, id?, scope: 'session' | 'agent', for: '1h' | 'tomorrow' | 'off'}, and
  `notify.resume` {index}. Both write `notify.snoozes` through `updateSettings`.
- Menus: `notifyMenu(s, settings, now, run)` in src/main/menu.ts. The agent menu's "Mute notifications" item becomes a
  Notifications submenu built from it. `showAgentMenu(id, part?)` with `part: 'notify'` pops it alone (the thread
  bell). The panel's snooze button (`PanelAction {kind: 'snooze'}`) pops `panelMenu(n, agent, run)`: snooze the
  type, snooze the agent, mute the session. The panel closes after a pick.

## 7. Settings

New `BUILTIN_SETTINGS`:

- `notify.delivery.info` (enum, like the others).
- `notify.quiet.days` (list of day names) and `notify.quiet.allow` (list of events).
- `notify.schedules` (list), `notify.snoozes` (list) and `notify.agents` (map). Each has a JSON Schema for its items
  or values, so the JSON editor completes their fields.

Settings → Notifications (src/renderer/views/notif-settings.ts) gets these sections: Types (now nine rows,
including Informational; a globally snoozed type shows "Snoozed until HH:MM" and Resume, and the others a Snooze
chip), Schedules, Snoozed now, Agents, Muted sessions, Reminders and Machines. `navigateTo({view: 'notif', agent})`
scrolls to the agent and highlights it.

## 8. Not in this change

- Feed and Asks-list cards keep their own wording. Only panels get the new titles.
- Project folders as a rule scope.
- A per-session per-type override. Mute and snooze cover sessions.
