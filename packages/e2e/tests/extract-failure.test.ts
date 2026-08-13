import { describe, expect, test } from 'bun:test';
import { extractFailureMessage, tallyStages } from '../src/extract-failure';

describe('extractFailureMessage', () => {
  // Verbatim from e2e/results/.../technitium-pipeline/output.log — the run that
  // sent three people after a nonexistent SIGINT bug. Stage 0 timed out; the
  // summary named a module-import failure from stage 1, which only ran because
  // stage 0 had died. The cause and the reported symptom were different tests.
  const stagedCascade = [
    '[progress:start] importing modules | modules imported',
    'killed 1 dangling process',
    '(fail) technitium DNS pipeline > start network and configure modules [120001.06ms]',
    '  ^ this test timed out after 120000ms.',
    '[progress:start] deploying namecheap | namecheap deployed',
    'canceled',
    '# Unhandled error between tests',
    'CeliloCommandError: celilo module import namecheap failed (exit 130):',
    '(fail) technitium DNS pipeline > deploy infrastructure (namecheap, greenwave) [2027.27ms]',
    'error: Skipped: infrastructure stage failed — celilo module deploy namecheap failed (exit 1):',
    "  ■  Error: Module 'namecheap' not found. Run: celilo module import <path>",
  ];

  test('reports the first failing test, not a downstream cascade', () => {
    const msg = extractFailureMessage(stagedCascade, 1);
    expect(msg).toBe(
      'technitium DNS pipeline > start network and configure modules: this test timed out after 120000ms.',
    );
    // The trap this exists to close: the old extractor fell through to the
    // first "error:" line, which belongs to a stage that requireStage skipped.
    expect(msg).not.toContain('not found');
    expect(msg).not.toContain('exit 130');
  });

  test('survives ANSI colour in bun output', () => {
    const coloured = ['\x1b[31m(fail)\x1b[0m suite > a test [12.00ms]', '  ^ boom'];
    expect(extractFailureMessage(coloured, 1)).toBe('suite > a test: boom');
  });

  test('falls back to the test name when bun gives no reason line', () => {
    expect(extractFailureMessage(['(fail) suite > a test [12.00ms]'], 1)).toBe('suite > a test');
  });

  test('still handles output with no failing test at all', () => {
    expect(extractFailureMessage(['error: could not connect to docker'], 7)).toBe(
      'error: could not connect to docker',
    );
    expect(extractFailureMessage([], 7)).toBe('exit code 7');
  });

  describe('tallyStages', () => {
    test('separates the real failure from the stages it blocked', () => {
      // Same captured log as above: two (fail) lines, but only ONE defect. The
      // second stage never ran — requireStage threw "Skipped:" the moment it
      // saw stage 0 had died. Counting them together is how one bad fixture
      // line in a 10-stage suite reports as "9 failed".
      expect(tallyStages(stagedCascade)).toEqual({ failed: 1, skipped: 1 });
    });

    test('a suite where every later stage cascades reports one failure', () => {
      const lines = ['(fail) suite > stage 0 [120001.06ms]', '  ^ this test timed out.'];
      for (let i = 1; i <= 8; i++) {
        lines.push(`(fail) suite > stage ${i} [0.05ms]`);
        lines.push(`error: Skipped: stage ${i} — stage 0 failed`);
      }
      expect(tallyStages(lines)).toEqual({ failed: 1, skipped: 8 });
    });

    test('genuinely independent failures are all counted as failures', () => {
      const lines = [
        '(fail) suite > a [10.00ms]',
        '  ^ expected 1 to be 2',
        '(fail) suite > b [11.00ms]',
        '  ^ expected 3 to be 4',
      ];
      expect(tallyStages(lines)).toEqual({ failed: 2, skipped: 0 });
    });

    test('a clean run tallies nothing', () => {
      expect(tallyStages(['(pass) suite > a [10.00ms]'])).toEqual({ failed: 0, skipped: 0 });
    });

    test('survives ANSI colour', () => {
      expect(
        tallyStages(['\x1b[31m(fail)\x1b[0m suite > s [0.05ms]', '\x1b[2merror: Skipped: s — x']),
      ).toEqual({ failed: 0, skipped: 1 });
    });
  });
});
