import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export function readManifestTestsDir(manifestPath: string): string | undefined {
  try {
    const parsed = parseYaml(readFileSync(manifestPath, 'utf-8')) as {
      e2e?: { tests_dir?: string };
    };
    return parsed?.e2e?.tests_dir;
  } catch {
    return undefined;
  }
}

/** Resolve runner state/tests from the operator's cwd, not the wrapper's cwd. */
export function detectTestDir(
  invokeCwd: string,
  explicitStateDir?: string,
): { stateDir: string; testsPath: string } {
  if (explicitStateDir) {
    return { stateDir: explicitStateDir, testsPath: join(explicitStateDir, 'tests') };
  }

  const manifestPath = join(invokeCwd, 'manifest.yml');
  if (existsSync(manifestPath)) {
    const testsDir = readManifestTestsDir(manifestPath);
    if (testsDir) {
      const testsPath = resolve(invokeCwd, testsDir);
      return { stateDir: dirname(testsPath), testsPath };
    }
  }
  if (existsSync(join(invokeCwd, 'tests'))) {
    return { stateDir: invokeCwd, testsPath: join(invokeCwd, 'tests') };
  }
  // The repo's own top-level suite lives at e2e/tests/, which is what `list`
  // enumerates. Without this, `cele2e list` shows a test that `cele2e run
  // <name>` then cannot find — the run/list disagreement in #412.
  if (existsSync(join(invokeCwd, 'e2e', 'tests'))) {
    return {
      stateDir: join(invokeCwd, 'e2e'),
      testsPath: join(invokeCwd, 'e2e', 'tests'),
    };
  }
  return { stateDir: invokeCwd, testsPath: join(invokeCwd, 'tests') };
}
