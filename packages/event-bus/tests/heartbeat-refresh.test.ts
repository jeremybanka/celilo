import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { z } from 'zod';
import { BUS_VERSION, type Bus, openBus, runDispatcher } from '../src/index';
import { defineEvents } from '../src/registry';
import { makeTempDb } from './helpers';

const events = defineEvents({ noop: z.object({}) });

// ISS-0121: the dispatcher heartbeat UPSERT used to refresh only last_heartbeat
// and pid on conflict, freezing started_at + version at the first-ever insert.
// That made the doctor's "running current code" check (started_at < installed-
// code mtime) permanently stuck after any code update, with a "restart to fix"
// remediation that could never move started_at. A restart must refresh the row.
describe('dispatcher heartbeat currency (ISS-0121)', () => {
  let bus: Bus;
  let cleanup: () => void;

  beforeEach(() => {
    const t = makeTempDb();
    cleanup = t.cleanup;
    bus = openBus({ dbPath: t.path, events });
  });
  afterEach(() => {
    bus.dispatcherStop?.();
    bus.close();
    cleanup();
  });

  it('a restart refreshes started_at and version — not frozen at the first-ever insert', async () => {
    // Simulate a stale heartbeat left by a prior process for this dispatcher_id.
    const staleStart = Date.now() - 5 * 24 * 60 * 60 * 1000;
    bus.db.run(
      `INSERT INTO dispatcher_heartbeat (dispatcher_id, last_heartbeat, started_at, pid, version)
       VALUES (?, ?, ?, ?, ?)`,
      [bus.dispatcherId, staleStart, staleStart, 999, '0.0.1'],
    );

    // A (re)start writes a heartbeat that must overwrite the stale row.
    const handle = runDispatcher(bus, { pollIntervalMs: 20 });
    await new Promise((r) => setTimeout(r, 100));
    await handle.stop();

    const row = bus.db
      .query<{ started_at: number; version: string }, [string]>(
        'SELECT started_at, version FROM dispatcher_heartbeat WHERE dispatcher_id = ?',
      )
      .get(bus.dispatcherId);

    expect(row).not.toBeNull();
    // started_at reset to THIS process's start (recent), not the frozen 5-day-old value.
    expect(row?.started_at).toBeGreaterThan(staleStart);
    // version reports the current code, not the frozen '0.0.1'.
    expect(row?.version).toBe(BUS_VERSION);
  });
});
