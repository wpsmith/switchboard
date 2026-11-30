// The JSON editor: Monaco with only its JSON language, loaded lazily by views/claude-settings.ts
// (`await import('../claude/monaco')`) so it lands in its own chunk. Its two workers are bundled by Vite
// (`?worker`) and load from the app's own files; schemas come only from main (enableSchemaRequest: false).
import * as monaco from 'monaco-editor/editor/editor.api';
import { getWorker as jsonWorker, jsonDefaults } from 'monaco-editor/languages/features/json/register';
// editor.api is the bare editor: the JSON mode only loads these contributions lazily, after an editor exists,
// so the ones this screen uses are imported here. No language but JSON.
import 'monaco-editor/editor/browser/coreCommands';
import 'monaco-editor/editor/contrib/suggest/browser/suggestController';
import 'monaco-editor/editor/contrib/hover/browser/hoverContribution';
import 'monaco-editor/editor/contrib/find/browser/findController';
import 'monaco-editor/editor/contrib/folding/browser/folding';
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching';
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard';
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu';
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations';
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations';
import 'monaco-editor/editor/contrib/comment/browser/comment';
import 'monaco-editor/editor/contrib/gotoError/browser/gotoError';
import 'monaco-editor/features/codicon/register'; // the package maps every subpath to .js, so not the .css itself
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import { themeFromCss } from './theme';
import { allowsSpecifier, ruleListAt, toolNames } from './rule-complete';

self.MonacoEnvironment = { getWorker: (_id, label) => (label === 'json' ? new JsonWorker() : new EditorWorker()) };

export interface Marker { line: number; column: number; message: string; severity: 'error' | 'warning' }
export interface JsonEditor {
  /**
   * `schemaUri` names the schema; a file whose "$schema" is that URL gets this copy, never a download.
   * Without it the schema has a private name, so only the file at `uri` uses it.
   * rulePattern: the schema's rule pattern source, for the tool names offered in permissions lists.
   */
  open(f: { uri: string; text: string; schema: object | null; schemaUri?: string; strict: boolean; readOnly: boolean; rulePattern?: string | null }): void;
  /** Swaps the open file's schema (after a refresh); the text and its undo history stay. */
  setSchema(schema: object | null): void;
  text(): string;
  /** Replaces the text as one undoable edit spanning only the changed range (common prefix and suffix kept). */
  applyText(text: string): void;
  /** Replaces the text and clears undo history (load, reload, revert). */
  load(text: string): void;
  markers(): Marker[];
  /** The JSON worker's problems for the text as it is now. markers() can lag an edit, and gets no event when valid stays valid. */
  check(): Promise<Marker[]>;
  onChange(cb: () => void): void;
  /** Returns the listener's remover. */
  onMarkers(cb: (m: Marker[]) => void): () => void;
  reveal(line: number, column: number): void;
  /** Hides the editor behind a read-only diff (or, with showText, a read-only second model) until closeDiff or open. */
  showDiff(left: { text: string; label: string }, right: { text: string; label: string }, onCounts?: (left: number, right: number) => void): void;
  showText(t: { text: string; label: string }): void;
  closeDiff(): void;
  focused(): boolean;
  dispose(): void;
}

const DARK = matchMedia('(prefers-color-scheme: dark)');

function defineThemes(): void {
  const css = getComputedStyle(document.documentElement);
  const get = (n: string) => css.getPropertyValue(n);
  // Both read the variables as they are now; only the current palette's values are right, and that's the one shown.
  monaco.editor.defineTheme('switchboard-light', themeFromCss(get, false));
  monaco.editor.defineTheme('switchboard-dark', themeFromCss(get, true));
  monaco.editor.setTheme(DARK.matches ? 'switchboard-dark' : 'switchboard-light');
}
defineThemes();
DARK.addEventListener('change', defineThemes);

