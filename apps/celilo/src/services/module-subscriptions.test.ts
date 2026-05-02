import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineEvents, openBus } from '@celilo/event-bus';
import type { ModuleManifest } from '../manifest/schema';
import {
  registerModuleSubscriptions,
  resolveSubscription,
  unregisterModuleSubscriptions,
} from './module-subscriptions';

const baseManifest = (overrides: Partial<ModuleManifest> = {}): ModuleManifest => ({
  celilo_contract: '1.0',
  id: 'lunacycle',
  name: 'Lunacycle',
  version: '1.0.0',
  requires: { capabilities: [] },
  provides: { capabilities: [] },
  variables: { owns: [], imports: [] },
  ...overrides,
});

describe('resolveSubscription', () => {
  it('substitutes $self in pattern and ${MODULE_PATH} in handler', () => {
    const resolved = resolveSubscription(
      {
        name: 'smoke-after-deploy',
        pattern: 'deploy.completed.$self',
        handler: 'bun ${MODULE_PATH}/celilo/scripts/smoke.ts',
      },
      'lunacycle',
      '/var/lib/celilo/modules/lunacycle',
    );

    expect(resolved.name).toBe('lunacycle.smoke-after-deploy');
    expect(resolved.pattern).toBe('deploy.completed.lunacycle');
    expect(resolved.handler).toBe('bun /var/lib/celilo/modules/lunacycle/celilo/scripts/smoke.ts');
    expect(resolved.registeredBy).toBe('lunacycle');
  });

  it('only substitutes $self when followed by . or end-of-string', () => {
    // `$selfish` would not be a real pattern but we want to ensure the
    // substitution doesn't accidentally rewrite identifier-like names.
    const resolved = resolveSubscription(
      {
        name: 'a',
        pattern: '$self.x.$selfish',
        handler: 'echo',
      },
      'foo',
      '/p',
    );
    expect(resolved.pattern).toBe('foo.x.$selfish');
  });

  it('passes through max_attempts and timeout_ms when set', () => {
    const resolved = resolveSubscription(
      {
        name: 'a',
        pattern: 'x',
        handler: 'echo',
        max_attempts: 5,
        timeout_ms: 90000,
      },
      'foo',
      '/p',
    );
    expect(resolved.maxAttempts).toBe(5);
    expect(resolved.timeoutMs).toBe(90000);
  });
});

describe('register / unregister roundtrip', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'modsubs-test-'));
    dbPath = join(dir, 'events.db');
    process.env.CELILO_EVENT_BUS_PATH = dbPath;
  });
  afterEach(() => {
    process.env.CELILO_EVENT_BUS_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('manifest with no subscriptions is a no-op', () => {
    const result = registerModuleSubscriptions(baseManifest(), '/p');
    expect(result.registered).toBe(0);
  });

  it('registers each subscription as a row, names scoped to module id', () => {
    const result = registerModuleSubscriptions(
      baseManifest({
        subscriptions: [
          {
            name: 'smoke',
            pattern: 'deploy.completed.$self',
            handler: 'bun ${MODULE_PATH}/x.ts',
          },
          {
            name: 'on-cert-rotated',
            pattern: 'cert.rotated',
            handler: 'echo',
          },
        ],
      }),
      '/var/lib/celilo/modules/lunacycle',
    );
    expect(result.registered).toBe(2);

    const bus = openBus({ dbPath, events: defineEvents({}) });
    try {
      const rows = bus.db
        .query<{ name: string; pattern: string; handler: string }, []>(
          'SELECT name, pattern, handler FROM subscribers ORDER BY name',
        )
        .all();
      expect(rows).toEqual([
        {
          name: 'lunacycle.on-cert-rotated',
          pattern: 'cert.rotated',
          handler: 'echo',
        },
        {
          name: 'lunacycle.smoke',
          pattern: 'deploy.completed.lunacycle',
          handler: 'bun /var/lib/celilo/modules/lunacycle/x.ts',
        },
      ]);
    } finally {
      bus.close();
    }
  });

  it('re-registering the same manifest is idempotent (updates rows in place)', () => {
    const m = baseManifest({
      subscriptions: [{ name: 's', pattern: 'a', handler: 'echo first' }],
    });
    registerModuleSubscriptions(m, '/p');
    // Edit the in-memory manifest and re-register; same name, new handler.
    if (!m.subscriptions) throw new Error('subscriptions missing');
    m.subscriptions[0].handler = 'echo second';
    registerModuleSubscriptions(m, '/p');

    const bus = openBus({ dbPath, events: defineEvents({}) });
    try {
      const rows = bus.db
        .query<{ count: number }, []>('SELECT COUNT(*) AS count FROM subscribers')
        .get();
      expect(rows?.count).toBe(1);
      const row = bus.db.query<{ handler: string }, []>('SELECT handler FROM subscribers').get();
      expect(row?.handler).toBe('echo second');
    } finally {
      bus.close();
    }
  });

  it('unregister removes all subscriptions for the module, scoped by name prefix', () => {
    registerModuleSubscriptions(
      baseManifest({
        id: 'lunacycle',
        subscriptions: [
          { name: 'a', pattern: 'x.$self', handler: 'echo' },
          { name: 'b', pattern: 'y.$self', handler: 'echo' },
        ],
      }),
      '/p',
    );
    // Another module's subs should NOT be touched.
    registerModuleSubscriptions(
      baseManifest({
        id: 'authentik',
        subscriptions: [{ name: 'a', pattern: 'z.$self', handler: 'echo' }],
      }),
      '/p',
    );

    const result = unregisterModuleSubscriptions('lunacycle');
    expect(result.unregistered).toBe(2);

    const bus = openBus({ dbPath, events: defineEvents({}) });
    try {
      const rows = bus.db
        .query<{ name: string }, []>('SELECT name FROM subscribers ORDER BY name')
        .all();
      expect(rows).toEqual([{ name: 'authentik.a' }]);
    } finally {
      bus.close();
    }
  });
});
