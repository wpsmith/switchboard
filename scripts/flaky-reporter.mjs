// A reporter for both vitest and Playwright, added by scripts/test-impact.mjs when it retries a suite: each test that
// failed and then passed on a retry is appended to $SB_FLAKY_FILE as "<file>: <test name>", one per line.
import fs from 'node:fs';
import path from 'node:path';

function note(file, name) {
  if (!process.env.SB_FLAKY_FILE) return;
  fs.appendFileSync(process.env.SB_FLAKY_FILE, `${path.relative(process.cwd(), file)}: ${name}\n`);
}

export default class FlakyReporter {
  // vitest
  onTestCaseResult(test) {
    if (test.diagnostic()?.flaky) note(test.module.moduleId, test.fullName);
  }
  // Playwright: titlePath is ['', project, file, ...describes, title].
  onTestEnd(test, result) {
    if (result.status === 'passed' && result.retry > 0) note(test.location.file, test.titlePath().slice(3).join(' > '));
  }
  printsToStdio() {
    return false;
  }
}
