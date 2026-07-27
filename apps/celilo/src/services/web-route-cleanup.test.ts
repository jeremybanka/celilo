import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunResult, Runner } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { capabilities, moduleConfigs, modules, webRoutes } from '../db/schema';
import { setupTestDatabase } from '../test-utils/setup-test-db';
import type { RouteReconcileWaitResult } from './celilo-events';
import { cleanupWebRoutesForModule } from './web-route-cleanup';

const CADDY_IP = '10.0.10.10';

const CLEAN_RECONCILE: RouteReconcileWaitResult = {
  events: 1,
  succeeded: 1,
  failed: 0,
  timedOut: false,
  noDispatcher: false,
};

function createRecordingRunner(result: Partial<RunResult> = {}): Runner & { calls: string[] } {
  const calls: string[] = [];
  const runner = ((cmd: string) => {
    calls.push(cmd);
    return { ok: true, stdout: '', stderr: '', ...result } as RunResult;
  }) as Runner & { calls: string[] };
  runner.calls = calls;
  return runner;
}

describe('cleanupWebRoutesForModule', () => {
  let dir: string;
  let db: DbClient;

  async function seedModule(id: string): Promise<void> {
    db.insert(modules)
      .values({
        id,
        name: id,
        version: '1.0.0',
        manifestData: {},
        sourcePath: `/tmp/${id}`,
      })
      .run();
  }

  async function seedCaddyProvider(): Promise<void> {
    await seedModule('caddy');
    db.insert(capabilities)
      .values({ moduleId: 'caddy', capabilityName: 'public_web', version: '3.0.0', data: {} })
      .run();
    db.insert(moduleConfigs)
      .values({
        moduleId: 'caddy',
        key: 'target_ip',
        value: `${CADDY_IP}/24`,
        valueJson: JSON.stringify(`${CADDY_IP}/24`),
      })
      .run();
  }

  function seedRoute(
    moduleId: string,
    slug: string,
    path: string,
    type: 'static' | 'reverse_proxy',
  ) {
    db.insert(webRoutes)
      .values({
        slug,
        moduleId,
        type,
        path,
        hostname: 'iamtheinternet.org',
        targetHost: type === 'reverse_proxy' ? '10.0.20.5' : null,
        targetPort: type === 'reverse_proxy' ? 8080 : null,
      })
      .run();
  }

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'wrc-'));
    const dbPath = join(dir, 'celilo.db');
    process.env.CELILO_DB_PATH = dbPath;
    db = await setupTestDatabase(dbPath);
  });

  afterEach(() => {
    db.$client.close();
    process.env.CELILO_DB_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  test('deletes routes, reclaims the asset root, and emits the reconcile', async () => {
    await seedCaddyProvider();
    await seedModule('hello-foo');
    seedRoute('hello-foo', 'foo', '/foo', 'static');

    const run = createRecordingRunner();
    let emittedFor: string | undefined;

    const result = await cleanupWebRoutesForModule({
      moduleId: 'hello-foo',
      db,
      run,
      emitAndWait: async (triggeredBy) => {
        emittedFor = triggeredBy;
        return CLEAN_RECONCILE;
      },
    });

    expect(result.routesRemoved).toBe(1);
    expect(result.assetDirsRemoved).toEqual(['/srv/www/foo']);
    expect(result.warnings).toEqual([]);
    expect(emittedFor).toBe('hello-foo');

    expect(run.calls).toHaveLength(1);
    expect(run.calls[0]).toContain(`root@${CADDY_IP}`);
    expect(run.calls[0]).toContain('rm -rf');
    expect(run.calls[0]).toContain('/srv/www/foo');

    const remaining = db.select().from(webRoutes).where(eq(webRoutes.moduleId, 'hello-foo')).all();
    expect(remaining).toHaveLength(0);
  });

  test('leaves other modules routes alone', async () => {
    await seedCaddyProvider();
    await seedModule('hello-foo');
    await seedModule('hello-bar');
    seedRoute('hello-foo', 'foo', '/foo', 'static');
    seedRoute('hello-bar', 'bar', '/bar', 'static');

    const run = createRecordingRunner();
    await cleanupWebRoutesForModule({
      moduleId: 'hello-foo',
      db,
      run,
      emitAndWait: async () => CLEAN_RECONCILE,
    });

    const survivors = db.select().from(webRoutes).all();
    expect(survivors.map((r) => r.moduleId)).toEqual(['hello-bar']);
    // Only /srv/www/foo is touched — the sibling's asset root must survive.
    expect(run.calls.join('\n')).not.toContain('/srv/www/bar');
  });

  test('no-ops when the module owns no routes (its on_uninstall already ran)', async () => {
    await seedCaddyProvider();
    await seedModule('celilo-website');

    const run = createRecordingRunner();
    let emitted = false;

    const result = await cleanupWebRoutesForModule({
      moduleId: 'celilo-website',
      db,
      run,
      emitAndWait: async () => {
        emitted = true;
        return CLEAN_RECONCILE;
      },
    });

    expect(result).toEqual({ routesRemoved: 0, assetDirsRemoved: [], warnings: [] });
    expect(run.calls).toHaveLength(0);
    // No redundant reconcile on every module removal.
    expect(emitted).toBe(false);
  });

  test('skips the remote rm for reverse-proxy routes (no assets on the host)', async () => {
    await seedCaddyProvider();
    await seedModule('forgejo');
    seedRoute('forgejo', 'forgejo', '/git', 'reverse_proxy');

    const run = createRecordingRunner();
    const result = await cleanupWebRoutesForModule({
      moduleId: 'forgejo',
      db,
      run,
      emitAndWait: async () => CLEAN_RECONCILE,
    });

    expect(result.routesRemoved).toBe(1);
    expect(run.calls).toHaveLength(0);
  });

  test('still deletes routes when the asset rm fails', async () => {
    await seedCaddyProvider();
    await seedModule('hello-foo');
    seedRoute('hello-foo', 'foo', '/foo', 'static');

    const run = createRecordingRunner({ ok: false, stderr: 'host unreachable' });
    const result = await cleanupWebRoutesForModule({
      moduleId: 'hello-foo',
      db,
      run,
      emitAndWait: async () => CLEAN_RECONCILE,
    });

    expect(result.routesRemoved).toBe(1);
    expect(result.assetDirsRemoved).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/Failed to remove \/srv\/www\/foo/);
    expect(db.select().from(webRoutes).all()).toHaveLength(0);
  });

  test('warns when no provider is deployed to clean assets from', async () => {
    await seedModule('hello-foo');
    seedRoute('hello-foo', 'foo', '/foo', 'static');

    const run = createRecordingRunner();
    const result = await cleanupWebRoutesForModule({
      moduleId: 'hello-foo',
      db,
      run,
      emitAndWait: async () => CLEAN_RECONCILE,
    });

    expect(result.routesRemoved).toBe(1);
    expect(run.calls).toHaveLength(0);
    expect(result.warnings.join(' ')).toMatch(/No public_web provider host found/);
  });

  test('warns — but does not throw — when the provider never reconciles', async () => {
    await seedCaddyProvider();
    await seedModule('hello-foo');
    seedRoute('hello-foo', 'foo', '/foo', 'static');

    const result = await cleanupWebRoutesForModule({
      moduleId: 'hello-foo',
      db,
      run: createRecordingRunner(),
      emitAndWait: async () => ({
        events: 1,
        succeeded: 0,
        failed: 0,
        timedOut: false,
        noDispatcher: true,
      }),
    });

    expect(result.routesRemoved).toBe(1);
    expect(result.warnings.join(' ')).toMatch(/no event dispatcher is running/);
  });
});
