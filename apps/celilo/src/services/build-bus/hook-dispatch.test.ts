/**
 * Hook-dispatch tests. The planner is pure (no I/O); the runner
 * spawns bash. We test:
 *
 *   - planHookDispatch: rule matching, env construction, scriptPath
 *     resolution.
 *   - runHookDispatch: real bash spawn with a fixture script.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PublishEvent } from '@celilo/event-bus/build-bus';
import { type ModuleHookContext, planHookDispatch, runHookDispatch } from './hook-dispatch';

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

describe('planHookDispatch', () => {
  test('empty module list → empty plan', () => {
    expect(planHookDispatch(buildEvent(), [])).toEqual([]);
  });

  test('module with no matching hooks → empty plan', () => {
    const modules: ModuleHookContext[] = [
      {
        moduleId: 'lunacycle',
        sourcePath: '/modules/lunacycle',
        hooks: [{ match: { registry: 'celilo-registry' }, script: './reload.sh' }],
      },
    ];
    expect(planHookDispatch(buildEvent({ registry: 'npm' }), modules)).toEqual([]);
  });

  test('matching hook → plan with resolved scriptPath + env', () => {
    const modules: ModuleHookContext[] = [
      {
        moduleId: 'lunacycle',
        sourcePath: '/modules/lunacycle',
        hooks: [
          {
            name: 'rerun-e2e',
            match: { registry: 'npm', package_pattern: '@celilo/*' },
            script: './hooks/rerun.sh',
          },
        ],
      },
    ];
    const plan = planHookDispatch(buildEvent(), modules);
    expect(plan).toHaveLength(1);
    expect(plan[0].scriptPath).toBe('/modules/lunacycle/hooks/rerun.sh');
    expect(plan[0].env.CELILO_EVENT_REGISTRY).toBe('npm');
    expect(plan[0].env.CELILO_EVENT_TAG).toBe('latest');
    expect(plan[0].env.CELILO_EVENT_PACKAGE_NAME).toBe('@celilo/cli');
    expect(plan[0].env.CELILO_EVENT_PACKAGE_VERSION).toBe('0.4.0');
    const payload = JSON.parse(plan[0].env.CELILO_EVENT_PAYLOAD) as PublishEvent;
    expect(payload.package.name).toBe('@celilo/cli');
  });

  test('multiple modules + hooks → one plan entry per match', () => {
    const modules: ModuleHookContext[] = [
      {
        moduleId: 'lunacycle',
        sourcePath: '/modules/lunacycle',
        hooks: [
          { match: { registry: 'npm', package_pattern: '@celilo/cli' }, script: './a.sh' },
          { match: { registry: 'npm', package_pattern: '@celilo/e2e' }, script: './b.sh' },
        ],
      },
      {
        moduleId: 'mgmt',
        sourcePath: '/modules/mgmt',
        hooks: [{ match: { registry: 'celilo-registry' }, script: './c.sh' }],
      },
    ];
    const plan = planHookDispatch(
      buildEvent({ package: { name: '@celilo/cli', version: '0.4.0' } }),
      modules,
    );
    expect(plan).toHaveLength(1);
    expect(plan[0].module.moduleId).toBe('lunacycle');
    expect(plan[0].hook.script).toBe('./a.sh');
  });

  test('snake_case package_pattern in manifest maps to camelCase packagePattern in matcher', () => {
    // Documents the YAML↔JS naming bridge.
    const modules: ModuleHookContext[] = [
      {
        moduleId: 'x',
        sourcePath: '/m',
        hooks: [{ match: { package_pattern: '@celilo/*' }, script: './h.sh' }],
      },
    ];
    expect(planHookDispatch(buildEvent(), modules)).toHaveLength(1);
    expect(
      planHookDispatch(buildEvent({ package: { name: '@other/x', version: '1.0.0' } }), modules),
    ).toHaveLength(0);
  });
});

describe('runHookDispatch', () => {
  let scriptDir: string;

  beforeEach(() => {
    scriptDir = mkdtempSync(join(tmpdir(), 'celilo-hook-dispatch-'));
  });

  afterEach(() => {
    rmSync(scriptDir, { recursive: true, force: true });
  });

  function writeScript(name: string, body: string): string {
    const path = join(scriptDir, name);
    writeFileSync(path, body);
    chmodSync(path, 0o755);
    return path;
  }

  test('runs a script and captures exit 0 + stdout', async () => {
    const scriptPath = writeScript(
      'h.sh',
      '#!/bin/bash\necho "hello $CELILO_EVENT_PACKAGE_NAME"\n',
    );
    const result = await runHookDispatch({
      module: { moduleId: 'm', sourcePath: scriptDir, hooks: [] },
      hook: { match: {}, script: 'h.sh' },
      scriptPath,
      env: {
        CELILO_EVENT_PAYLOAD: '{}',
        CELILO_EVENT_REGISTRY: 'npm',
        CELILO_EVENT_TAG: 'latest',
        CELILO_EVENT_PACKAGE_NAME: '@celilo/cli',
        CELILO_EVENT_PACKAGE_VERSION: '0.4.0',
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('hello @celilo/cli');
    expect(result.timedOut).toBe(false);
  });

  test('captures non-zero exit + stderr', async () => {
    const scriptPath = writeScript('fail.sh', '#!/bin/bash\necho "boom" >&2\nexit 17\n');
    const result = await runHookDispatch({
      module: { moduleId: 'm', sourcePath: scriptDir, hooks: [] },
      hook: { match: {}, script: 'fail.sh' },
      scriptPath,
      env: {
        CELILO_EVENT_PAYLOAD: '{}',
        CELILO_EVENT_REGISTRY: 'npm',
        CELILO_EVENT_TAG: 'latest',
        CELILO_EVENT_PACKAGE_NAME: '@celilo/cli',
        CELILO_EVENT_PACKAGE_VERSION: '0.4.0',
      },
    });
    expect(result.exitCode).toBe(17);
    expect(result.stderr.trim()).toBe('boom');
  });

  test('respects timeout (kills the script and reports timedOut=true)', async () => {
    const scriptPath = writeScript('slow.sh', '#!/bin/bash\nsleep 5\n');
    const result = await runHookDispatch({
      module: { moduleId: 'm', sourcePath: scriptDir, hooks: [] },
      hook: { match: {}, script: 'slow.sh', timeout: 1 },
      scriptPath,
      env: {
        CELILO_EVENT_PAYLOAD: '{}',
        CELILO_EVENT_REGISTRY: 'npm',
        CELILO_EVENT_TAG: 'latest',
        CELILO_EVENT_PACKAGE_NAME: '@celilo/cli',
        CELILO_EVENT_PACKAGE_VERSION: '0.4.0',
      },
    });
    expect(result.timedOut).toBe(true);
    // SIGTERM + 500ms grace → SIGKILL means the inner `sleep` should
    // be reaped within ~2s of the 1-second timeout firing. Give a
    // generous 4s ceiling so we're not flaky on slow CI hosts.
    expect(result.durationMs).toBeLessThan(4000);
  }, 10000);

  test('records spawn error when the script does not exist', async () => {
    const result = await runHookDispatch({
      module: { moduleId: 'm', sourcePath: scriptDir, hooks: [] },
      hook: { match: {}, script: 'does-not-exist.sh' },
      scriptPath: join(scriptDir, 'does-not-exist.sh'),
      env: {
        CELILO_EVENT_PAYLOAD: '{}',
        CELILO_EVENT_REGISTRY: 'npm',
        CELILO_EVENT_TAG: 'latest',
        CELILO_EVENT_PACKAGE_NAME: '@celilo/cli',
        CELILO_EVENT_PACKAGE_VERSION: '0.4.0',
      },
    });
    // bash exits with non-zero when the script file doesn't exist
    // (status 127). Either non-zero exit or a null/spawn-error is
    // acceptable here; we just want NOT-success.
    expect(result.exitCode === 0).toBe(false);
  });
});
