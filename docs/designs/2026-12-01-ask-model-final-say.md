# Ask detection: the model has the final say, and the default model is picked by memory (2026-12-01)

Approved by the user. Follows the bake-off, [docs/spikes/2026-11-25-local-model-bakeoff.md](../spikes/2026-11-25-local-model-bakeoff.md):
on text the rules were never tuned on, rules first left a 27% false-flag rate that a model couldn't take back.

## 1. The model has the final say

`AskDetector.onEntry` (src/main/asks/detector.ts) today runs `detectByRules`, and only asks the model about a message
the rules didn't flag. From now on:

- **An agent text message at least `MIN_MODEL_CHARS` (40) long goes to the model**, whether the rules flagged it or not.
  When the model answers with a verdict, the verdict decides: whether it's an ask, whether it's blocked, and its
  options. That includes clearing a rule's false flag.
- **The rules' answer stands** when there's no model (provider off, no local model chosen), the call fails or times
  out (10 s), the reply has no verdict (`parseVerdict` null), or the message is under 40 characters. That is exactly
  what `ClassifyFn` returning null or throwing already means, so `classifier.ts` doesn't change, and
  `Snapshot.classifierStatus` 'rules-only' keeps its meaning.
- **The question sentence and context** still come from the rules' split (`splitQuestion`), which falls back to the
  whole message when the rules found no question sentence, as a model-only ask does today.

### What a model never overrides

These aren't guesses about prose, so they don't go through the model at all:

- **Permission and trust screens, and the permission Notification hook** (`onScreen`, `onHook`): Claude Code's own
  menu, read from the screen. They never reached the classifier and still don't.
- **AskUserQuestion menus** (`question-prompt` asks, from the tool use in the transcript): a structured question.
  They are raised beside any text verdict, as now.
- **Failure asks** (an API error, then idle): structural.
- **A `! command` for the user to run** (`RUN_THIS` in rules.ts): Claude Code's way of asking the user to run a
  command at its prompt. In the bake-off every model alone missed it (corpus id 109). When it matches, the model isn't
  asked and the rules' ask stands. `detectByRules` now reports it as `runThis`.

### What else relies on rules first, and what changes

- **The first-launch import** stays rules only (`rulesOnly`), so it doesn't make thousands of calls. The background
  re-check after it still only sends messages the rules didn't flag, so it can add a missed ask but doesn't clear an
  imported rule flag. Imported asks over 48 h old come in handled anyway. Re-checking flagged imports too is a
  follow-up if it's wanted.
- **Latency.** A rule-flagged ask used to appear at once; now it appears when the model answers (a median under 1 s
  in the bake-off, 10 s at worst, then the rules' answer). The thread itself is never held back (Ruling 16), as
  before.
- **Went-ahead and blocked.** Unchanged: a non-blocked ask with no tool calls in the same message still flips to
  blocked on idle.

## 2. The default model is picked by memory

`RECOMMENDED_MODEL` in src/shared/defaults.ts (always `qwen3`) becomes `recommendedModel(bytes)`:

| Memory (`os.totalmem()`, GiB) | Suggested model |
|---|---|
| 64 and up | `qwen3.6:35b-a3b-q4_K_M` |
| 32 and up | `gemma4:26b-a4b` |
| less | `qwen3` |

- `LocalModels.view()` (src/main/models/setup.ts) adds it to `Snapshot.modelSetup` as `recommended`, so the setup
  card's download and Settings → Model settings list it first, with its reason: "Recommended. Picked for 64 GB of
  memory: …".
- It is only a suggestion. Nothing writes `classifier.model`; a model the user set, or picked with Use or Download,
  is never replaced.
- Insights grouping (`pickInsightsModel`) keeps its own last resort, `qwen3` when Ollama has it: it already prefers
  the local ask-detection model, which is the suggested one once it's downloaded.

## Testing

- Unit (TDD): the detector with a mock `ClassifyFn` (a model no clears a rule flag, a model yes sets blocked and
  options, null or a throw keeps the rules' answer, short messages and `! command` skip the model, screens and
  question prompts untouched); `recommendedModel` at each threshold; `LocalModels.view()` with an injected memory size.
- The int-model Testcontainers Ollama tests cover the classifier's client path, which doesn't change. qwen3:0.6b is
  too weak for a stable verdict on a chosen message, so no detector test runs against it.
- The bake-off's held-out set, re-run on the new app path with `qwen3.6:35b-a3b-q4_K_M`.

## Result: the held-out set on the new path (2026-12-01)

`scripts/eval-classifier.ts`, now run through `AskDetector`, with `qwen3.6:35b-a3b-q4_K_M` on the local Ollama.

| Path | Recall | False-flag rate | Misses | False flags |
|---|---|---|---|---|
| Rules only | 0.575 | 0.267 | 17 | 40–52, 89, 96, 98 |
| Rules first, then the model (bake-off) | 0.975 | 0.317 | 13 | 40–52, 57–59, 89, 96, 98 |
| **The model has the final say** | **0.975** | **0.050** | 13 | 57, 58, 59 |

- Every rule false flag (rhetorical questions, status lines ending in "?", "Please note:") is cleared. The three left
  are the model's own: optional offers.
- One clean run on 2026-12-02 with the model already loaded: 99 calls, none failed, median 1.2 s, p95 2.3 s.
- **Cold start.** A cold load of this model took 20.7 s (Ollama 0.40.18), longer than the 10 s call timeout. Run cold,
  every call timed out and fell back to the rules, and the model never finished loading, so the run scored like rules
  alone. Fixed in this branch (section 3).

## 3. Warm-up and keep_alive (the cold-start fix)

Now that the model has the final say, a cold model means it never gets a say. In `createClassifier`:

- **Warm-up.** `warm()` sends one `POST /api/generate {model, keep_alive}` with no prompt, which only loads the model,
  in the background with a 90 s limit. Core calls it at start, when the classifier settings change, and when the
  model setup changes (an automatically chosen Ollama is only in force once it has been found). It runs once per
  setup, so calling it often costs nothing. Nothing waits on it.
- **While it's under way,** calls return null at once: the rules' answer, with no 10 s call stacked behind the load.
  The status is 'rules-only' meanwhile, so the first-launch re-check pauses rather than dropping messages, and picks up
  on the next poll.
- **A call that times out** starts a warm-up again: the model unloaded after `keepAlive`, or is still loading. Other
  failures (Ollama not running, a 404) don't, as a warm-up wouldn't help.
- **A failed warm-up** counts as a failed call (rules only until a call succeeds); calls then carry on as before.
- **keep_alive.** Each call to Ollama sends `keep_alive`, `classifier.keepAlive`, default `30m`. Not `-1`, which keeps
  the model loaded for good: 24 GB held all day ran this Mac out of swap before. A value Ollama would refuse, or a
  negative one, is `30m`.
