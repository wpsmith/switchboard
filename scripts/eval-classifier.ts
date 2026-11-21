// Scores an ask classifier on the hand-labelled corpus (spec 6.4.1, Task G1), the way the app runs it: rules first,
// then the model for messages the rules didn't flag and at least MIN_MODEL_CHARS long.
//
//   node --experimental-strip-types scripts/eval-classifier.ts bedrock          # Claude Haiku 5.5, the AWS setup Claude Code uses
//   node --experimental-strip-types scripts/eval-classifier.ts bedrock anthropic.claude-haiku-4-5   # another Bedrock model
//   node --experimental-strip-types scripts/eval-classifier.ts ollama qwen3     # a model Ollama has
//
// Prints one JSON line: recall on the labelled asks, the flag rate, model calls, failed calls, median and p95 latency.
import { registerHooks } from 'node:module';
import ts from 'typescript';
import { readFileSync } from 'node:fs';

// The app's sources import each other without extensions (bundler style), and some use parameter properties,
// which strip-only mode refuses: resolve `./x` to `./x.ts`, and compile the app's .ts files with TypeScript.
registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (e) {
      if (!spec.startsWith('.')) throw e;
      return next(`${spec}.ts`, ctx);
    }
  },
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (!url.endsWith('.ts') || !url.includes('/src/')) return r;
    const js = ts.transpileModule(String(r.source), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: 'module', source: js.outputText, shortCircuit: true };
  }
});

const { detectByRules } = await import('../src/main/asks/rules.ts');
const { createClassifier, makeClient } = await import('../src/main/asks/classifier.ts');
const { MIN_MODEL_CHARS } = await import('../src/shared/defaults.ts');

const [provider, model] = process.argv.slice(2);
if (provider !== 'bedrock' && provider !== 'ollama') throw new Error('usage: eval-classifier.ts bedrock | ollama <model>');
if (provider === 'ollama' && !model) throw new Error('name the Ollama model');

const corpus: { text: string; isAsk: boolean }[] = JSON.parse(readFileSync(new URL('../tests/fixtures/agent-messages-corpus.json', import.meta.url), 'utf8'));
// A Bedrock model other than the app's goes through the app's own client and request, with only the model swapped
// (and `effort` left out, which Haiku 4.5 refuses).
const swap = (real = makeClient({ provider: 'bedrock' })) => ({
  messages: {
    create: (p: any, o?: { signal?: AbortSignal }) => {
      const { effort: _, ...output_config } = p.output_config ?? {};
      return real.messages.create({ ...p, model, output_config }, o);
    }
  }
});
const { classify } = createClassifier(provider === 'ollama' ? { provider, model } : { provider }, provider === 'bedrock' && model ? { client: swap() } : undefined);

let flagged = 0, caught = 0, failed = 0;
const ms: number[] = [];
for (const [i, m] of corpus.entries()) {
  let ask = detectByRules(m.text).isAsk;
  if (!ask && m.text.length >= MIN_MODEL_CHARS) {
    const t0 = performance.now();
    const v = await classify(m.text);
    ms.push(performance.now() - t0);
    if (v) ask = v.isAsk;
    else failed++;
  }
  if (ask) flagged++;
  if (ask && m.isAsk) caught++;
  process.stderr.write(`\r${i + 1}/${corpus.length}`);
}
process.stderr.write('\n');

ms.sort((a, b) => a - b);
const at = (p: number) => (ms.length ? Math.round(ms[Math.min(ms.length - 1, Math.ceil(p * ms.length) - 1)]) : null);
const asks = corpus.filter((m) => m.isAsk).length;
console.log(JSON.stringify({
  provider,
  model: model ?? 'anthropic.claude-haiku-5-5',
  messages: corpus.length,
  labelledAsks: asks,
  recall: +(caught / asks).toFixed(3),
  flagRate: +(flagged / corpus.length).toFixed(3),
  calls: ms.length,
  failed,
  medianMs: at(0.5),
  p95Ms: at(0.95)
}));
