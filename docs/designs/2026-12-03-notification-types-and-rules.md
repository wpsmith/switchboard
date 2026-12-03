# Notification types, dynamic titles and notification rules (2026-12-03)

Status: built on branch notify-classify with the recommended answers to the three questions below (the user has not answered them in Lavish yet). Mockups: `docs/designs/notification-types-and-rules.html`.

The ask: panel titles are often misleading ("api-refactor is blocked on you" when it only asked in passing,
"api-refactor finished its turn" with "Finished its turn" underneath). Classify each notification with the local
model, give it a short accurate title, and let the user turn types on, off or snoozed, by time and per agent or
session as well as globally.

## Today

- Core raises a `NotifyRequest` `{event, sessionId, askId, title: session name, body, options}` (src/main/core.ts,
  `notify`, `notifyAsk`, `turnFinished`). Events: `blocked`, `went-ahead`, `update`, `reminder`, `failed`,
  `machine`, `turn-finished`, `not-sent`.
- main's `onNotify` asks `deliveryFor` (src/main/notify/panels.ts) → `decide` (policy.ts): `notify.delivery[event]`,
  then off stays off, a muted session is badge only, quiet hours are badge only. `PanelManager.show` opens the panel.
- The panel page (src/renderer/panel.ts) builds the title from the event: `WHAT.blocked(name)` = "{name} is blocked
  on you". That template is the misleading part: the event says how the ask was raised, not what it says.
- A Stop hook becomes `turn-finished` with the body "Finished its turn". A Notification hook only becomes an ask
  when it's about permission and the screen can't be read (detector `onHook`); its other messages are dropped.

## 1. Types

Six types the user sees. Each maps onto a `notify.delivery` key, so today's settings.json stays valid; one key is new.

| Type | Label in Settings | Delivery key | Raised from | Default |
|---|---|---|---|---|
| blocked | Needs you | `blocked` | a blocked ask: permission or trust prompt, AskUserQuestion, a text ask the model says waits, a review | panel and sound |
| question | Asked, carrying on | `went-ahead` | a text ask that isn't blocked | panel |
| finished | Finished | `turn-finished` | Stop, when the turn's last message reports a result | panel (was badge) — **your call** |
| update | Update | `update` | the reply to a status request | panel |
| failed | Failed | `failed` | a failure ask (API error, then idle); Stop when the last message says it failed | panel and sound |
| info | Informational | `info` (new) | Stop with nothing to act on (progress, FYI); a Notification hook that isn't about permission ("Claude is waiting for your input") | badge only |

`reminder`, `machine` and `not-sent` stay as they are: they aren't about an agent's message. A reminder takes the
title of the ask it repeats, prefixed "Still waiting:".

Why `finished` can default to a panel now: the noise in today's `turn-finished` is turns that only say "Done." or
report progress. Those become `info`, badge only, and the panels left say something.

## 2. Dynamic titles

### What's sent to the model

A new call beside ask detection, in `createClassifier` (src/main/asks/classifier.ts), sharing its client, warm-up,
keep_alive, timeout and health. `ClassifierResult` gains `title(input): Promise<Title | null>`.

- Input: the session name, the event, the ask kind when it's an ask, and the source text: the ask's question and
  context; for Stop, the turn's last agent message; for a Notification hook, its `message`. Cut to 2,000 characters.
- Output, JSON: `{"type": "...", "title": "...", "subtitle": "..."}`. `type` is only read for Stop and
  Notification events. The system prompt asks for a title of at most 60 characters that starts with the session name,
  says what it needs or did, and uses only words from the message.
- Same provider as ask detection (`classifier.provider`, normally the local Ollama). Off, or rules only, means rules.

### Never inventing facts

`grounded(title, source, name)`: every word of four letters or more in the title, other than the session name and a
short list of frame words (needs, asks, wants, finished, failed, permission, waiting, update, done, which, approve,
run, use), must appear in the source text, compared case-insensitively on its first five letters (so "tests" and
"testing" match). A title that fails is dropped, and so is its subtitle; the rules' title stands. Titles longer than
70 characters are cut at a word with "…".

### Types the model can't change

