# Spike: a local ask classifier through Ollama (2026-11-21)

Spec 6.4.1, "Local model", and Task G1. The question: which local model to recommend in the picker. It is scored against
Haiku on the hand-labelled corpus (`tests/fixtures/agent-messages-corpus.json`, 195 agent messages, 23 labelled asks).

## How it was measured

`scripts/eval-classifier.ts` runs the app's own path: the rules first, then the classifier (`createClassifier`, with
its prompt, its 10 s timeout and its lenient JSON parsing) for every message the rules didn't flag that is at least
`MIN_MODEL_CHARS` (40) long. That is 168 model calls per run. A failed or timed-out call leaves the rules' answer, as in
the app.

```
node --experimental-strip-types scripts/eval-classifier.ts ollama qwen3
node --experimental-strip-types scripts/eval-classifier.ts bedrock anthropic.claude-haiku-4-5
```

- **Recall:** labelled asks flagged (by the rules or the model), over all 23.
- **Flag rate:** messages flagged, over all 195.
- **Latency:** each model call, start to verdict. The median and the 95th percentile.

The Mac: Apple silicon, 128 GB. Ollama 0.40.17, with the models it already had. No models were pulled for this.

## Results

| Classifier | Recall | Flag rate | Median | p95 | Failed calls |
|---|---|---|---|---|---|
| Rules only (no model) | 0.957 | 0.113 | n/a | n/a | n/a |
| Claude Haiku 4.5 on Bedrock (stand-in for Haiku 5.5, see below) | **1.000** | 0.272 | 773 ms | 2383 ms | 4 |
| `qwen3` (8.2B, Q4_K_M, 5.2 GB) | 0.957 | 0.154 | 863 ms | 1379 ms | 0 |
| `qwen3-coder` (30.5B, Q4_K_M, 18.6 GB) | 0.957 | 0.149 | 601 ms | 1095 ms | 1 |
| `qwen3-coder-next` (79.7B, Q4_K_M, 51.7 GB) | 0.957 | 0.133 | 10001 ms | 10003 ms | 137 (timeouts) |

The bar (spec 6.4.1): recall within 0.02 of Haiku's, a flag rate no more than 3 points above Haiku's, and a median call
under 2 s.

| Model | Recall ≥ 0.980 | Flag rate ≤ 0.302 | Median < 2 s |
|---|---|---|---|
| `qwen3` | no: 0.957, misses by 0.043 | yes | yes |
| `qwen3-coder` | no: 0.957, misses by 0.043 | yes | yes |
| `qwen3-coder-next` | no: 0.957, misses by 0.043 | yes | no: most calls time out |

## The pick: `qwen3`

No local model meets the recall bar. Each misses it by 0.043, which is one ask out of 23. The ask that only Haiku
catches is the one the rules also miss: a message that ends "Commit and push them there, or I can copy them over as a
patch. … The originals stay on `<host>` unless you tell me to delete them." It offers a choice without asking a
question.

Recommended anyway: `qwen3` (`RECOMMENDED_MODEL` in `src/shared/defaults.ts`).

- It ties the other local models on recall.
- Its flag rate is 0.5 points above `qwen3-coder`'s, but far below Haiku's: 0.154 against 0.272.
- Its median is under 1 s.
- It is a 5.2 GB download that fits a 16 GB Mac. `qwen3-coder` is 18.6 GB and needs about 32 GB.
- `qwen3-coder-next` is too slow for the 10 s timeout on this Mac: 137 of 168 calls timed out.

So locally, the model adds false alarms but no extra caught asks over the rules on this corpus. Haiku's one extra catch
costs 31 extra flags (0.272 against the rules' 0.113). Better recall needs either a model that reads "unless you tell me"
offers as asks, or a rule for them. That is left for later.

## Findings on the way

- **Ollama's Anthropic API (checked live, 0.40.17):** `POST /v1/messages` works through the Anthropic SDK with
  `baseURL: http://127.0.0.1:11434` and any API key. `thinking: {type: "disabled"}` is honoured (with qwen3, thinking on
  took 11.8 s and wrote prose; off, it took 1 s). `output_config.format` is **not** honoured: the model answers in prose.
  So for Ollama, the system prompt asks for JSON, and `parseVerdict` takes the first JSON object with a boolean `is_ask`.
- **The structured-output schema needs `additionalProperties: false`.** Bedrock answered every classifier call with a
  400 until it was added. That means the Bedrock classifier never worked before this change, and every call fell back to
  rules only. Fixed in `src/main/asks/classifier.ts`.
- **`anthropic.claude-haiku-5-5` returned 404 ("model does not exist")** on Bedrock Mantle in us-west-2 for the
  account this Mac uses, as did `anthropic.claude-sonnet-5-5`. `anthropic.claude-haiku-4-5` answered. So Haiku 4.5 stands
  in for Haiku 5.5 above. The script swaps only the model (and leaves out `effort`, which Haiku 4.5 refuses). The app's
  Bedrock model is unchanged; it is still Haiku 5.5, which this account can't reach yet.
- **Running the Bedrock eval:** from the agent's sandbox, Homebrew's `node` couldn't open outbound connections (EBADF),
  while `curl` and Electron's Node could. So the Bedrock runs used Electron's Node:
  `ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron scripts/eval-classifier.ts bedrock anthropic.claude-haiku-4-5`.
  Local Ollama runs used `node --experimental-strip-types` as written.
- **Hugging Face:** `GET /api/models?search=<q>&filter=gguf&sort=downloads&limit=20` and `GET /api/models/<id>` need no
  account. Quantizations come from the `.gguf` file names (`siblings[].rfilename`). unsloth names its quantizations
  `UD-Q4_K_M` and so on, which is the tag `hf.co/<id>:UD-Q4_K_M` takes. Split files (`-00001-of-00002`), sub-folders,
  and `mmproj`, `imatrix` and `mtp` files are handled. The fixtures in `tests/fixtures/hf/` were recorded live.
