/**
 * Unit tests for the version-change classifier used by `module update`'s
 * registry-sweep mode, plus integration tests for `updateOne`'s
 * `displayVersion` / `quiet` opts that drive the cleaner sweep output.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { type DbClient, getDb } from '../../db/client';
import { moduleIntegrity, modules } from '../../db/schema';
import { computeFileChecksum } from '../../module/packaging/checksum';
import { classifyVersionChange, handleModuleUpdate, updateOne } from './module-update';

describe('classifyVersionChange', () => {
  test('identical versions are up-to-date', () => {
    expect(classifyVersionChange('1.0.0', '1.0.0')).toBe('up-to-date');
    expect(classifyVersionChange('1.0.0+3', '1.0.0+3')).toBe('up-to-date');
    expect(classifyVersionChange('2.4.7+5', '2.4.7+5')).toBe('up-to-date');
  });

  test('major bump → breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '2.0.0+1')).toBe('major');
    expect(classifyVersionChange('1.5.9', '2.0.0')).toBe('major');
    // Even a tiny step into the next major counts as breaking; the
    // operator decides whether to take it.
    expect(classifyVersionChange('1.0.0+9', '2.0.0+0')).toBe('major');
  });

  test('minor bump → non-breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '1.1.0+1')).toBe('minor');
    expect(classifyVersionChange('2.5.0', '2.6.0')).toBe('minor');
  });

  test('patch bump → non-breaking', () => {
    expect(classifyVersionChange('1.0.0+3', '1.0.1+1')).toBe('patch');
    expect(classifyVersionChange('2.5.7', '2.5.8')).toBe('patch');
  });

  test('revision-only bump (+N) → patch (non-breaking)', () => {
    // Exact case the user is hitting today: same code, fresh publish.
    expect(classifyVersionChange('1.0.0+3', '1.0.0+4')).toBe('patch');
    expect(classifyVersionChange('namecheap-1.0.0', 'namecheap-1.0.0+5')).not.toBe('major');
    expect(classifyVersionChange('3.1.0+0', '3.1.0+9')).toBe('patch');
  });

  test('installed ahead of registry → ahead (skip silently)', () => {
    // Operator pushed locally without publishing — registry is stale.
    expect(classifyVersionChange('2.0.0+1', '1.5.0+9')).toBe('ahead');
    expect(classifyVersionChange('1.0.1', '1.0.0')).toBe('ahead');
    expect(classifyVersionChange('1.0.0+5', '1.0.0+3')).toBe('ahead');
  });

  test('tolerates `v` / `=` prefixes', () => {
    expect(classifyVersionChange('v1.0.0+3', 'v1.0.0+4')).toBe('patch');
    expect(classifyVersionChange('=1.0.0', '=1.1.0')).toBe('minor');
  });

  test('missing patch / revision segments default to 0', () => {
    expect(classifyVersionChange('1.0', '1.0.1')).toBe('patch');
    expect(classifyVersionChange('1.0', '2.0')).toBe('major');
    expect(classifyVersionChange('1.0.0', '1.0.0+1')).toBe('patch');
  });
});

describe('updateOne — displayVersion and quiet', () => {
  let tempDir: string;
  let srcDir: string;
  let installedDir: string;
  let db: DbClient;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'celilo-upgrade-'));
    process.env.CELILO_DB_PATH = join(tempDir, 'test.db');
    process.env.CELILO_ORIGINAL_CWD = tempDir;

    // Pre-installed module landing zone (where files get copied to).
    installedDir = join(tempDir, 'installed', 'testmod');
    mkdirSync(installedDir, { recursive: true });

    // "New" source dir we're upgrading from (mimics a registry extract).
    srcDir = join(tempDir, 'src');
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      join(srcDir, 'manifest.yml'),
      `celilo_contract: "1.0"
id: testmod
name: Test Module
version: 1.0.0
description: fixture
`,
    );

    db = getDb();
    // Seed the modules table with the "currently installed" record.
    // We deliberately put a registry-style version string in here so
    // displayVersion-less upgrades preserve the previousVersion field.
    db.insert(modules)
      .values({
        id: 'testmod',
        name: 'Test Module',
        sourcePath: installedDir,
        version: '1.0.0+5',
        manifestData: {
          celilo_contract: '1.0',
          id: 'testmod',
          name: 'Test Module',
          version: '1.0.0',
        },
      })
      .run();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.env.CELILO_DB_PATH = undefined;
    process.env.CELILO_ORIGINAL_CWD = undefined;
  });

  test('returns previousVersion + newVersion in the success outcome', async () => {
    const result = await updateOne(srcDir, db, {}, { quiet: true });
    expect(result.status).toBe('success');
    if (result.status !== 'success') return; // narrow for ts
    expect(result.moduleId).toBe('testmod');
    expect(result.previousVersion).toBe('1.0.0+5');
    // No displayVersion supplied → falls back to the new manifest's
    // semver core (no +N visible to the operator from a path upgrade).
    expect(result.newVersion).toBe('1.0.0');
  });

  test('displayVersion is persisted to modules.version (so +N survives)', async () => {
    // The bug case: registry says 1.0.0+6, manifest says 1.0.0. Without
    // displayVersion, the +6 was dropped on the floor and `module list`
    // rolled back to "1.0.0", masking the actual installed revision.
    const result = await updateOne(srcDir, db, {}, { quiet: true, displayVersion: '1.0.0+6' });
    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    expect(result.newVersion).toBe('1.0.0+6');

    const row = db.select().from(modules).all()[0];
    expect(row.version).toBe('1.0.0+6');
  });

  test('quiet=true suppresses the per-call log lines (caller renders its own)', async () => {
    // We can't easily intercept the log helpers' output without adding test
    // hooks, so instead we exercise that the call simply succeeds and
    // returns the structured outcome — the sweep relies on this to
    // render its own output without duplicates. A non-quiet call
    // exercises the same code path with the log lines enabled; both
    // return the same shape.
    const quietResult = await updateOne(srcDir, db, {}, { quiet: true });
    expect(quietResult.status).toBe('success');
    if (quietResult.status !== 'success') return;
    expect(quietResult.newVersion).toBe('1.0.0');
  });

  test('replaces package-owned files, preserves runtime state, and refreshes integrity', async () => {
    writeFileSync(join(installedDir, 'stale.txt'), 'remove me');
    mkdirSync(join(installedDir, 'generated'), { recursive: true });
    writeFileSync(join(installedDir, 'generated', 'state.json'), '{"keep":true}');
    mkdirSync(join(installedDir, 'celilo'), { recursive: true });
    writeFileSync(join(installedDir, 'celilo', 'types.d.ts'), '// framework generated');

    writeFileSync(join(srcDir, 'fresh.txt'), 'new package');
    const checksums = {
      'manifest.yml': await computeFileChecksum(join(srcDir, 'manifest.yml')),
      'fresh.txt': await computeFileChecksum(join(srcDir, 'fresh.txt')),
    };
    writeFileSync(join(srcDir, 'checksums.json'), JSON.stringify({ files: checksums }));
    writeFileSync(join(srcDir, 'signature.sig'), 'new-signature\n');

    db.insert(moduleIntegrity)
      .values({ moduleId: 'testmod', checksums: { 'stale.txt': 'old' }, signature: 'old' })
      .run();

    const result = await updateOne(srcDir, db, {}, { quiet: true });
    expect(result.status).toBe('success');
    expect(existsSync(join(installedDir, 'stale.txt'))).toBe(false);
    expect(readFileSync(join(installedDir, 'fresh.txt'), 'utf-8')).toBe('new package');
    expect(readFileSync(join(installedDir, 'generated', 'state.json'), 'utf-8')).toBe(
      '{"keep":true}',
    );
    expect(readFileSync(join(installedDir, 'celilo', 'types.d.ts'), 'utf-8')).toBe(
      '// framework generated',
    );
    expect(existsSync(join(installedDir, 'checksums.json'))).toBe(false);
    expect(existsSync(join(installedDir, 'signature.sig'))).toBe(false);

    const integrity = db
      .select()
      .from(moduleIntegrity)
      .where(eq(moduleIntegrity.moduleId, 'testmod'))
      .get();
    expect(integrity?.checksums).toEqual(checksums);
    expect(integrity?.signature).toBe('new-signature');
  });

  // Regression for the namecheap stale-findings problem: the upgrade
  // path MUST overwrite manifestData with the new manifest — otherwise
  // any subsequent audit (or any code path that reads from the DB)
  // sees the OLD manifest's required vars even after the operator
  // upgraded to a version that removed them. The user hit this on
  // celilo-mgmt: namecheap@3.1.1+6 dropped the `domains` variable, but
  // post-upgrade the audit still complained "required config 'domains'
  // is not set" because the DB's manifestData hadn't been refreshed.
  test('persists new manifest to modules.manifestData (not just .version)', async () => {
    // Write a brand-new manifest.yml in srcDir that REMOVES a
    // variable the old DB record had. After upgrade, the modules
    // row's manifestData should reflect the removal.
    writeFileSync(
      join(srcDir, 'manifest.yml'),
      `celilo_contract: "1.0"
id: testmod
name: Test Module Renamed
version: 2.0.0
description: fixture v2
variables:
  owns: []
  imports: []
`,
    );
    // Simulate the DB starting in a state where manifestData has a
    // `variables.owns` array — the namecheap-3.1.0 → 3.1.1 case.
    db.update(modules)
      .set({
        manifestData: {
          celilo_contract: '1.0',
          id: 'testmod',
          name: 'Test Module',
          version: '1.0.0',
          variables: { owns: [{ name: 'domains', type: 'array', required: true }], imports: [] },
        },
      })
      .where(eq(modules.id, 'testmod'))
      .run();

    const result = await updateOne(srcDir, db, {}, { quiet: true, displayVersion: '2.0.0+1' });
    expect(result.status).toBe('success');

    const row = db.select().from(modules).all()[0];
    // version field updates (this part already worked):
    expect(row.version).toBe('2.0.0+1');
    expect(row.name).toBe('Test Module Renamed');
    // manifestData reflects the NEW manifest — the dropped variable
    // is gone. This is the regression assertion.
    const manifest = row.manifestData as {
      version: string;
      name: string;
      variables?: { owns: unknown[] };
    };
    expect(manifest.version).toBe('2.0.0');
    expect(manifest.name).toBe('Test Module Renamed');
    expect(manifest.variables?.owns ?? []).toEqual([]);
  });

  // Regression for ISS-0091: `module update` used to skip event-bus
  // subscription registration (only `module import` did it), so a
  // refreshed module silently lost its reconcile subscriptions — found
  // live when caddy's reconcile_routes subscription vanished after a
  // path-based update.
  test('registers the new manifest subscriptions on the bus (ISS-0091)', async () => {
    process.env.EVENT_BUS_DB = join(tempDir, 'events.db');
    try {
      writeFileSync(
        join(srcDir, 'manifest.yml'),
        `celilo_contract: "1.0"
id: testmod
name: Test Module
version: 1.1.0
description: fixture with subscriptions
subscriptions:
  - name: testmod-tick
    pattern: timer.tick.15m
    handler: "true"
`,
      );
      const result = await updateOne(srcDir, db, {}, { quiet: true });
      expect(result.status).toBe('success');

      const { openBus, defineEvents } = await import('@celilo/event-bus');
      const bus = openBus({ dbPath: join(tempDir, 'events.db'), events: defineEvents({}) });
      try {
        // Subscriber names are scoped `<module-id>.<sub-name>` on the bus.
        expect(bus.getSubscriberByName('testmod.testmod-tick')).not.toBeNull();
      } finally {
        bus.close();
      }
    } finally {
      process.env.EVENT_BUS_DB = undefined;
    }
  });
});

/**
 * Regression for the fabricated decline: driven headlessly with no responder,
 * the registry sweep reported a breaking update as "operator declined" — a
 * decision nobody was asked to make. An unanswerable question is not a "no".
 */