Structural asks keep their type, and the model only titles them: permission and trust screens, the permission
Notification hook, AskUserQuestion (`question-prompt`), failure asks, reviews. A text ask's type is the ask
detector's verdict (blocked or not), which already is the model's when it answered. So the type from the title call
is only used for Stop (finished, failed or info) and for non-permission Notification hooks (info, or blocked when
it's an elicitation dialog).

### Rules titles (model off, cold or slow)

| Source | Rules title | Rules type |
|---|---|---|
| permission screen | "{name} needs permission: {first line of the prompt}" (e.g. "Do you want to run terraform plan?") | blocked |
| trust prompt | "{name} asks you to trust this folder" | blocked |
| AskUserQuestion | "{name} asks: {question}" | blocked |
| text ask, blocked | "{name} asks: {question sentence}" | blocked |
| text ask, went ahead | "{name} asked and carried on" | question |
| failure | "{name} stopped with an error" | failed |
| Stop | "{name} finished" + its last line as the body | finished, or failed when the rules see an API error |
| Notification, not permission | "{name}: {message}" | info |
| update | "{name} sent the update you asked for" | update |

Questions over 60 characters are cut at a word with "…". The body stays as today (the question, or the last line).

### Timing

- Core asks for the title in `notify` when the request is about a session and the provider is in force. It waits
  up to **1 s** (`TITLE_WAIT_MS`). If the model answers first, the panel opens with its title and type.
- Otherwise the panel opens with the rules' title, and the call carries on to its own 10 s limit. When it answers,
  `NotifyRequest` gets `title` and `subtitle` and the panel is told in place (`PanelState {title, subtitle}`,
  beside today's `{deck}`); the deck's top card and a minimized card update too. If the panel has closed, nothing.
- A late type never moves a panel that's already up, and never raises one: a Stop shown as "finished" stays a panel
  even if the model later says `info`. Only its title changes.
- A cold model (warming) answers null at once, so the panel never waits on a load.
- The decision for a Stop waits on the type, so Stop's delivery is decided after the ≤1 s wait. A muted, snoozed or
  off Stop skips the model call altogether.

### Stop's text

The hook now forwards Claude Code's `last_assistant_message` (Stop) and `notification_type` (Notification) when its
version sends them (src/hook/switchboard-hook.ts; `HookMessage` gets both as optional). Without
`last_assistant_message`, Core uses the turn's last agent line read so far (`repo.lastAgentSinceUser`), as the
turn-end mark does. With neither, the rules' title.

## 3. Rules

### Agent vs session

- **Session** is one Claude session in the sidebar: a `Session` row, by id. It ends when the session ends.
- **Agent** is a session *name* (what `claude agents` lists and the sidebar shows, e.g. `api-refactor`), on any
  machine, across restarts and new sessions with that name. "Snooze api-refactor" keeps working when you restart it.
- Not the project folder: two agents in one repo are common here (an implementer and a reviewer), and a folder
  rule would silence both. Folders can be added later as a third scope if wanted.

### The engine

A pure function in src/main/notify/policy.ts, replacing `decide`:

```ts
decide(n: { key: DeliveryKey; agent?: string; sessionId?: string | null },
       ctx: { settings: Settings; muted: boolean; now: Date }): { delivery: Delivery; why?: Why; holdUntil?: number }
```

In order:

1. **Configured**: `notify.agents[agent][key]` if set, else `notify.delivery[key]`.
2. **Off** stays off. Nothing else turns a type back on.
3. **Muted session** (today's bell): badge.
4. **Snoozed**: any `notify.snoozes` entry still running that matches (no `agent`/`session` = all; `types`
   empty = all types): badge.
5. **Schedule**: any `notify.schedules` entry that's on and covers `now`, unless the key is in its `allow`: badge.
6. Otherwise the configured delivery. `soundsOn` off still turns panel and sound into panel.

`why` names the rule (`{kind: 'snooze' | 'schedule' | 'muted', label}`) so the feed and Settings can say why.

### What a suppressed notification does

- Badge only: the Dock count, the menu bar count, the feed and the Asks list, as badge does today. No panel, no sound.
- **Blocked asks are delayed, not dropped.** A blocked ask that a snooze or schedule held gets `holdUntil`, when
  that rule ends. Core keeps it, and on the minute after, if the ask is still open and nothing else holds it, it
  gets its panel then (as a reminder with the ask's title). Reminders don't fire while it's held. A muted session or
  `off` doesn't hold: that's an explicit "don't tell me".
- Other types aren't delayed: a "finished" from 03:00 isn't worth a panel at 08:00.

### Schedules

Quiet hours become the first schedule, and `notify.schedules` adds more. Every schedule has the same shape:
`{ on, days, from, to, allow }`, and the named ones a `name` too.

- **Quiet hours** stay `notify.quiet.on`, `.from` and `.to`, so today's settings.json needs no migration. They gain
  `notify.quiet.days` and `notify.quiet.allow`, and Settings shows them as the first schedule, "Quiet hours".
- `days`: `["mon", ..., "sun"]`; empty is every day. **The day is the day the window starts**: "18:00–08:00, Mon–Fri"
  covers Friday 18:00 to Saturday 08:00, and not Sunday night to Monday 08:00. (macOS Focus schedules do the same.)
- `from` > `to` crosses midnight. `from` = `to` is all day.
- Local wall-clock time, read each time, so DST needs nothing special: on the spring-forward night a 02:00–03:00
  window doesn't happen, and on the fall-back night it lasts two hours.
- `allow`: types still shown during it, e.g. `["blocked"]`. Empty by default, so blocked asks are held until it ends.

### Snoozes

`notify.snoozes`: `{ until, agent?, session?, types? }[]`, `until` an ISO time with its offset. Kept in
settings.json so they show in the JSON editor and All settings; ones that have ended are ignored, and are dropped
the next time Switchboard writes the list. A session snooze names its session's id, and Settings shows its name.

Durations offered: **1 hour**, **Until tomorrow** (08:00 next morning), **Until I turn it back on** (agent and type
only; for a session, that's Mute).

### Per-agent overrides

`notify.agents: { "<agent name>": { <key>: Delivery } }`. Only the keys set differ from global.
Sessions get no per-type overrides of their own: mute and snooze cover a session's short life.

### settings.json, at a glance

settings.json keeps its flat, dotted keys:

```jsonc
"notify.delivery.turn-finished": "panel",
"notify.delivery.info": "badge",
"notify.quiet.allow": ["blocked"],
"notify.schedules": [{ "name": "Evenings", "on": true, "days": ["mon","tue","wed","thu","fri"], "from": "18:00", "to": "08:00", "allow": [] }],
"notify.snoozes": [{ "agent": "docs-site", "until": "2026-12-03T17:30:00-05:00" },
                   { "types": ["info", "update"], "until": "2026-12-04T08:00:00-05:00" }],
"notify.agents": { "infra-plan": { "turn-finished": "badge" } }
```

Each goes in `BUILTIN_SETTINGS` (src/main/config/schema.ts) with its JSON Schema, so All settings and the JSON
editor's autocomplete know them; `notify.delivery.info` is a new enum like its neighbours.

## 4. UI

- **Panels**: the model's (or rules') title; a subtitle line when there is one; a coloured type dot before the app
  name (blocked amber, failed red, finished teal, others grey). A new snooze button (a bell with a "z") beside
  Minimize pops a native menu: *Snooze {type} for 1 hour*, *Snooze {type} until tomorrow*, then *Snooze {agent} for 1
  hour*, *until tomorrow*, then *Mute this session*. The panel closes after a pick.
- **The deck**: unchanged mechanics; each card shows its own title and dot, so a mixed deck reads at a glance.
- **Thread header**: the bell opens a menu instead of toggling: *Mute this session* (checkbox, as now), *Snooze for
  1 hour*, *Snooze until tomorrow*, *Snooze {agent}…* (submenu, same durations), *Notification rules for {agent}…*
  (opens Settings → Notifications at that agent). A snoozed session's bell shows "z" with "Snoozed until 14:30".
- **Sidebar right-click**: *Mute notifications* becomes a *Notifications* submenu with the same items.
- **Settings → Notifications**, top to bottom:
  1. *Types*: today's table, with the six types (labels above) and their delivery selects. A type snoozed globally
     shows "Snoozed until 17:30 · Resume" in its row, and every row has a *Snooze* chip.
  2. *Schedules*: one row each (name, on, day chips, from–to, "Let blocked through"), and *Add a schedule*.
  3. *Snoozed now*: every running snooze, with what it covers, until when, and *Resume*.
  4. *Agents*: each agent with overrides, its changed types as selects with "As global" first, and *Add an agent*
     (a select of the session names Switchboard knows).
  5. *Muted sessions*, *Reminders* and *Machines* as now.

## 5. Testing

- Unit (TDD): the title call's prompt, parse and grounding check with a stub `MessagesClient`; rules titles per
  source; `decide` as a pure function: precedence, agent overrides, snooze scopes and expiry, schedules across
  midnight, by start day, all-day, under `TZ=America/New_York` on both DST nights; quiet hours as a schedule; the
  held-blocked release; panels updating title in place.
- Int-model: one test against the Testcontainers Ollama (tests/integration/ollama-container.ts, qwen3:0.6b) that the
  title call returns a parseable, grounded title or null, never a throw. The small model's wording isn't asserted.
- e2e with FakeCore: Settings → Notifications Rules (add a schedule, snooze a type, an agent override, Resume), and
  a snoozed session getting no panel while its ask still lists.

## Questions for the user

1. **Finished: panel or badge by default?** Recommended: panel (closes itself after 15 s), since FYI turns go to
   Informational.
2. **Blocked during a schedule or snooze: delay, or let through?** Recommended: delay to the end of the window,
   with "Let blocked through" per schedule.
3. **"Agent" = session name**, across machines and restarts. Recommended as above; the other choice is project folder.
