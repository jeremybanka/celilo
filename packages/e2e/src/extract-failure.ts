/**
 * Turns a failed test file's raw output into the one line a human reads first.
 *
 * Pure (Rule 10.1), and split out of runner.ts so it can be tested — runner.ts
 * calls main() at import time, so nothing inside it is reachable from a test.
 * Sibling of parse-line.ts / parse-line.test.ts.
 */

// Strips ANSI escape sequences so pattern matching works on bun's coloured output
const ANSI_RE = /\x1b\[[0-9;]*m/g;
export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

export function extractFailureMessage(lines: string[], exitCode: number): string {
  const plain = lines.map(stripAnsi);

  // The FIRST failing test, in bun's "(fail) name [Xms]" format, wins over
  // everything below. In a staged suite every later stage fails too — on
  // purpose, via requireStage — so any rule that picks by content rather than
  // by order reports a downstream symptom as the cause.
  //
  // That is not hypothetical. technitium-pipeline's stage 0 timed out; the
  // reported failure was "Module 'namecheap' not found", from a stage that had
  // only ever been reached because stage 0 died. Three people read that as a
  // module-import bug. The line that actually mattered — "this test timed out
  // after 120000ms" — was 60 lines up in output.log and in no summary at all.
  //
  // The "✗ name" branch below never fired there: bun prints "✗" only in its
  // per-file summary, and prints "(fail)" as each test completes.
  const failIdx = plain.findIndex((l) => /^\(fail\)\s+\S/.test(l));
  if (failIdx >= 0) {
    const testName = plain[failIdx]
      .replace(/^\(fail\)\s+/, '')
      .replace(/\s*\[[\d.]+ms\].*$/, '')
      .trim();
    // bun puts the reason on the next line, indented and marked with "^".
    const reason = (plain[failIdx + 1] ?? '').trim().replace(/^\^\s*/, '');
    return reason ? `${testName}: ${reason}` : testName;
  }

  // bun's own test failure: "✗ test name [Xms]" — extract the failing test name
  const bunFailIdx = plain.findIndex((l) => /^\s*✗\s+\S/.test(l) && !l.includes('failed ('));
  if (bunFailIdx >= 0) {
    const testName = plain[bunFailIdx]
      .replace(/^\s*✗\s+/, '')
      .replace(/\s*\[\d+ms\].*$/, '')
      .trim();
    // Grab the error detail on the next few lines (bun indents it under the test)
    const detail = plain
      .slice(bunFailIdx + 1, bunFailIdx + 6)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('at ') && !l.startsWith('│') && l !== '└─')
      .slice(0, 2)
      .join(' — ');
    return detail ? `${testName}: ${detail}` : testName;
  }

  // "error: ..." lines (may be indented in bun output)
  const errorIdx = plain.findIndex(
    (l) => l.trimStart().startsWith('error:') && !l.includes('bun test'),
  );
  if (errorIdx >= 0) {
    const context = plain
      .slice(errorIdx, errorIdx + 5)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('at '));
    return context.join('\n    ');
  }

  const celiloError = plain.find(
    (l) => l.includes('CeliloCommandError') || (l.includes('celilo') && l.includes('failed')),
  );
  if (celiloError) return celiloError.slice(0, 120);

  const timeout = plain.find((l) => l.includes('Timeout') || l.includes('timed out'));
  if (timeout) return timeout.slice(0, 120);

  // Last resort: print the last few non-empty, non-progress lines from the output
  const tail = plain
    .filter(
      (l) =>
        l.length > 0 &&
        !l.startsWith('[progress') &&
        !l.startsWith('[e2e:') &&
        !l.startsWith('[ansible:'),
    )
    .slice(-3)
    .map((l) => l.trim())
    .join(' | ');
  return tail || `exit code ${exitCode}`;
}
