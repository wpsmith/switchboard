// Runs the app's TypeScript under plain Node (scripts/eval-classifier.ts, scripts/demo-web.ts). The app's sources
// import each other without extensions (bundler style), and some use parameter properties, which strip-only mode
// refuses: resolve `./x` to `./x.ts` (or `./x/index.ts`), and compile the app's .ts files with TypeScript.
import { registerHooks } from 'node:module';
import ts from 'typescript';

registerHooks({
  resolve(spec, ctx, next) {
    // electron-vite's worker factory. ponytail: a stub, since no script here starts a worker (FakeCore's transcript
    // search does, and only for a fixture with search.transcripts); run the worker with these hooks if one ever needs it.
    if (spec.endsWith('?nodeWorker')) return { url: `data:text/javascript,export default () => { throw new Error(${JSON.stringify(`${spec} needs electron-vite`)}); }`, shortCircuit: true };
    try {
      return next(spec, ctx);
    } catch (e) {
      if (!spec.startsWith('.')) throw e;
      try {
        return next(`${spec}.ts`, ctx);
      } catch {
        return next(`${spec}/index.ts`, ctx); // a folder: ./search is ./search/index.ts
      }
    }
  },
  load(url, ctx, next) {
    const r = next(url, ctx);
    if (!url.endsWith('.ts') || !url.includes('/src/')) return r;
    const js = ts.transpileModule(String(r.source), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
    return { format: 'module', source: js.outputText, shortCircuit: true };
  }
});