// Inside permissions.allow, deny and ask: the rule pattern's tool names, then `name(` when it takes a specifier
// (spec 5.3). The JSON mode's own completions (from the schema) show beside these.
const ruleNames = new Map<string, { names: string[]; spec: boolean }>(); // model uri -> what to offer
monaco.languages.registerCompletionItemProvider('json', {
  triggerCharacters: ['"'],
  provideCompletionItems(model, pos) {
    const r = ruleNames.get(model.uri.toString());
    const text = model.getValue(), off = model.getOffsetAt(pos);
    if (!r || !ruleListAt(text, off)) return { suggestions: [] };
    const a = model.getPositionAt(text.lastIndexOf('"', off - 1) + 1);
    const range = new monaco.Range(a.lineNumber, a.column, pos.lineNumber, pos.column);
    const kind = monaco.languages.CompletionItemKind.Value;
    return {
      suggestions: r.names.flatMap((n, i) => [
        { label: n, kind, insertText: n, range, sortText: String(i).padStart(3, '0') },
        ...(r.spec && n !== 'mcp__' ? [{ label: `${n}(`, kind, insertText: `${n}(`, range, sortText: String(i).padStart(3, '0') + '1' }] : [])
      ])
    };
  }
});

/** An LSP diagnostic, as the JSON worker's doValidation returns it (severity 1 is an error). */
interface Diagnostic { range: { start: { line: number; character: number } }; message: string; severity?: number }

/** A backstop only: a worker that died never answers either. A stopped one is seen at once (check). */
const CHECK_MS = 30_000;

const toMarker = (m: monaco.editor.IMarker): Marker => ({
  line: m.startLineNumber, column: m.startColumn, message: m.message,
  severity: m.severity === monaco.MarkerSeverity.Error ? 'error' : 'warning'
});

