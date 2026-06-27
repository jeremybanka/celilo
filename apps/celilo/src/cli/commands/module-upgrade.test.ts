import { describe, expect, test } from 'bun:test';
import type { ModuleManifest } from '../../manifest/schema';
import {
  type PollCandidate,
  needsPreUpgradeBackup,
  pickAutoUpgrade,
  pickUpgradePolicy,
  selectPollTargets,
} from './module-upgrade';

/** Minimal manifest fixture; only `hooks` matters for the backup gate. */
function manifest(hooks?: ModuleManifest['hooks']): ModuleManifest {
  return { id: 'forgejo', name: 'Forgejo', version: '0.3.0', hooks } as ModuleManifest;
}
const withBackupHook = manifest({ on_backup: { script: './scripts/backup.ts', timeout: 300000 } });
const noBackupHook = manifest({ on_install: { script: './scripts/setup.ts', timeout: 180000 } });

describe('pickUpgradePolicy (ISS-0138 — config override > manifest default > by-semver)', () => {
  test('operator config wins over the manifest default', () => {
    expect(pickUpgradePolicy('always-safe', 'always-fast')).toBe('always-safe');
  });

  test('manifest default applies when there is no config override', () => {
    expect(pickUpgradePolicy(undefined, 'always-fast')).toBe('always-fast');
  });

  test('defaults to by-semver when neither is set', () => {
    expect(pickUpgradePolicy(undefined, undefined)).toBe('by-semver');
  });

  test('an unknown value falls back to by-semver (no crash on bad input)', () => {
    expect(pickUpgradePolicy('bogus', undefined)).toBe('by-semver');
    expect(pickUpgradePolicy(undefined, 'nonsense')).toBe('by-semver');
  });
});

describe('pickAutoUpgrade (ISS-0139 — opt-in: config override > manifest default > off)', () => {
  test('config override (string or boolean) wins', () => {
    expect(pickAutoUpgrade('true', false)).toBe(true);
    expect(pickAutoUpgrade('false', true)).toBe(false);
    expect(pickAutoUpgrade(true, false)).toBe(true);
  });

  test('manifest default applies with no override', () => {
    expect(pickAutoUpgrade(undefined, true)).toBe(true);
    expect(pickAutoUpgrade(undefined, false)).toBe(false);
  });

  test('defaults to OFF (opt-in) when neither is set', () => {
    expect(pickAutoUpgrade(undefined, undefined)).toBe(false);
  });
});

describe('selectPollTargets (ISS-0139 — opted-in + a newer registry version)', () => {
  const base = (over: Partial<PollCandidate>): PollCandidate => ({
    moduleId: 'm',
    installed: '1.0.0',
    latest: '1.0.1',
    autoUpgrade: true,
    ...over,
  });

  test('selects opted-in modules with a newer version', () => {
    expect(
      selectPollTargets([base({ moduleId: 'caddy', installed: '1.0.0', latest: '1.1.0' })]),
    ).toEqual([{ moduleId: 'caddy', from: '1.0.0', to: '1.1.0' }]);
  });

  test('skips modules not opted in', () => {
    expect(selectPollTargets([base({ autoUpgrade: false })])).toEqual([]);
  });

  test('skips modules already up to date or ahead', () => {
    expect(selectPollTargets([base({ installed: '1.0.1', latest: '1.0.1' })])).toEqual([]);
    expect(selectPollTargets([base({ installed: '1.0.2', latest: '1.0.1' })])).toEqual([]);
  });

  test('skips modules absent from the registry (latest=null)', () => {
    expect(selectPollTargets([base({ latest: null })])).toEqual([]);
  });

  test('picks only the eligible subset from a mixed set', () => {
    const targets = selectPollTargets([
      base({ moduleId: 'a', installed: '1.0.0', latest: '1.0.1', autoUpgrade: true }),
      base({ moduleId: 'b', installed: '1.0.0', latest: '2.0.0', autoUpgrade: false }),
      base({ moduleId: 'c', installed: '1.0.0', latest: null, autoUpgrade: true }),
      base({ moduleId: 'd', installed: '1.0.0', latest: '1.0.0', autoUpgrade: true }),
    ]);
    expect(targets.map((t) => t.moduleId)).toEqual(['a']);
  });
});

describe('needsPreUpgradeBackup (ISS-0168 — gate on the TARGET version manifest)', () => {
  // The regression: the upgrade that FIRST adds on_backup must still back up.
  // The installed version lacked the hook; the target (passed here) adds it.
  test('safe posture + target adds on_backup → backs up', () => {
    expect(needsPreUpgradeBackup('safe', withBackupHook)).toBe(true);
  });

  test('safe posture + target has no on_backup → does not back up', () => {
    expect(needsPreUpgradeBackup('safe', noBackupHook)).toBe(false);
  });

  test('fast posture (patch/revision) never backs up, even with on_backup', () => {
    expect(needsPreUpgradeBackup('fast', withBackupHook)).toBe(false);
  });

  test('safe posture + no hooks block at all → does not back up', () => {
    expect(needsPreUpgradeBackup('safe', manifest(undefined))).toBe(false);
  });
});
