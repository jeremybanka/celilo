/**
 * The decision that replaced npm-consumer-smoke's trigger `paths:` filter
 * (celilo#603). Getting it wrong in the "skip" direction is a silent false
 * green on the release-path gate, so the uncertainty cases are tested as
 * carefully as the matching.
 */

import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  CONSUMER_PATHS,
  pushIsRelevant,
  touchesConsumerPath,
} from '../scripts/consumer-paths-changed';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

/**
 * These paths used to live in the workflow's `on.push.paths`, where
 * `workflow-trigger-paths.test.ts` linted them for staleness — it exists
 * because `npm-consumer-smoke` listed `apps/celilo/scripts/publish.ts` long
 * after that file moved, so the job never fired on publish-driver changes.
 * Moving the list into TypeScript moved it out of that linter's reach, so the
 * staleness check has to come along with it.
 */
describe('no consumer path has gone stale', () => {
  for (const pattern of CONSUMER_PATHS) {
    test(`${pattern} still matches a file in the repo`, () => {
      const glob = new Bun.Glob(pattern);
      let matched = false;
      for (const _ of glob.scanSync({ cwd: REPO_ROOT, onlyFiles: true })) {
        matched = true;
        break; // one is enough; `packages/e2e/**` would otherwise walk node_modules
      }
      expect(matched).toBe(true);
    });
  }
});

const commit = (modified: string[]) => ({ commits: [{ modified }], total_commits: 1 });

describe('touchesConsumerPath', () => {
  test('matches inside a consumer directory, at any depth', () => {
    expect(touchesConsumerPath(['packages/e2e/src/runner.ts'])).toBe(true);
    expect(touchesConsumerPath(['packages/e2e/tests/deep/nested/x.test.ts'])).toBe(true);
    expect(touchesConsumerPath(['packages/registry-server/src/server.ts'])).toBe(true);
    expect(touchesConsumerPath(['apps/celilo/src/cli/commands/publish/index.ts'])).toBe(true);
  });

  test('matches the exact-file entries', () => {
    expect(touchesConsumerPath(['scripts/publish.ts'])).toBe(true);
    expect(touchesConsumerPath(['package.json'])).toBe(true);
  });

  test('workspace-member package.json matches; a nested one does not', () => {
    expect(touchesConsumerPath(['apps/celilo/package.json'])).toBe(true);
    expect(touchesConsumerPath(['packages/capabilities/package.json'])).toBe(true);
    // The `apps/*/package.json` narrowing is deliberate — a devDependency bump
    // in a module's scripts/ must not fire the heavy Docker job.
    expect(touchesConsumerPath(['modules/caddy/scripts/package.json'])).toBe(false);
    expect(touchesConsumerPath(['apps/celilo/src/deep/package.json'])).toBe(false);
  });

  test('unrelated files do not match', () => {
    expect(touchesConsumerPath(['apps/celilo/src/services/alerting/ack.ts'])).toBe(false);
    expect(touchesConsumerPath(['README.md', 'openspec/specs/x/spec.md'])).toBe(false);
  });

  test('one relevant file among many is enough', () => {
    expect(touchesConsumerPath(['README.md', 'packages/e2e/src/runner.ts', 'x.md'])).toBe(true);
  });

  test('every declared pattern is exercised by a real match (no dead entry)', () => {
    for (const glob of CONSUMER_PATHS) {
      const sample = glob.replace(/\/\*\*$/, '/probe.ts').replace(/\*/g, 'celilo');
      expect(touchesConsumerPath([sample])).toBe(true);
    }
  });
});

describe('pushIsRelevant defaults to running when it cannot tell', () => {
  test('a push touching a consumer path runs', () => {
    expect(pushIsRelevant(commit(['packages/e2e/src/runner.ts']))).toBe(true);
  });

  test('a push touching nothing relevant does not', () => {
    expect(pushIsRelevant(commit(['docs/x.md']))).toBe(false);
  });

  test('added and removed files count, not just modified', () => {
    expect(
      pushIsRelevant({ commits: [{ added: ['packages/e2e/new.ts'] }], total_commits: 1 }),
    ).toBe(true);
    expect(
      pushIsRelevant({ commits: [{ removed: ['packages/e2e/gone.ts'] }], total_commits: 1 }),
    ).toBe(true);
  });

  test('a truncated commit list runs — the unlisted commits are the unseen ones', () => {
    expect(pushIsRelevant({ commits: [{ modified: ['docs/x.md'] }], total_commits: 40 })).toBe(
      true,
    );
  });

  test('an empty or unrecognised payload runs', () => {
    expect(pushIsRelevant({})).toBe(true);
    expect(pushIsRelevant({ commits: [] })).toBe(true);
  });

  test('a commit with no file lists at all runs', () => {
    expect(pushIsRelevant({ commits: [{}], total_commits: 1 })).toBe(true);
  });
});
