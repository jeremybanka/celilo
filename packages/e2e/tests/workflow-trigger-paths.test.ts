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

/** The filter keys under one event in an `on:` block (`paths:`, `branches:`, …). */
function eventFilters(trigger: string, event: string): string[] {
  const lines = trigger.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^ {2}${event}:`).test(l));
  if (start === -1) return [];
  const found: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const indent = line.length - line.trimStart().length;
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (indent <= 2) break; // next event
    const key = line.trim().match(/^(paths|branches|tags)(-ignore)?:/);
    if (key) found.push(key[0].replace(':', ''));
  }
  return found;
}

/** The `on:` block only — so a `push:` key inside a job can't be mistaken for a trigger. */
function triggerBlock(yaml: string): string {
  const body = yaml.split(/^on:\s*$/m)[1];
  if (body === undefined) return '';
  return body.split(/^\S/m)[0];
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

  // Self-check against a fixture, not against the repo's current workflows.
  // It used to require that SOME workflow had a `paths:` filter, which was true
  // only because `npm-consumer-smoke.yml` had one — and that filter was itself a
  // defect (celilo#603), so removing it turned this red. What the self-check is
  // actually for is proving the extractor isn't silently returning nothing; a
  // fixture proves that whether or not any workflow currently uses `paths:`.
  test('the linter can actually extract paths (self-check)', () => {
    const fixture = [
      'on:',
      '  push:',
      '    paths:',
      '      - "packages/e2e/**"',
      '      - "x.ts"',
    ].join('\n');
    expect(extractTriggerPaths(fixture)).toEqual(['packages/e2e/**', 'x.ts']);
  });
});

/**
 * An unfiltered `push:` next to `pull_request:` fires BOTH events for every
 * push to a branch with an open PR — the same job, same SHA, twice. `ci.yml`
 * carried that for months: ~7 minutes of `validate` run twice on the one
 * `native` runner, with the PR's own check queued behind the duplicate. It was
 * invisible precisely because both runs pass; only the queue wait showed.
 *
 * Restrict the push trigger (`branches: [main]`) or drop one of the two.
 */
describe('no workflow runs twice per push', () => {
  for (const file of workflowFiles()) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    test(`${name}: an unfiltered push trigger is not paired with pull_request`, () => {
      const trigger = triggerBlock(readFileSync(file, 'utf-8'));
      const duplicates =
        /^ {2}push:\s*$/m.test(trigger) &&
        !/^ {4}(branches|branches-ignore|tags|paths|paths-ignore):/m.test(trigger) &&
        /^ {2}pull_request:/m.test(trigger);
      expect(duplicates).toBe(false);
    });
  }

  test('the linter can actually see a push trigger (self-check)', () => {
    const withPush = workflowFiles().filter((f) =>
      /^ {2}push:/m.test(triggerBlock(readFileSync(f, 'utf-8'))),
    );
    expect(withPush.length).toBeGreaterThan(0);
  });
});

/**
 * A REQUIRED status check whose workflow is trigger-filtered is not a gate.
 *
 * `npm-consumer-smoke` was `on.push.paths`-filtered while `npm-consumer-smoke*`
 * was a required context. A push touching none of those paths created no run,
 * so the context posted no status — and a required context that never reports
 * can never be satisfied. Most PRs were blocked on a check that was never going
 * to run, and on those same PRs the "required" check enforced nothing
 * (celilo#603).
 *
 * KNOWN LIMITATION, stated because a silent one would be the same defect again:
 * this list mirrors branch protection by hand, and nothing makes them agree.
 * Forgejo does not expose required contexts without an admin token. If you
 * change the required checks at
 * https://git.celilo.computer/celilo/celilo/settings/branches, change this too.
 * A required context is `<workflow name> / <job id> (<event>)`.
 */
const REQUIRED_CONTEXTS = [
  { context: 'ci / validate (pull_request)', file: 'ci.yml', event: 'pull_request' },
  {
    context: 'changeset-check / require-changeset (pull_request)',
    file: 'changeset-check.yml',
    event: 'pull_request',
  },
  { context: 'npm-consumer-smoke*', file: 'npm-consumer-smoke.yml', event: 'push' },
];

describe('every required status check always reports', () => {
  for (const { context, file, event } of REQUIRED_CONTEXTS) {
    test(`${context}: its ${event} trigger is unfiltered`, () => {
      const path = join(WORKFLOW_DIR, file);
      expect(existsSync(path), `${file} does not exist — required check cannot report`).toBe(true);
      const trigger = triggerBlock(readFileSync(path, 'utf-8'));
      expect(
        new RegExp(`^ {2}${event}:`, 'm').test(trigger),
        `${file} has no ${event} trigger`,
      ).toBe(true);
      // A filter here means some pushes/PRs produce no run, hence no status,
      // hence a required context that can never go green.
      expect(eventFilters(trigger, event)).toEqual([]);
    });
  }
});
