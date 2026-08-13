/**
 * Recurrence gate for celilo#699 — `@clack/prompts` is gone and stays gone.
 *
 * It was removed for four reasons, each of which had already cost something:
 *
 *   - It wrote to **stdout**, so diagnostics and results shared a stream.
 *     `apps/celilo/src/test-utils/cli.ts` said so twice, in a comment, and
 *     concatenated both streams to cope.
 *   - Its `│  ` line prefix meant `line.startsWith('<module-id> ')` over
 *     `celilo module list` matched nothing. In celilo#695 that read as a
 *     MISSING MODULE rather than as a parse failure, costing a full e2e run.
 *   - It read keypresses off a non-TTY stdin, so it hung
 *     (`commands/module-remove.ts` carried a workaround for exactly that) or
 *     silently submitted a default as though a human had chosen it.
 *   - Its prompting role was already obsolete: interactive decisions belong on
 *     the event-bus interview, which a headless responder can answer.
 *
 * `test-integration/cli/headless-drivable.test.ts` scans only
 * `apps/celilo/src/cli/commands/` — and, per celilo#703, runs in no CI
 * workflow. This one is tree-wide and lives in `packages/e2e/tests/`, which
 * CI's `test:unit` does run (`bun run --filter '@celilo/*' test` →
 * `@celilo/e2e`'s `bun test tests/`).
 *
 * If this fails: use the prompt and message primitives in
 * `@celilo/cli-display` (`text`/`password`/`confirm`/`select`/`multiselect`,
 * `intro`/`outro`/`note`/`log`), or better, ask the question over the bus.
 */

import { describe, expect, test } from 'bun:test';
import { type Dirent, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

/** Source trees that ship or run code. Docs and changelogs may mention clack historically. */
const SCANNED_ROOTS = ['apps', 'packages', 'modules', 'e2e', 'scripts'];

/**
 * A real static import of the package, not a prose mention of it.
 *
 * Deliberately NOT written with a literal example of the statement it matches:
 * this file would then match itself, which is how the first run of this gate
 * failed. Its own doc comment is the only "offender" it should never report.
 */
const CLACK_IMPORT = /import[^;]*from\s*['"]@clack\/prompts['"]/;
/** The `require(...)` and dynamic-import forms of the same thing. */
const CLACK_REQUIRE = /(?:require|import)\s*\(\s*['"]@clack\/prompts['"]\s*\)/;

function* walk(dir: string): Generator<string> {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return; // a scanned root that doesn't exist in this checkout
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      yield full;
    }
  }
}

describe('celilo#699 recurrence gate — @clack/prompts is not reintroduced', () => {
  const files = SCANNED_ROOTS.flatMap((root) => [...walk(join(REPO_ROOT, root))]);

  test('there are source files to scan', () => {
    // A broken REPO_ROOT would make every assertion below vacuously true.
    expect(files.length).toBeGreaterThan(500);
  });

  test('no TypeScript source imports @clack/prompts', () => {
    const offenders = files.filter((file) => {
      const source = readFileSync(file, 'utf8');
      return CLACK_IMPORT.test(source) || CLACK_REQUIRE.test(source);
    });

    expect(
      offenders.map((f) => f.slice(REPO_ROOT.length + 1)),
      'These files import @clack/prompts. Use @celilo/cli-display instead, or ask the question over the event-bus interview.',
    ).toEqual([]);
  });

  test('no package.json declares @clack/prompts as a dependency', () => {
    const manifests: string[] = [];
    for (const root of SCANNED_ROOTS) {
      for (const file of walkJson(join(REPO_ROOT, root))) manifests.push(file);
    }
    manifests.push(join(REPO_ROOT, 'package.json'));

    const offenders = manifests.filter((file) => {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      return Boolean(
        parsed.dependencies?.['@clack/prompts'] ??
          parsed.devDependencies?.['@clack/prompts'] ??
          parsed.peerDependencies?.['@clack/prompts'],
      );
    });

    expect(
      offenders.map((f) => f.slice(REPO_ROOT.length + 1)),
      'These package.json files still depend on @clack/prompts. Remove the dependency.',
    ).toEqual([]);
  });
});

function* walkJson(dir: string): Generator<string> {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkJson(full);
    } else if (entry.name === 'package.json') {
      yield full;
    }
  }
}
