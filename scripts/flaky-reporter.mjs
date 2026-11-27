// A reporter for both vitest and Playwright, added by scripts/test-impact.mjs when it retries a suite: each test that
// failed and then passed on a retry is appended to $SB_FLAKY_FILE as "<file>: <test name>", one per line.
// Under Playwright it also writes $SB_GATE_REPORT_FILE (JSON lines): each error outside any test ({ error }), and at
// the end how many tests failed for good ({ end: true, failed }), so test-impact can tell a run whose only errors are
// worker teardown timeouts from a real failure (teardownOnly in scripts/test-impact.mjs).
import fs from 'node:fs';
import path from 'node:path';

function note(file, name) {
  if (!process.env.SB_FLAKY_FILE) return;
  fs.appendFileSync(process.env.SB_FLAKY_FILE, `${path.relative(process.cwd(), file)}: ${name}\n`);
}

function report(entry) {
  if (process.env.SB_GATE_REPORT_FILE) fs.appendFileSync(process.env.SB_GATE_REPORT_FILE, `${JSON.stringify(entry)}\n`);
}

export default class FlakyReporter {
  tests = new Set();
  // vitest
  onTestCaseResult(test) {
    if (test.diagnostic()?.flaky) note(test.module.moduleId, test.fullName);
  }
  // Playwright: titlePath is ['', project, file, ...describes, title].
  onTestEnd(test, result) {
    this.tests.add(test);
    if (result.status === 'passed' && result.retry > 0) note(test.location.file, test.titlePath().slice(3).join(' > '));
  }
  onError(error) {
    report({ error: error.message ?? String(error.value ?? error) });
  }
  onEnd() {
    report({ end: true, failed: [...this.tests].filter((t) => t.outcome() === 'unexpected').length });
  }
  printsToStdio() {
    return false;
  }
}
