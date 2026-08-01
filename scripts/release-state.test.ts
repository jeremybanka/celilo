import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countPendingChangesets, decideReleaseState, findStranded } from './release-state';
import type { WorkspacePackage } from './workspace-graph';

function pkg(name: string, version: string): WorkspacePackage {
  return { name, dir: `packages/${name}`, version, isPrivate: false, runtimeCeliloDeps: [] };
}

describe('decideReleaseState', () => {
  // THE BUG: both conditions true at once. The old logic asked only about
  // changesets and so skipped the publish, reporting success having shipped
  // nothing. Publish must not be conditional on there being no changesets.
  test('publishes AND opens a version PR when both are pending', () => {
    const s = decideReleaseState(['@celilo/cli@0.16.0'], 1);
    expect(s.shouldPublish).toBe(true);
    expect(s.shouldVersion).toBe(true);
  });

  test('publishes when versions are stranded and no changesets remain', () => {
    expect(decideReleaseState(['@celilo/e2e@0.10.3'], 0).shouldPublish).toBe(true);
  });

  test('does not publish when npm already matches main', () => {
    const s = decideReleaseState([], 2);
    expect(s.shouldPublish).toBe(false);
    expect(s.shouldVersion).toBe(true);
  });

  test('does nothing when there is nothing to do', () => {
    const s = decideReleaseState([], 0);
    expect(s.shouldPublish).toBe(false);
    expect(s.shouldVersion).toBe(false);
  });
});

describe('findStranded', () => {
  test('names only the packages the registry lacks', () => {
    const published = new Set(['@celilo/cli@0.15.0', '@celilo/core@1.0.0']);
    const stranded = findStranded(
      [pkg('@celilo/cli', '0.16.0'), pkg('@celilo/core', '1.0.0')],
      (n, v) => published.has(`${n}@${v}`),
    );
    expect(stranded).toEqual(['@celilo/cli@0.16.0']);
  });

  test('is empty when the registry is current', () => {
    expect(findStranded([pkg('@celilo/core', '1.0.0')], () => true)).toEqual([]);
  });
});

describe('countPendingChangesets', () => {
  test('counts real changesets and ignores empty ones and the README', () => {
    const dir = mkdtempSync(join(tmpdir(), 'changeset-'));
    try {
      writeFileSync(join(dir, 'real.md'), "---\n'@celilo/cli': patch\n---\n\nA real bump.\n");
      // `bunx changeset --empty` — deliberately releases nothing
      writeFileSync(join(dir, 'empty.md'), '---\n---\n\nTooling only, no release.\n');
      writeFileSync(join(dir, 'README.md'), '# changesets\n');
      expect(countPendingChangesets(dir)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('is zero for a missing directory', () => {
    expect(countPendingChangesets(join(tmpdir(), 'no-such-changeset-dir'))).toBe(0);
  });
});
