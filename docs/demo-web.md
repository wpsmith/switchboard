# The browser demo

`npm run demo:web` serves the real renderer at http://localhost:4400/, backed by FakeCore with invented data, so a
browser-driving tool (such as product-demo-agent-toolkit, which opens its own Chromium) can record tutorial and
marketing videos. It's dev only: scripts/demo-web.ts builds the renderer into `out/demo-web` with a shim in front, and
nothing of it is in the shipped app.

## Start it

```bash
npm run demo:web                                  # http://localhost:4400/, the demo fixture
DEMO_FIXTURE=site DEMO_PORT=4500 npm run demo:web # another fixture, another port
```

It builds in a few seconds, then serves until you stop it. The shim stands in for the preload: every `window.inbox`
call is a POST to `/demo/invoke/<method>`, answered by FakeCore, and Snapshots, search results and navigation come
down `/demo/events`. The page's clock and FakeCore's start at the fixture's morning (10:40 on 18 November 2026), as
the site shots pin theirs. Record at 1600x900, the toolkit's default.

## Fixtures

- `demo` (the default): the site's invented morning (tests/site/fixture.ts) plus tests/site/demo-fixture.ts. Thirteen
  agents on This Mac, devbox and gpu-runner (two archived or removed), and 9 open asks: permission prompts (web-app, auth-svc), question
  prompts with options (ml-pipeline, design-system), blocked on you in words (infra-tf, search-index), a review
  (docs-site), a failed turn (billing-svc), and one that went ahead (acme-api). Threads with a table (data-etl,
  design-system) and code (auth-svc), a status update, two answered and saved asks, two to-dos (one done), an
  archived agent (old-prototype) and a removed one (scratch). Summarize answers with a canned summary per agent, `@`
  and `/` offer FakeCore's agents, skills and commands, and every send or answer lands in the thread, the agent turns
  busy, and 1.5 s later replies "Got it. Carrying on with that now."
- `site`: the marketing site's fixture alone, as the site shots see it.

## Start over

Every take should start the same:

- `http://localhost:4400/?reset` restarts FakeCore from its fixture on that page load. Use it as the film's app URL.
- `?fixture=site` switches fixtures (and starts over).
- `/panel?reset&ask=<id>` starts over too, for a take that opens on a panel.
- `curl -X POST localhost:4400/demo/reset` (optionally `?fixture=<name>`) starts over and reloads every open page.
- `curl -H 'Content-Type: application/json' -X POST localhost:4400/demo/patch -d '{"asks":[]}'` patches the Snapshot mid-take (e.g., to raise or close asks). Takes a JSON `Partial<Snapshot>`. The updated Snapshot flows down `/demo/events`.

## Light and dark

`?theme=dark` or `?theme=light` sets Settings > Appearance's mode, as the Mode buttons do, and the page follows it the
way Electron's window does: the shim stands in for `nativeTheme.themeSource`, so the style sheets' dark rules apply
or not whatever the browser's own scheme (the recording Chromium's is light). `?theme=system` hands it back to the
browser. The tab keeps the choice across reloads, `?reset` and `POST /demo/reset`, and sends it again on each load;
a new tab starts without one. It works on `/panel` too. The Mode buttons in Settings work as well, until the tab's
next load puts its `?theme` back.

## The window

The page wears the Mac window around it, so a video with no browser frame (the toolkit's `"display": "none"`) shows
the app as the app: the three traffic lights where macOS puts them in the real window (main's `trafficLightPosition`,
14,13 in the 38 px title bar, left of the sidebar toggle), and the window's rounded corners and 1 px edge. It's only in
the demo, on by default. `?chrome=none` in the page's address leaves it off. Panels don't get it: they're frameless
windows of their own.

## Notification panels

The floating panels are their own BrowserWindows in the app; here each is its own page.
`http://localhost:4400/panel?ask=k-web` shows the panel for that ask (any ask id in the fixture), centred at the
panel's 440 px width. Its answer buttons and Reply answer the ask through FakeCore.

## What isn't recordable

- Native menus: the agent menu (right-click an agent, the thread header's bell), the panel's snooze menu, the app
  menu. Their items are in the command palette (Cmd+Shift+P) and the thread header's buttons (Ask for status,
  Summarize, Archive, Remove), which do work.
- The tray, the Dock icon and badge, and panels floating over the window or other apps: no browser can show them.
- The review tab's web view and the Claude settings editor: both are served by main, not Core; their calls reject.
- The clipboard: Copy always says "Copied", but the recording browser may not let the page write it.
- Transcript search across machines: FakeCore serves only the stored messages here.
- Words like "Loading" on screen make the toolkit wait for them to go, so the demo fixture's activities avoid them.
