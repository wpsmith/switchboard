# Prompt: The Café, a playful beta view

Using Lavish, design (design only, no app wiring yet) a new beta view for Switchboard: **The Café**,
a playful, animated scene where my agents are personified as characters in a cosy coffeehouse.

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
| an open ask (blocked first, then went-ahead; oldest first, matching Home's order) | joins the line to my table; a speech bubble shows the ask's kind |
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
  - Built with CSS/SVG (or one canvas).
  - Animations pause when the window is hidden or the view isn't shown.
  - It idles near 0% CPU (Switchboard has had a 100%-CPU renderer bug before).
- Works in dark and light themes, and at 1280×800 up to large screens.
- No network assets: everything ships in the app.
- Playful in tone: warm colours, gentle humour, characters with personality. It's not a dashboard.

## Deliverables for this pass

1. An interactive HTML mockup, reviewed with `lavish-axi`, saved at `docs/designs/cafe-view.html`.
   It has a live scene with about 10 fake agents in every state, and controls to trigger each
   transition (new ask, acknowledge, answer, archive, end). Characters can be simple SVG
   placeholders for now.
2. A character sheet for the 8 regulars, plus examples of generated patrons.
3. The café layout, with its named spots.
4. The theme plugin interface (what a theme provides), as a short spec section.
5. A one-page comparison of art approaches for the final characters: agent-drawn SVG, a free (CC0)
   character pack, or Rive state-machine animations. Cover the look, the effort, who has to author
   the art, the CPU cost and the app dependency.
6. Open questions for me, kept to a list at the end.

Fake data only: no real session names, paths or transcripts.
