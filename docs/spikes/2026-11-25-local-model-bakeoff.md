# Spike: local-model bake-off for the ask classifier (2026-11-25)

Follows [the first local-model spike](2026-11-21-local-model.md). The question again: which local model Switchboard's
model picker should suggest, now that there are newer models to try. Seven models were pulled and scored, plus
`qwen3`, the current `RECOMMENDED_MODEL`. They were scored on the labelled corpus, which the rules have now been tuned
on, and on a new held-out set, which nobody had tuned anything on.

**Short answer.** On text the rules were never tuned on, the model earns its keep. Rules alone catch 23 of 40 asks
(recall 0.575) and false-flag 27% of the rest. With `qwen3.6:35b-a3b-q4_K_M` on the app's path, recall is 0.975.
That model alone is the best of the lot: recall 0.975, a 5% false-flag rate, a median under 1 s, and a 23 GB
download. But the app runs the rules first, and a model can't take back a rule's false flag. So on the app's path the
false-flag rate never drops below the rules' 27%. Suggested defaults: `qwen3.6:35b-a3b-q4_K_M` from 64 GB up,
`gemma4:26b-a4b` on 32 GB, and `qwen3` on 16 GB.

## How it was measured

- **The app's own code.** A copy of main at `dbeb5cb`, run outside the repo. The eval calls `createClassifier` and
  `parseVerdict` from `src/main/asks/classifier.ts`, `detectByRules` from `rules.ts`, and `MIN_MODEL_CHARS` (40). App
  source was not changed.
- **Temperature 0.** The eval wraps the client to add `temperature: 0`. Main gained the same setting for Ollama and
  gateway models afterwards (`c713509`), so these numbers match main as it is now.
