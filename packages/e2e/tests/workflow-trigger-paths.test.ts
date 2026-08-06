/**
 * Lint: every workflow `on.push.paths` / `on.pull_request.paths` entry must
 * point at something that exists (WORKSPACE_PACKAGE_GRAPH.md, Defect 3).
 *
 * A trigger path that matches no file is a decorative gate: `npm-consumer-smoke`
 * listed `apps/celilo/scripts/publish.ts` long after that file moved to
 * `scripts/publish.ts`, so the job never fired on publish-driver changes and a
 * break landed on main green. This test makes a stale trigger path fail loudly.
 *
 * Matching is deliberately simple (no full glob engine): strip a trailing
 * `/**`, take the literal prefix before the first glob metachar, and assert
 * that prefix exists on disk. That catches dead literal paths and dead
 * directory prefixes without pretending to evaluate `*`/`?`/`{}` fully.
 */

import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const WORKFLOW_DIR = join(REPO_ROOT, '.forgejo', 'workflows');

/** The prefix of a glob pattern before any metachar — the part we can stat. */
function literalPrefix(pattern: string): string {
  const cleaned = pattern.replace(/\/\*\*$/, '');
  const metaIdx = cleaned.search(/[*?[\]{}]/);
  return metaIdx === -1 ? cleaned : cleaned.slice(0, metaIdx).replace(/\/[^/]*$/, '');
}

/**
 * A pattern "resolves" if its literal prefix exists, OR — for a single-segment
 * glob like `apps/*​/package.json` — some child matches. We keep it lenient:
 * only a pattern whose literal PREFIX directory is missing is flagged, since
 * that's the unambiguous "points at nothing" case.
 */
function patternResolves(pattern: string): boolean {
  // A bare **/x pattern (no directory prefix) always resolves — it's repo-wide.
  if (pattern.startsWith('**/') || pattern === '**') return true;
  const prefix = literalPrefix(pattern);
  if (prefix === '' || prefix === '.') return true;
  if (existsSync(join(REPO_ROOT, prefix))) return true;
  return false;
}

/** Extract every `paths:` list entry under an `on:` trigger block. */
function extractTriggerPaths(yaml: string): string[] {
  const lines = yaml.split('\n');
  const out: string[] = [];
  let inPaths = false;
  let pathsIndent = 0;
  for (const line of lines) {
    if (line.replace(/#.*$/, '').trimEnd() === '') continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (/^paths(-ignore)?:\s*$/.test(trimmed)) {
      inPaths = true;
      pathsIndent = indent;
      continue;
    }
    if (inPaths) {
      if (indent <= pathsIndent) {
        inPaths = false;
      } else if (trimmed.startsWith('- ')) {
        out.push(
          trimmed
            .slice(2)
            .trim()
            .replace(/^["']|["']$/g, ''),
        );
      }
    }
  }
  return out;
}

function workflowFiles(): string[] {
  return readdirSync(WORKFLOW_DIR)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
    .map((f) => join(WORKFLOW_DIR, f));
}

describe('workflow trigger paths are not stale', () => {
  for (const file of workflowFiles()) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    test(`${name}: every trigger path resolves to something on disk`, () => {
      const yaml = readFileSync(file, 'utf-8');
      const paths = extractTriggerPaths(yaml);
      const stale = paths.filter((p) => !patternResolves(p));
      expect(stale).toEqual([]);
    });
  }

  test('the linter actually sees at least one workflow with paths (self-check)', () => {
    const withPaths = workflowFiles().filter(
      (f) => extractTriggerPaths(readFileSync(f, 'utf-8')).length > 0,
    );
    expect(withPaths.length).toBeGreaterThan(0);
  });
});