export async function createJsonEditor(host: HTMLElement, o: { onSave(): void }): Promise<JsonEditor> {
  const opts = { automaticLayout: true, fontFamily: getComputedStyle(host).getPropertyValue('--mono').trim(), fontSize: 12, minimap: { enabled: false }, scrollBeyondLastLine: false };
  const ed = monaco.editor.create(host, { ...opts, model: null });
  let model: monaco.editor.ITextModel | null = null;
  let diff: { ed: { dispose(): void }; host: HTMLElement; models: monaco.editor.ITextModel[] } | null = null;
  const changes: (() => void)[] = [];
  const markerCbs: ((m: Marker[]) => void)[] = [];
  const markers = (): Marker[] => (model ? monaco.editor.getModelMarkers({ resource: model.uri }).map(toMarker) : []);
  const sub = monaco.editor.onDidChangeMarkers((uris) => {
    if (model && uris.some((u) => u.toString() === model!.uri.toString())) for (const cb of markerCbs) cb(markers());
  });
  ed.onDidChangeModelContent(() => { for (const cb of changes) cb(); });

  let opened: { uri: string; strict: boolean; schemaUri?: string } | null = null;
  /** The open file's diagnostics, with `schema` under its schemaUri (or a private name). */
  const diagnostics = (schema: object | null) => {
    if (!opened) return;
    const { uri, strict, schemaUri } = opened;
    jsonDefaults.setDiagnosticsOptions({
      validate: true, enableSchemaRequest: false, schemaValidation: 'error',
      comments: strict ? 'error' : 'ignore', trailingCommas: strict ? 'error' : 'ignore',
      schemas: schema ? [{ uri: schemaUri ?? uri + '#schema', fileMatch: [uri], schema }] : []
    });
  };

  /** Closes any alt view, then hides the editor behind a new box for one. */
  const altBox = (label: string): HTMLElement => {
    api.closeDiff();
    const box = document.createElement('div');
    box.className = 'cs-alt';
    box.setAttribute('aria-label', label);
    host.after(box); // the editor hides while it's there (styles.css)
    return box;
  };

  const api: JsonEditor = {
    open({ uri, text, schema, schemaUri, strict, readOnly, rulePattern }) {
      api.closeDiff();
      opened = { uri, strict, schemaUri };
      diagnostics(schema);
      const old = model;
      if (old) ruleNames.delete(old.uri.toString());
      const u = monaco.Uri.parse(uri);
      monaco.editor.getModel(u)?.dispose();
      model = monaco.editor.createModel(text, 'json', u);
      if (rulePattern) ruleNames.set(model.uri.toString(), { names: toolNames(rulePattern), spec: allowsSpecifier(rulePattern) });
      ed.setModel(model);
      ed.updateOptions({ readOnly });
      old?.dispose();
    },
    setSchema(schema) {
      diagnostics(schema);
    },
    text: () => model?.getValue() ?? '',
    applyText(text) {
      if (!model) return;
      const cur = model.getValue();
      if (cur === text) return;
      let p = 0;
      while (p < cur.length && p < text.length && cur[p] === text[p]) p++;
      let s = 0;
      while (s < cur.length - p && s < text.length - p && cur[cur.length - 1 - s] === text[text.length - 1 - s]) s++;
      const a = model.getPositionAt(p), b = model.getPositionAt(cur.length - s);
      model.pushStackElement();
      model.pushEditOperations([], [{ range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: text.slice(p, text.length - s) }], () => null);
      model.pushStackElement();
    },
    load(text) {
      model?.setValue(text); // setValue resets the undo stack
    },
    markers,
    async check() {
      if (!model) return [];
      const uri = model.uri;
      // Monaco never answers a request whose worker was stopped, which any open() or options change does: give up
      // then. A busy Mac's slow answer is waited for; a fixed few seconds said "didn't answer" to a worker still booting.
      let t: ReturnType<typeof setTimeout> | undefined, sub: { dispose(): void } | undefined;
      const stopped = new Promise<never>((_, no) => {
        sub = jsonDefaults.onDidChange(() => no(new Error('The JSON worker was stopped')));
        t = setTimeout(() => no(new Error('The JSON worker timed out')), CHECK_MS);
      });
      const ask = (async () => {
        const worker = (await (await jsonWorker())(uri)) as unknown as { doValidation(uri: string): Promise<Diagnostic[]> };
        return (await worker.doValidation(uri.toString())).map((d): Marker => ({
          line: d.range.start.line + 1, column: d.range.start.character + 1, message: d.message, severity: d.severity === 1 ? 'error' : 'warning'
        }));
      })();
      return Promise.race([ask, stopped]).finally(() => {
        clearTimeout(t);
        sub?.dispose();
      });
    },
    onChange: (cb) => void changes.push(cb),
    onMarkers(cb) {
      markerCbs.push(cb);
      return () => {
        const i = markerCbs.indexOf(cb);
        if (i >= 0) markerCbs.splice(i, 1);
      };
    },
    reveal(line, column) {
      ed.revealPositionInCenter({ lineNumber: line, column });
      ed.setPosition({ lineNumber: line, column });
      ed.focus();
    },
    showDiff(left, right, onCounts) {
      const box = altBox(`${left.label} compared with ${right.label}`);
      const d = monaco.editor.createDiffEditor(box, { ...opts, readOnly: true, originalEditable: false });
      const models = [monaco.editor.createModel(left.text, 'json'), monaco.editor.createModel(right.text, 'json')];
      // The lines only on each side, once the diff is computed (an end of 0 is an insertion or deletion: no lines).
      const n = (s: number, e: number) => (e ? e - s + 1 : 0);
      if (onCounts) d.onDidUpdateDiff(() => {
        const ch = d.getLineChanges() ?? [];
        onCounts(ch.reduce((t, c) => t + n(c.originalStartLineNumber, c.originalEndLineNumber), 0), ch.reduce((t, c) => t + n(c.modifiedStartLineNumber, c.modifiedEndLineNumber), 0));
      });
      d.setModel({ original: models[0], modified: models[1] });
      diff = { ed: d, host: box, models };
    },
    showText(t) {
      const box = altBox(t.label);
      const m = monaco.editor.createModel(t.text, 'json');
      diff = { ed: monaco.editor.create(box, { ...opts, readOnly: true, model: m }), host: box, models: [m] };
    },
    closeDiff() {
      if (!diff) return;
      diff.ed.dispose();
      for (const m of diff.models) m.dispose();
      diff.host.remove();
      diff = null;
    },
    focused: () => ed.hasTextFocus(),
    dispose() {
      api.closeDiff();
      sub.dispose();
      ed.dispose();
      if (model) ruleNames.delete(model.uri.toString());
      model?.dispose();
      model = null;
    }
  };
  return api;
}