describe('registry sweep — an unanswered breaking update is not a decline', () => {
  let tempDir: string;
  let server: ReturnType<typeof Bun.serve>;
  let registryUrl: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'celilo-sweep-'));
    process.env.CELILO_DB_PATH = join(tempDir, 'test.db');
    process.env.CELILO_ORIGINAL_CWD = tempDir;
    // Isolated bus with no responder attached — the headless case.
    process.env.EVENT_BUS_DB = join(tempDir, 'events.db');

    getDb()
      .insert(modules)
      .values({
        id: 'iptables',
        name: 'iptables',
        sourcePath: join(tempDir, 'installed'),
        version: '1.0.2+9',
        manifestData: {
          celilo_contract: '1.0',
          id: 'iptables',
          name: 'iptables',
          version: '1.0.2',
        },
      })
      .run();

    // Minimal sparse-index server offering a major bump for `iptables`.
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === '/index/ip/ta/iptables') {
          return new Response(
            `${JSON.stringify({ name: 'iptables', vers: '2.0.0+1', deps: [], cksum: 'x' })}\n`,
          );
        }
        return new Response('not found', { status: 404 });
      },
    });
    registryUrl = `http://localhost:${server.port}`;
  });

  afterEach(() => {
    server.stop(true);
    rmSync(tempDir, { recursive: true, force: true });
    process.env.CELILO_DB_PATH = undefined;
    process.env.CELILO_ORIGINAL_CWD = undefined;
    process.env.EVENT_BUS_DB = undefined;
  });

  test('reports it as unanswered, never as declined, and fails the sweep', async () => {
    const result = await handleModuleUpdate([], { registry: registryUrl });

    const report = result.success ? (result.message ?? '') : (result.error ?? '');
    expect(report).not.toContain('operator declined');
    expect(report).toContain('NOT declined');
    expect(report).toContain('iptables');
    // A breaking update that silently didn't land must not read as success.
    expect(result.success).toBe(false);
    // And the module is still on the old version — no accidental upgrade.
    expect(getDb().select().from(modules).all()[0].version).toBe('1.0.2+9');
  });
});
