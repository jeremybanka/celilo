import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectTestDir } from '../src/cli/test-directory';

describe('detectTestDir', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cele2e-test-dir-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('finds the top-level suite from the wrapper invocation cwd', () => {
    mkdirSync(join(root, 'e2e', 'tests'), { recursive: true });
    expect(detectTestDir(root)).toEqual({
      stateDir: join(root, 'e2e'),
      testsPath: join(root, 'e2e', 'tests'),
    });
  });

  test('honors a module manifest tests_dir', () => {
    mkdirSync(join(root, 'checks'), { recursive: true });
    writeFileSync(join(root, 'manifest.yml'), 'e2e:\n  tests_dir: checks\n');
    expect(detectTestDir(root)).toEqual({
      stateDir: root,
      testsPath: join(root, 'checks'),
    });
  });

  test('explicit state overrides discovery', () => {
    const explicit = join(root, 'explicit');
    expect(detectTestDir(root, explicit)).toEqual({
      stateDir: explicit,
      testsPath: join(explicit, 'tests'),
    });
  });
});
