// The one Ollama container setup the model integration tests share (the int-model step, vitest.int.config.ts):
// ollama/ollama pinned (the 0.40.17 tag, or else the 0.32.14 image by digest, whichever Docker already has; nothing
// is pulled from Docker Hub here), capped at THREADS CPUs and one request at a time, with qwen3:0.6b from a named
// volume (only the first run downloads it) and a THREADS-thread copy of it, loaded once and kept loaded.
// llama.cpp starts a thread per core and spins them; with the other suites holding the cores, two of these containers
// took the Docker VM's 18 CPUs (load 320) and a one-token reply took minutes.
import { execFileSync } from 'node:child_process';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

/** Never `latest`: a tag that moves. The digest is Ollama 0.32.14, for a Mac that can't reach Docker Hub for 0.40.17. */
export const OLLAMA_IMAGES = ['ollama/ollama:0.40.17', 'ollama/ollama@sha256:9d30908e41144b1f1da89b9d8e33c07e4aeb43ff41a8660241b1686e2cc330ad'];
export const OLLAMA_MODEL = 'qwen3:0.6b';
/** The copy the tests ask for: OLLAMA_MODEL with num_thread THREADS. */
export const GATE_MODEL = 'sb-gate-qwen3:0.6b', THREADS = 4;

const cached = (image: string) => {
  try {
    execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
export const dockerUp = (() => {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
})();
/** The pinned image Docker has, or undefined (no Docker, or neither is cached): the tests then use their stubs. */
export const OLLAMA_IMAGE = dockerUp ? OLLAMA_IMAGES.find(cached) : undefined;

/** Starts the container, makes GATE_MODEL, and loads it with a one-token reply. `base` has no trailing slash. */
export async function startOllama(): Promise<{ c: StartedTestContainer; base: string }> {
  if (!OLLAMA_IMAGE) throw new Error('no pinned ollama image in Docker');
  const c = await new GenericContainer(OLLAMA_IMAGE)
    .withExposedPorts(11434)
    .withEnvironment({ OLLAMA_KEEP_ALIVE: '-1', OLLAMA_NUM_PARALLEL: '1', OLLAMA_MAX_LOADED_MODELS: '1' }) // loaded once, kept through the retries
    .withResourcesQuota({ cpu: THREADS })
    .withBindMounts([{ source: 'sb-insights-ollama-models', target: '/root/.ollama' }])
    .withWaitStrategy(Wait.forHttp('/api/version', 11434))
    .start();
  const have = await c.exec(['ollama', 'list']); // pull only what the volume lacks: no registry call otherwise
  const pull = have.output.includes(OLLAMA_MODEL) ? have : await c.exec(['ollama', 'pull', OLLAMA_MODEL]);
  if (pull.exitCode !== 0) throw new Error(`ollama pull ${OLLAMA_MODEL} failed: ${pull.output.slice(-500)}`);
  const made = await c.exec(['sh', '-c', `printf 'FROM ${OLLAMA_MODEL}\\nPARAMETER num_thread ${THREADS}\\n' > /tmp/Modelfile && ollama create ${GATE_MODEL} -f /tmp/Modelfile`]);
  if (made.exitCode !== 0) throw new Error(`ollama create ${GATE_MODEL} failed: ${made.output.slice(-500)}`);
  const base = `http://127.0.0.1:${c.getMappedPort(11434)}`;
  const t0 = performance.now();
  const r = await fetch(`${base}/api/generate`, { method: 'POST', body: JSON.stringify({ model: GATE_MODEL, prompt: 'hi', stream: false, options: { num_predict: 1 } }) });
  if (!r.ok) throw new Error(`loading ${GATE_MODEL} failed: ${r.status}`);
  process.stderr.write(`ollama-container: ${OLLAMA_IMAGE}, ${GATE_MODEL} (${THREADS} threads) loaded in ${Math.round(performance.now() - t0)} ms\n`);
  return { c, base };
}
