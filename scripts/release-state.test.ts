import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  baseVersion,
  countPendingChangesets,
  decideReleaseState,
  findStranded,
  findStrandedModules,
  listPublishableModules,
} from './release-state';
import type { WorkspacePackage } from './workspace-graph';

function pkg(name: string, version: string): WorkspacePackage {
  return { name, dir: `packages/${name}`, version, isPrivate: false, runtimeCeliloDeps: [] };
}

describe('decideReleaseState', () => {
  // THE BUG: both conditions true at once. The old logic asked only about
  // changesets and so skipped the publish, reporting success having shipped
  // nothing. Publish must not be conditional on there being no changesets.
  test('publishes AND opens a version PR when both are pending', () => {
    const s = decideReleaseState(['@celilo/cli@0.16.0'], [], 1);
    expect(s.shouldPublish).toBe(true);
    expect(s.shouldVersion).toBe(true);
  });

  test('publishes when versions are stranded and no changesets remain', () => {
    expect(decideReleaseState(['@celilo/e2e@0.10.3'], [], 0).shouldPublish).toBe(true);
  });

  test('does not publish when BOTH surfaces already match main', () => {
    const s = decideReleaseState([], [], 2);
    expect(s.shouldPublish).toBe(false);
    expect(s.shouldVersion).toBe(true);
  });

  test('does nothing when there is nothing to do', () => {
    const s = decideReleaseState([], [], 0);
    expect(s.shouldPublish).toBe(false);
    expect(s.shouldVersion).toBe(false);
  });

  // celilo#649: `should_publish` gates ONE step that ships npm packages AND
  // modules. A module-only change leaves npm matching main exactly, so keying
  // the gate on npm alone made such a change unpublishable in principle — the
  // step was skipped and the run reported success. #640 merged three module
  // bumps that could never reach the fleet.
  test('publishes when only MODULES are stranded and npm matches main', () => {
    const s = decideReleaseState([], ['forgejo-runner@0.2.0'], 0);
    expect(s.shouldPublish).toBe(true);
    expect(s.shouldVersion).toBe(false);
  });

  test('publishes when both surfaces are behind', () => {
    const s = decideReleaseState(['@celilo/cli@0.20.0'], ['forgejo@0.3.5'], 0);
    expect(s.shouldPublish).toBe(true);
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

describe('baseVersion', () => {
  // The registry stores an auto-assigned build revision the manifest never
  // writes. Comparing raw strings would mark every published module stranded
  // forever — every release run would republish everything, which is the
  // opposite of celilo#649 and just as wrong.
  test.each([
    ['0.2.0+1', '0.2.0'],
    ['0.2.0+12', '0.2.0'],
    ['0.2.0', '0.2.0'],
    ['1.0.0-rc.1+3', '1.0.0-rc.1'],
  ])('%s -> %s', (vers: string, expected: string) => {
    expect(baseVersion(vers)).toBe(expected);
  });
});

describe('findStrandedModules', () => {
  const index: Record<string, string[]> = {
    'forgejo-runner': ['0.1.0+1', '0.1.0+2', '0.1.0+5'],
    forgejo: ['0.3.4+1'],
    caddy: [],
  };
  const fetchIndex = async (name: string) => index[name] ?? [];

  test('names a module whose manifest version the registry lacks', async () => {
    expect(
      await findStrandedModules([{ name: 'forgejo-runner', version: '0.2.0' }], fetchIndex),
    ).toEqual(['forgejo-runner@0.2.0']);
  });

  // The load-bearing one: a published module must NOT be reported stranded
  // just because the registry appended a build revision.
  test('treats a published version as published despite its +N revision', async () => {
    expect(
      await findStrandedModules([{ name: 'forgejo-runner', version: '0.1.0' }], fetchIndex),
    ).toEqual([]);
  });

  test('reports a module the registry has never seen', async () => {
    expect(await findStrandedModules([{ name: 'caddy', version: '1.0.0' }], fetchIndex)).toEqual([
      'caddy@1.0.0',
    ]);
  });

  test('separates stranded from current across several modules', async () => {
    const out = await findStrandedModules(
      [
        { name: 'forgejo', version: '0.3.5' },
        { name: 'forgejo-runner', version: '0.1.0' },
      ],
      fetchIndex,
    );
    expect(out).toEqual(['forgejo@0.3.5']);
  });

  // A lookup failure must never read as "published": that would silently skip
  // the publish on a transient fault — exactly the quiet non-delivery this
  // whole mechanism exists to prevent. Fail the run instead.
  test('propagates a registry error rather than assuming published', async () => {
    const boom = async () => {
      throw new Error('HTTP 503');
    };
    await expect(
      findStrandedModules([{ name: 'forgejo', version: '0.3.5' }], boom),
    ).rejects.toThrow(/503/);
  });
});

describe('listPublishableModules', () => {
  test('reads id + version from each manifest and skips non-modules', () => {
    const dir = mkdtempSync(join(tmpdir(), 'modroot-'));
    try {
      mkdirSync(join(dir, 'forgejo-runner'), { recursive: true });
      writeFileSync(
        join(dir, 'forgejo-runner', 'manifest.yml'),
        'id: forgejo-runner\nversion: 0.2.0\n',
      );
      mkdirSync(join(dir, 'archive'), { recursive: true });
      writeFileSync(join(dir, 'archive', 'manifest.yml'), 'id: old\nversion: 9.9.9\n');
      mkdirSync(join(dir, 'not-a-module'), { recursive: true });

      expect(listPublishableModules(dir)).toEqual([{ name: 'forgejo-runner', version: '0.2.0' }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('returns nothing when the modules root is absent', () => {
    expect(listPublishableModules(join(tmpdir(), 'definitely-not-here-9f3a'))).toEqual([]);
  });
});
