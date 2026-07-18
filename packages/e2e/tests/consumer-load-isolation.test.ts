/**
 * Cheap recurrence gate for the consumer-load regression
 * (WORKSPACE_PACKAGE_GRAPH.md — the D3 failure caught by npm-consumer-smoke run
 * 693, not by any fast gate).
 *
 * The CLI entry (`apps/celilo/src/cli/index.ts`) must NOT statically import the
 * `publish` command. The publish subtree reaches `scripts/workspace-graph.ts`,
 * which is monorepo-only (not in `@celilo/cli`'s `files[]`). A static top-level
 * import pulls that unresolvable-in-a-consumer module into EVERY command's load
 * graph, so `celilo --version` crashes on a consumer install. It must be loaded
 * via `await import('./commands/publish')` at its dispatch site instead.
 *
 * This runs in ci.yml on every PR in milliseconds — the heavy npm-consumer-smoke
 * Docker job does NOT trigger on `apps/celilo/src/**` changes, so without this
 * gate a CLI-load regression ships unseen (which is exactly what happened).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const INDEX = join(REPO_ROOT, 'apps', 'celilo', 'src', 'cli', 'index.ts');

describe('CLI entry does not eagerly load monorepo-only tooling', () => {
  const src = readFileSync(INDEX, 'utf-8');

  test('index.ts has no static top-level import of the publish command', () => {
    // A top-level `import ... from './commands/publish'` (any spelling). A
    // dynamic `await import('./commands/publish')` is fine — it is not matched.
    const staticImport = /^\s*import\s+[^;]*\bfrom\s+['"]\.\/commands\/publish['"]/m;
    expect(src).not.toMatch(staticImport);
  });

  test('the publish command is loaded via dynamic import', () => {
    expect(src).toMatch(/import\(\s*['"]\.\/commands\/publish['"]\s*\)/);
  });
});
