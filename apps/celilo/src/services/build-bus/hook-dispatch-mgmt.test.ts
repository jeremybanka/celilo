/**
 * End-to-end test: build-bus hook dispatcher → modules/celilo-mgmt's
 * on_upstream_publish rules → self-update script (with the actual
 * `bun add -g` replaced by a noop so the test doesn't mutate the
 * operator's global install).
 *
 * Confirms the manifest's match rules pick the right hook for a
 * given event AND that the dispatcher passes the expected env vars
 * to the script.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PublishEvent } from '@celilo/event-bus/build-bus';
import { parse as parseYaml } from 'yaml';
import type { ModuleHookContext, UpstreamHookEntry } from './hook-dispatch';
import { startHookDispatcher } from './hook-dispatcher';

const REPO_ROOT = join(__dirname, '..', '..', '..', '..', '..');

function loadCeliloMgmtHooks(): UpstreamHookEntry[] {
  // Parse the real modules/celilo-mgmt/manifest.yml so this test
  // tracks the actual deployed manifest — drift here is a test
  // failure rather than silent breakage.
  const manifestPath = join(REPO_ROOT, 'modules', 'celilo-mgmt', 'manifest.yml');
  const parsed = parseYaml(readFileSync(manifestPath, 'utf-8')) as {
    hooks?: { on_upstream_publish?: UpstreamHookEntry[] };
  };
  return parsed.hooks?.on_upstream_publish ?? [];
}

function buildEvent(overrides: Partial<PublishEvent> = {}): PublishEvent {
  return {
    eventId: 'evt-1',
    timestamp: new Date().toISOString(),
    registry: 'npm',
    tag: 'latest',
    package: { name: '@celilo/cli', version: '0.4.0' },
    ...overrides,
  };
}

describe('hook-dispatcher → modules/celilo-mgmt', () => {
  let tmpModuleDir: string;

  beforeEach(() => {
    // Use the real manifest's hooks but point them at a noop script
    // in a temp dir so we don't actually shell out to `bun add -g`.
    tmpModuleDir = mkdtempSync(join(tmpdir(), 'celilo-mgmt-hook-test-'));
    mkdirSync(join(tmpModuleDir, 'scripts'), { recursive: true });
    const scriptPath = join(tmpModuleDir, 'scripts', 'on_upstream_publish.sh');
    // Record the env we received so the test can verify the dispatcher
    // passed the right vars. Sentinel file lives in tmpModuleDir.
    const logPath = join(tmpModuleDir, 'invocations.log');
    writeFileSync(
      scriptPath,
      `#!/usr/bin/env bash
echo "name=$CELILO_EVENT_PACKAGE_NAME version=$CELILO_EVENT_PACKAGE_VERSION tag=$CELILO_EVENT_TAG" >> ${logPath}
exit 0
`,
    );
    chmodSync(scriptPath, 0o755);
  });

  afterEach(() => {
    rmSync(tmpModuleDir, { recursive: true, force: true });
  });

  function buildModuleContext(): ModuleHookContext {
    const hooks = loadCeliloMgmtHooks();
    // Rewrite the script path to point at the temp noop. The match
    // rules from the real manifest are preserved — that's what we're
    // testing.
    return {
      moduleId: 'celilo-mgmt',
      sourcePath: tmpModuleDir,
      hooks,
    };
  }

  test('the real manifest declares two on_upstream_publish hooks (cli + e2e)', () => {
    const hooks = loadCeliloMgmtHooks();
    expect(hooks).toHaveLength(2);
    const names = hooks.map((h) => h.name).sort();
    expect(names).toEqual(['self-update-celilo-cli', 'self-update-celilo-e2e']);
  });

  test('a @celilo/cli@latest event fires the celilo-cli hook only', async () => {
    const dispatcher = await startHookDispatcher({
      loadModules: () => [buildModuleContext()],
    });
    const results = await dispatcher.handleEvent(
      buildEvent({ package: { name: '@celilo/cli', version: '0.5.0' } }),
    );
    await dispatcher.stop();

    expect(results).toHaveLength(1);
    expect(results[0].hookName).toBe('self-update-celilo-cli');
    expect(results[0].exitCode).toBe(0);

    // The log written by the noop script should show the env it received.
    const log = readFileSync(join(tmpModuleDir, 'invocations.log'), 'utf-8');
    expect(log).toContain('name=@celilo/cli version=0.5.0 tag=latest');
  });

  test('a @celilo/e2e@latest event fires the celilo-e2e hook only', async () => {
    const dispatcher = await startHookDispatcher({
      loadModules: () => [buildModuleContext()],
    });
    const results = await dispatcher.handleEvent(
      buildEvent({ package: { name: '@celilo/e2e', version: '0.8.0' } }),
    );
    await dispatcher.stop();

    expect(results).toHaveLength(1);
    expect(results[0].hookName).toBe('self-update-celilo-e2e');
  });

  test('an alpha-tag event for @celilo/cli does NOT fire (tag must be "latest")', async () => {
    const dispatcher = await startHookDispatcher({
      loadModules: () => [buildModuleContext()],
    });
    const results = await dispatcher.handleEvent(
      buildEvent({ tag: 'alpha', package: { name: '@celilo/cli', version: '0.5.0-alpha.0' } }),
    );
    await dispatcher.stop();
    expect(results).toEqual([]);
  });

  test('a non-celilo package (e.g. @celilo/event-bus) does NOT fire', async () => {
    const dispatcher = await startHookDispatcher({
      loadModules: () => [buildModuleContext()],
    });
    const results = await dispatcher.handleEvent(
      buildEvent({ package: { name: '@celilo/event-bus', version: '0.2.0' } }),
    );
    await dispatcher.stop();
    expect(results).toEqual([]);
  });

  test('a non-npm registry event (e.g. celilo-registry module publish) does NOT fire', async () => {
    const dispatcher = await startHookDispatcher({
      loadModules: () => [buildModuleContext()],
    });
    const results = await dispatcher.handleEvent(
      buildEvent({
        registry: 'celilo-registry',
        package: { name: '@celilo/cli', version: '0.5.0' },
      }),
    );
    await dispatcher.stop();
    expect(results).toEqual([]);
  });
});