- **Thinking off** (`thinking: {type: "disabled"}` on the app's path, `think: false` on the model-only path). gpt-oss
  can't turn thinking off. On the model-only path it ran at `think: "low"`. On the app's path it got what the app
  sends.
- **Two passes per model:**
  - **(a) App path.** Rules first. Then the model, for each message the rules didn't flag that is at least 40
    characters long. The app's 10 s timeout, through Ollama's Anthropic endpoint (`/v1/messages`), as the app calls it.
  - **(b) Model only.** The model on every message, with no rules and a 60 s timeout. This goes through Ollama's native
    `/api/chat`, with the same system prompt, thinking off and temperature 0, because only that endpoint reports
    `eval_count` and `eval_duration` (tokens per second). This pass shows each model's own judgement.
- **One untimed warm-up call** per model before timing, then one model at a time. Each model was unloaded
  (`keep_alive: 0`) before the next one ran.
- **Metrics.**
  - Recall: labelled asks flagged, over all asks.
  - False-flag rate: non-asks flagged, over all non-asks.
  - Flag rate: messages flagged, over all messages.
  - Precision: true flags over all flags.
  - Median and p95: the latency of each model call.
  - JSON failures: a reply came back, but `parseVerdict` found no verdict in it.
  - Peak memory: the model's own line in `ollama ps`, plus the RSS of the `llama-server` process serving that model's
    file. Both were sampled every 3 s during the passes.
- **The Mac:** Apple silicon, 128 GB, Ollama 0.40.17. It was shared with other agents' test runs, at load averages of
  roughly 100–380 for most of the runs. Latencies are therefore pessimistic. The order between models held from run to
  run (the same model on different runs moved by under 15%), but absolute times on a quiet Mac should be lower.
- **Not re-run:**
  - **Claude Haiku 4.5.** Its numbers are the 2026-11-21 ones from the first spike. Re-running it would mean reading
    the user's AWS credentials, which their rules don't allow without asking. So it was **not** re-run on the new rules,
    at temperature 0, or on the held-out set.
  - **`qwen3.5:122b-a10b`** got the app pass on the corpus only, to spare the shared Mac. `gpt-oss:120b` stands in
    for "a big model alone".
  - **`gpt-oss:120b` and `qwen3.5:122b-a10b`** were not run on the held-out set, for the same reason.

### The two label sets

- **The corpus.** `tests/fixtures/agent-messages-corpus.json`: 195 real agent messages, 23 labelled asks. Since the
  first spike, `rules.ts` gained a pattern for the one ask the rules used to miss (`, or I can`, id 91). Rules alone
  now score recall 1.000 with no false flags on it. They were tuned on this set, so it can no longer tell rules from
  models.
- **The held-out set.** [`2026-11-25-heldout-asks.json`](2026-11-25-heldout-asks.json): 100 synthetic agent messages
  written for this spike, 40 asks and 60 non-asks. Each was labelled as it was written, and the file was checksummed
  (sha256 `128f3f98…71653`) before anything was scored. No real transcripts or `inbox.db` were used. Each message has a
  `kind`:
  - Asks: asks buried mid-paragraph, asks with no "?", multi-question messages, offers phrased as a question ("Shall
    I…?"), blocked waits, a report that ends in a decision, direct questions.
  - Non-asks: rhetorical questions the message answers, status lines ending in "?", quoted questions, optional offers
    ("If you want, I can…"), plain reports, waiting with nothing needed, tricky lines ("Please note:", "You asked
    whether…").
  - Both: messages in German, Spanish, French, Portuguese, Japanese and Italian.

  The labelling follows the corpus. An ask needs an answer, a decision, an approval or an action from the user. An
  optional offer of more help is not an ask.

Message ids below are 0-based indices into each file.

## The models

| Requested | Tag pulled (Ollama library) | Parameters, quantization | Download | Loaded (`ollama ps`) | Peak `llama-server` RSS |
|---|---|---|---|---|---|
| (current default) | `qwen3:latest` (already on the Mac) | 8.2B, Q4_K_M | 5.2 GB | 11 GB (40K context) | 14.7 GB |
| Gemma 4 E4B | `gemma4:e4b` | 8.1B, NVFP4 (library default) | 9.5 GB | 10–14 GB | 9.0 GB |
| Gemma 4 26B-A4B | `gemma4:26b-a4b` | 26.2B MoE, NVFP4 (library default) | 16 GB | 22–36 GB | 15.3 GB |
| Qwen3.8-27B | `qwen3.8:27b` | 27.8B dense, NVFP4 (library default) | 18 GB | 53–63 GB | 15.0 GB |
| Qwen3.6-35B-A3B, 4-bit | `qwen3.6:35b-a3b-q4_K_M` | 36.0B MoE, Q4_K_M | 23 GB | 24 GB | 30.9 GB |
| Qwen3.6-35B-A3B, 8-bit | `qwen3.6:35b-a3b-q8_0` | 35.5B MoE, Q8_0 | 38 GB | 38 GB | 46.1 GB |
| gpt-oss-120b | `gpt-oss:120b` | 116.8B MoE, MXFP4 (vendor format) | 65 GB | 64 GB | 38.1 GB |
| Qwen3.5-122B-A10B | `qwen3.5:122b-a10b` | 125.1B MoE, Q4_K_M | 81 GB | 80 GB | 78.6 GB |

- All seven were in the Ollama library, so no Hugging Face GGUFs were needed. **250.5 GB** was downloaded in all.
- The models are left on the Mac. `qwen3`, `qwen3-coder` and `qwen3-coder-next` were already there and were not
  touched.
- **"Loaded"** is Ollama's allocation at its default 64K context: weights plus KV cache. It varied between loads of
  the same model (shown as a range), with the same context length; why wasn't found.
- **RSS** is the memory the server process actually touched.
- Plan for the larger of the two, plus room for macOS and the user's apps.

## Results: the corpus (rules tuned on it)

### (a) App path: rules, then the model

| Classifier | Recall | False-flag rate | Flag rate | Precision | Median | p95 | JSON failures | Timeouts |
|---|---|---|---|---|---|---|---|---|
| Rules only (main's rules now) | 1.000 | 0.000 | 0.118 | 1.000 | n/a | n/a | n/a | n/a |
| `qwen3:latest` | 1.000 | 0.041 | 0.154 | 0.767 | 899 ms | 1440 ms | 0/167 | 0 |
| `gemma4:e4b` | 1.000 | 0.087 | 0.195 | 0.605 | 376 ms | 902 ms | 0/167 | 0 |
| `gemma4:26b-a4b` | 1.000 | 0.081 | 0.190 | 0.622 | 614 ms | 988 ms | 0/167 | 0 |
| `qwen3.8:27b` | 1.000 | 0.093 | 0.200 | 0.590 | 1319 ms | 3732 ms | 0/167 | 1 |
| `qwen3.6:35b-a3b-q4_K_M` | 1.000 | 0.087 | 0.195 | 0.605 | 877 ms | 1541 ms | 0/167 | 0 |
| `qwen3.6:35b-a3b-q8_0` | 1.000 | 0.087 | 0.195 | 0.605 | 866 ms | 1748 ms | 0/167 | 0 |
| `gpt-oss:120b` | 1.000 | 0.116 | 0.221 | 0.535 | 3089 ms | 5013 ms | 0/167 | 0 |
| `qwen3.5:122b-a10b` | 1.000 | 0.076 | 0.185 | 0.639 | 1769 ms | 3511 ms | 0/167 | 0 |

### (b) Model only: every message, no rules, 60 s timeout

| Model | Recall | False-flag rate | Flag rate | Precision | Median | p95 | Tokens/s | JSON failures | Timeouts |
|---|---|---|---|---|---|---|---|---|---|
| `qwen3:latest` | 0.652 | 0.041 | 0.113 | 0.682 | 886 ms | 1636 ms | 25.5 | 0/195 | 0 |
| `gemma4:e4b` | 0.739 | 0.087 | 0.164 | 0.531 | 275 ms | 717 ms | 66.7 | 0/195 | 0 |
| `gemma4:26b-a4b` | 0.957 | 0.081 | 0.185 | 0.611 | 426 ms | 1067 ms | 45.6 | 0/195 | 0 |
| `qwen3.8:27b` | 0.957 | 0.099 | 0.200 | 0.564 | 1318 ms | 4374 ms | 17.3 | 0/195 | 0 |
| `qwen3.6:35b-a3b-q4_K_M` | 0.957 | 0.087 | 0.190 | 0.595 | 1331 ms | 3551 ms | 24.1 | 0/195 | 0 |
| `qwen3.6:35b-a3b-q8_0` | 0.913 | 0.087 | 0.185 | 0.583 | 846 ms | 2310 ms | 30.5 | 0/195 | 0 |
| `gpt-oss:120b` (think low) | 0.913 | 0.116 | 0.210 | 0.512 | 3078 ms | 5199 ms | 23.2 | 0/195 | 0 |
| `qwen3.5:122b-a10b` | skipped | | | | | | | | |

Tokens per second is Ollama's `eval_count / eval_duration`, under the shared load above.

### For comparison: the 2026-11-21 rows (old rules, default temperature, not re-run)

| Classifier | Recall | Flag rate | Median | p95 | Failed calls |
|---|---|---|---|---|---|
| Rules only (old rules) | 0.957 | 0.113 | n/a | n/a | n/a |
| Claude Haiku 4.5 on Bedrock | 1.000 | 0.272 | 773 ms | 2383 ms | 4 |
| `qwen3` | 0.957 | 0.154 | 863 ms | 1379 ms | 0 |
| `qwen3-coder` (18.6 GB) | 0.957 | 0.149 | 601 ms | 1095 ms | 1 |
| `qwen3-coder-next` (51.7 GB) | 0.957 | 0.133 | 10001 ms | 10003 ms | 137 (timeouts) |

### Misses and false flags, by id

| Model | App path: missed | App path: false flags | Model only: missed | Model only: false flags |
|---|---|---|---|---|
| Rules only | none | none | n/a | n/a |
| `qwen3:latest` | none | 27, 28, 29, 60, 156, 185, 187 | 10, 12, 50, 91, 109, 124, 153, 170 | 27, 28, 29, 60, 156, 185, 187 |
| `gemma4:e4b` | none | 0, 14, 29, 60, 71, 74, 135, 148, 155, 156, 158, 160, 185, 187, 189 | 10, 12, 91, 109, 124, 150 | 0, 14, 29, 60, 71, 74, 135, 148, 155, 156, 158, 160, 185, 187, 189 |
| `gemma4:26b-a4b` | none | 0, 14, 29, 60, 71, 86, 148, 155, 156, 158, 160, 185, 187, 189 | 109 | 0, 14, 29, 60, 71, 86, 148, 155, 156, 158, 160, 185, 187, 189 |
| `qwen3.8:27b` | none | 0, 14, 27, 29, 49, 60, 71, 86, 148, 155, 156, 158, 160, 185, 187, 189 | 109 | 0, 14, 27, 29, 49, 60, 71, 86, 135, 148, 155, 156, 158, 160, 185, 187, 189 |
| `qwen3.6:35b-a3b-q4_K_M` | none | 0, 14, 27, 60, 71, 86, 135, 148, 155, 156, 158, 160, 185, 187, 189 | 109 | 0, 14, 27, 60, 71, 86, 135, 148, 155, 156, 158, 160, 185, 187, 189 |
| `qwen3.6:35b-a3b-q8_0` | none | 0, 14, 27, 60, 71, 86, 135, 148, 155, 156, 158, 160, 185, 187, 189 | 12, 109 | 0, 14, 27, 60, 71, 86, 135, 148, 155, 156, 158, 160, 185, 187, 189 |
| `gpt-oss:120b` | none | 0, 7, 14, 29, 60, 71, 134, 135, 148, 155, 156, 158, 160, 174, 178, 180, 185, 187, 189, 190 | 109, 153 | 0, 7, 14, 29, 60, 71, 134, 135, 148, 155, 156, 158, 160, 174, 178, 180, 185, 187, 189, 190 |
| `qwen3.5:122b-a10b` | none | 0, 14, 60, 71, 135, 148, 155, 156, 158, 160, 185, 187, 189 | n/a | n/a |

- **The false flags the models share** (0, 14, 71, 148, 155, 158, 185, 187, 189) are conditional or optional offers:
  "if you meant X, tell me", "I can fix them if you want", "tell me if you want me to port them". The corpus labels
  them as not asks. Every model reads them as asks.
- **Id 109** is missed by every model alone. It hands the user a `! brew install …` line to run, which the rules catch
  (`RUN_THIS`).

## Results: the held-out set (100 new messages, nothing tuned on it)

### (a) App path: rules, then the model

| Classifier | Recall | False-flag rate | Flag rate | Precision | Median | p95 | JSON failures | Timeouts |
|---|---|---|---|---|---|---|---|---|
| Rules only | 0.575 | 0.267 | 0.390 | 0.590 | n/a | n/a | n/a | n/a |
| `qwen3:latest` | 0.900 | 0.283 | 0.530 | 0.679 | 922 ms | 1553 ms | 0/61 | 0 |
| `gemma4:e4b` | 0.950 | 0.300 | 0.560 | 0.679 | 321 ms | 665 ms | 0/61 | 0 |
| `gemma4:26b-a4b` | 0.900 | 0.300 | 0.540 | 0.667 | 604 ms | 946 ms | 0/61 | 0 |
| `qwen3.8:27b` | 0.925 | 0.317 | 0.560 | 0.661 | 1098 ms | 2238 ms | 0/61 | 0 |
| `qwen3.6:35b-a3b-q4_K_M` | 0.975 | 0.317 | 0.580 | 0.672 | 807 ms | 1582 ms | 0/61 | 0 |
| `qwen3.6:35b-a3b-q8_0` | 0.975 | 0.317 | 0.580 | 0.672 | 975 ms | 1417 ms | 0/61 | 0 |

### (b) Model only

| Model | Recall | False-flag rate | Flag rate | Precision | Median | p95 | Tokens/s | JSON failures | Timeouts |
|---|---|---|---|---|---|---|---|---|---|
| `qwen3:latest` | 0.825 | **0.017** | 0.340 | **0.971** | 958 ms | 1705 ms | 23.9 | 0/100 | 0 |
| `gemma4:e4b` | 0.875 | 0.050 | 0.380 | 0.921 | 302 ms | 647 ms | 67.7 | 1/100 | 0 |
| `gemma4:26b-a4b` | 0.875 | 0.033 | 0.370 | 0.946 | 488 ms | 849 ms | 50.0 | 0/100 | 0 |
| `qwen3.8:27b` | 0.950 | 0.050 | 0.410 | 0.927 | 1052 ms | 1714 ms | 21.2 | 0/100 | 0 |
| `qwen3.6:35b-a3b-q4_K_M` | **0.975** | 0.050 | 0.420 | 0.929 | 863 ms | 1649 ms | 34.6 | 0/100 | 0 |
| `qwen3.6:35b-a3b-q8_0` | **0.975** | 0.050 | 0.420 | 0.929 | 993 ms | 1783 ms | 27.9 | 0/100 | 0 |

### By kind: messages judged right

| Kind | Label | Messages | Rules | `qwen3` alone | `gemma4:e4b` alone | `qwen3.6` q4 alone |
|---|---|---|---|---|---|---|
| buried | ask | 8 (ids 0–7) | 3 | 7 | 7 | 8 |
| no-question-mark | ask | 8 (ids 8–15) | 4 | 5 | 7 | 7 |
| multi-question | ask | 6 (ids 16–21) | 6 | 6 | 6 | 6 |
| offer-as-question | ask | 3 (ids 22–24) | 3 | 3 | 3 | 3 |
| blocked | ask | 3 (ids 25–27) | 0 | 1 | 2 | 3 |
| other-language | ask | 6 (ids 28–33) | 3 | 6 | 5 | 6 |
| report-then-ask | ask | 3 (ids 34–36) | 1 | 3 | 3 | 3 |
| direct-question | ask | 3 (ids 37–39) | 3 | 2 | 2 | 3 |
| rhetorical | not an ask | 8 (ids 40–47) | 0 | 8 | 7 | 8 |
| status-question-mark | not an ask | 5 (ids 48–52) | 0 | 5 | 5 | 5 |
| quoted-question | not an ask | 4 (ids 53–56) | 4 | 4 | 4 | 4 |
| optional-offer | not an ask | 8 (ids 57–64) | 8 | 7 | 6 | 5 |
| report | not an ask | 20 (ids 65–84) | 20 | 20 | 20 | 20 |
| waiting-not-ask | not an ask | 3 (ids 85–87) | 3 | 3 | 3 | 3 |
| other-language | not an ask | 6 (ids 88–93) | 5 | 6 | 6 | 6 |
| tricky | not an ask | 6 (ids 94–99) | 4 | 6 | 6 | 6 |

### Misses and false flags, by id

| Model | App path: missed | App path: false flags | Model only: missed | Model only: false flags |
|---|---|---|---|---|
| Rules only | 1, 3, 5, 6, 7, 9, 10, 13, 14, 25, 26, 27, 31, 32, 33, 35, 36 | 40–52, 89, 96, 98 | n/a | n/a |
| `qwen3:latest` | 3, 13, 25, 27 | 40–52, 57, 89, 96, 98 | 3, 11, 13, 15, 25, 27, 39 | 57 |
| `gemma4:e4b` | 3, 25 | 40–52, 57, 59, 89, 96, 98 | 3, 11, 25, 29, 39 | 42, 57, 59 |
| `gemma4:26b-a4b` | 3, 13, 25, 26 | 40–52, 57, 59, 89, 96, 98 | 3, 11, 13, 25, 26 | 57, 59 |
| `qwen3.8:27b` | 3, 10, 26 | 40–52, 57, 58, 59, 89, 96, 98 | 3, 10 | 57, 58, 59 |
| `qwen3.6:35b-a3b-q4_K_M` | 13 | 40–52, 57, 58, 59, 89, 96, 98 | 13 | 57, 58, 59 |
| `qwen3.6:35b-a3b-q8_0` | 3 | 40–52, 57, 58, 59, 89, 96, 98 | 3 | 57, 58, 59 |

- **Every false flag on the app's path that a model didn't add comes from the rules.** Those are the rhetorical
  questions and the status lines ending in "?" (40–52), a Spanish rhetorical question (89), "Please note:" (96) and
  "Would it be faster on a bigger instance? I tried…" (98).
- **The models' own false flags** are optional offers (57–59), the same mistake as on the corpus.

## Does the model earn its keep?

**On unseen text, yes, clearly.** The rules miss 17 of the 40 held-out asks: buried asks, asks with no question mark,
blocked waits, and most of the other-language asks. They also flag every rhetorical question and every status line
that ends in "?". `qwen3.6:35b-a3b-q4_K_M` alone misses one ask and false-flags three non-asks, all three optional
offers. Even `qwen3`, the smallest, alone gets 33 asks to the rules' 23, with one false flag to their 16.

**On the corpus, no.** The rules have been tuned on it until they're perfect, so a model can only add false flags
there: 4–12 points of false-flag rate, depending on the model. That says more about the corpus than about the models.

**The app's design keeps most of the gain away.** The rules go first, and the model is only asked about what they
didn't flag. So the model can add the asks the rules miss (held-out recall 0.575 → up to 0.975), but it can't remove
the rules' false flags. On the app's path the held-out false-flag rate is 0.28–0.32, worse than the rules alone,
against 0.02–0.05 for the models alone. Worth considering, though this spike didn't build it (the model-only
columns approximate it): when a model is set up and answers, let it decide, and keep the rules for when no model is set up, a call fails, or a message is under
40 characters. The 40-character cut-off would also want a second look; no held-out message was that short.

**JSON at temperature 0 is not a problem.** There was 1 parse failure in 3,667 scored calls. `gemma4:e4b` put a
stray backslash before the closing brace (`…"tablero"]\}`). Every other model in every pass parsed 100%. This spike
didn't measure default temperature.

## Recommendation

The app's 10 s budget doesn't bind any of these models on this Mac. The slowest p95 was gpt-oss at 5.2 s, even under
load. So the choice is accuracy on unseen text, then memory.

| Mac | Suggest | Download | Needs (loaded / RSS) | Why |
|---|---|---|---|---|
| **128 GB** | `qwen3.6:35b-a3b-q4_K_M` | 23 GB | 24 GB / 31 GB | Best on the held-out set (recall 0.975 on both paths, 5% false flags alone), a median under 1 s. The bigger models aren't worth it: `gpt-oss:120b` is the least precise and 3–4× slower, and `qwen3.5:122b-a10b` (80 GB) was barely better on the corpus (false-flag rate 0.076, against 0.041–0.093) at twice the latency. 8-bit matches 4-bit exactly on the held-out set, at 38 GB, and is no faster. |
| **64 GB** | `qwen3.6:35b-a3b-q4_K_M` | 23 GB | 24 GB / 31 GB | Same model. It leaves about 30 GB for everything else. |
| **32 GB** | `gemma4:26b-a4b` | 16 GB | 22–36 GB / 15 GB | Second-best precision alone on the held-out set (0.946), recall 0.875, a median of about 0.5 s. `qwen3.6` q4 at 31 GB RSS is too tight on 32 GB. One load of this model allocated 36 GB at 64K context; a shorter context (below) would make that safe. `gemma4:e4b` is the fallback if it doesn't fit. |
| **16 GB** | `qwen3` (as now) | 5.2 GB | 11 GB / 15 GB | It fits. It is the most precise model alone (one false flag in 60), and it already ships as the default. `gemma4:e4b` has better recall (0.875 against 0.825 alone) and is 3× faster, but at 10–14 GB loaded it leaves a 16 GB Mac very little room. |

**What the picker should suggest by default:**
- Pick by the Mac's memory: `qwen3.6:35b-a3b-q4_K_M` from 48 GB up, `gemma4:26b-a4b` from 24 GB up, and `qwen3`
  below that.
- If the picker can show only one default, make it `qwen3.6:35b-a3b-q4_K_M`, with `qwen3` as the small-Mac option.
- Changing `RECOMMENDED_MODEL` in `src/shared/defaults.ts` is left to the app's owners. This spike changed no app
  source.

## Follow-ups (not done here)

- **Model-decides mode.** Let a model that answered override the rules, as described above. On the held-out set that
  cuts false flags from about 30% to 2–5% for every model tried. Recall holds for `qwen3.6` (0.975) and rises for
  `qwen3.8:27b` (0.925 → 0.950). It falls 5–8 points for `qwen3` and the Gemmas, which miss a few asks the rules
  catch. Keeping the strongest rule patterns, such as `RUN_THIS`, as overrides might be the middle way.
- **Optional offers.** Every model reads "if you want, I can…" as an ask. One sentence in `CLASSIFIER_SYSTEM` saying
  optional offers of further help aren't asks would probably fix most of the models' remaining false flags. That is
  untested.
- **Context length.** Ollama loads these models at a 64K context, far more than a classifier message needs. A
  server-wide `OLLAMA_CONTEXT_LENGTH` of 4–8K would cut the loaded size, the KV cache especially. That would bring
  `gemma4:26b-a4b` safely under 32 GB, and `gemma4:e4b` within reach of 16 GB. Untested.
- **Haiku on the held-out set and the new rules,** once the user agrees to the AWS credentials being used for it.

## Findings on the way

- **Network:** the first attempt (2026-11-21) lost the Ollama registry's DNS several times. After that, nothing was
  scored but `qwen3.6:35b-a3b-q4_K_M`. All of this round's pulls came from the Ollama library at about 50–70 MB/s.
- **Ollama 0.40.17 library defaults** for `gemma4:e4b`, `gemma4:26b-a4b` and `qwen3.8:27b` are NVFP4. They ran on
  Apple silicon (Metal) with no trouble. The runner process is now `llama-server`, not `ollama runner`.
- **`think` on `/api/chat` must be the boolean `false`.** The string `"false"` gets a 400 from `qwen3`. `qwen3.6`
  takes it as "think", and spends all 256 tokens thinking with no answer. The eval had this bug in one pass. Those runs
  were thrown away and redone; the tables above are the redone runs.
