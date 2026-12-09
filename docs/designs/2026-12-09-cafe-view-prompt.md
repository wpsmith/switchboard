# Prompt: The Café, a playful beta view

Using Lavish, design (design only, no app wiring yet) a new beta view for Switchboard: **The Café**,
a playful, top-down RPG-style game where my agents are personified as characters in a cosy coffeehouse.

## Where it lives

- A 4th button in the top-right view switcher, after Home, Overview and Focus (⌘4), with the same
  style and focus ring. It's hidden unless Settings → Beta → "The Café" is on (`beta.cafe`, off by
  default).
- It's a view like the others: the sidebar stays, and ⌘1–⌘3 still switch away.

## The scene

- An original sitcom-style coffeehouse: a big couch, a counter, a few tables, a window to the street,
  and a door. It should evoke the hangout shows I love (warm, lived-in, funny) without copying any
  real show's set, characters, names, logo or music.
- Scenes are themes, written as plugins: each theme supplies its layout (spots: the queue line, my
  table, seating, the window, the door), its art, its character roster and its names. Design the one
  theme ("Corner Café"), and show the theme interface, so a second theme (a neighbourhood bar, say)
  is just another theme folder. Theme choice lives in Settings → Beta.

## It plays like an RPG

- **Look:** 3D, built from open-source CC0 assets (Kenney's Furniture Kit and character packs,
  or matching CC0 sets such as Quaternius or KayKit): a low-poly café seen from an angled
  three-quarter (isometric-style) camera, rendered live with three.js. The models are original
  CC0 assets; don't copy any existing game's look, characters, UI or music. Record each asset's
  source and licence in a credits file.
- **Me:** I'm a character too. I move with the arrow keys or WASD, or click a tile to walk
  there (path-finding around furniture). I can also just stay at my table.
- **Over each agent's head:** `!` means it needs me (an open ask), `…` means it's working, `z`
  means idle, and a faded sprite means it's offline.
- **Talking:** walk up to an agent and press Space or Enter, or click them. A classic dialogue
  box opens at the bottom, with the agent's portrait and name, and the text types out (any key
  skips the typing). An ask's options become the dialogue choices, a permission request becomes
  Yes or No, and "Reply…" opens a text field in the box. "Open thread" and "Mark handled" are
  choices too.
- **Quest log:** my open asks are my quests (a toggleable panel, in the same order as the line,
  which follows Home's sort setting). Choosing one
  walks me to that agent.
- **Points and levels:** off by default. It's an open question whether answering asks should earn
  anything.
- **Running cost:** the 3D canvas renders on demand, only while something moves. When everything is still,
  nothing runs; it pauses when the window is hidden or the view isn't shown.
- **Accessibility:** a DOM overlay keeps every character focusable and named, and the dialogue box
  is real DOM (not canvas text), so screen readers and the keyboard work.

## Characters

- Each agent gets a character: first from the theme's cast of about 8 original, distinct regulars
  (each with a name, look, personality and a one-line voice to use when it talks), then generated
  patrons (varied faces, clothes and names), up to 25 on screen.
- Past 25: a "+N more inside" chip that lists the rest.
- Assignment is stable: the same session always gets the same character (keyed on the session id),
  so I learn who's who.
- A character's name tag shows its agent's name and machine chip on hover and focus.

## Behaviour (mapped to Switchboard's real states)

| Agent state | Character does |
|---|---|
| new session | walks in the door, finds a seat |
| busy / working | at a table, working (laptop, notebook), with a subtle loop |
| idle | relaxing on the couch or at the counter |
| an open ask (blocked first, then went-ahead, then ordered by Home's sort setting: by Oldest or by Newest) | joins the line to my table; a speech bubble shows the ask's kind |
| I acknowledge it (click, Enter or Space on the first in line) | sits at my table; a conversation panel opens |
| ask answered or handled | thanks me, goes back to a seat |
| archived | steps outside (visible through the window), comes back in on activity |
| removed, ended or session gone | leaves through the door |

- The conversation panel is text for now: the agent's message, rendered as Markdown, then the
  existing answer controls (options, permission Yes/No, Reply…, Open thread, Mark handled), so it
  reuses the ask card's behaviour, not a new one.
- Leave room in the design for a later voice mode (a mic button, a talking indicator), but don't
  design it yet.

## Constraints

- Accessible:
  - Every character and the queue are reachable by keyboard, with visible focus.
  - Screen readers get a text equivalent ("3 waiting in line: ml-pipeline, question…").
  - `prefers-reduced-motion` swaps walking for fades.
  - Colour isn't the only signal.
- Cheap to run:
  - Built with one canvas for the tile map and sprites, plus DOM for the dialogue, the quest log
    and the accessibility overlay.
  - Animations pause when the window is hidden or the view isn't shown.
  - It idles near 0% CPU (Switchboard has had a 100%-CPU renderer bug before).
- Works in dark and light themes, and at 1280×800 up to large screens.
- No network assets: everything ships in the app.
- Playful in tone: warm colours, gentle humour, characters with personality. It's not a dashboard.

## Deliverables for this pass

1. A playable HTML mockup, reviewed with `lavish-axi`, saved at `docs/designs/cafe-view.html`.
   It has the tile-map café, my movable character, about 10 fake agents in every state, the
   dialogue box, the quest log, and controls to trigger each transition (new ask, answer,
   archive, end).
2. A character sheet for the 8 regulars, plus examples of generated patrons.
3. The café layout, with its named spots.
4. The theme plugin interface (what a theme provides), as a short spec section.
5. A one-page comparison of art approaches: CC0 3D packs rendered live with three.js, the same
   models pre-rendered to sprite sheets, and the alternatives (Rive, vector art, a human artist). Cover the look, the effort, who has to author
   the art, the CPU cost and the app dependency.
6. Open questions for me, kept to a list at the end.

Fake data only: no real session names, paths or transcripts.
