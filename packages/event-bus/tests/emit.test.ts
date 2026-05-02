import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { z } from 'zod';
import { defineEvents } from '../src/registry';
import { openBus, type Bus } from '../src/bus';
import { makeTempDb } from './helpers';

const events = defineEvents({
  'foo.bar': z.object({ value: z.number() }),
  'foo.baz': z.object({ tag: z.string() }),
});

describe('emit', () => {
  let bus: Bus;
  let cleanup: () => void;

  beforeEach(() => {
    const t = makeTempDb();
    cleanup = t.cleanup;
    bus = openBus({ dbPath: t.path, events });
  });
  afterEach(() => {
    bus.close();
    cleanup();
  });

  it('roundtrips an event through getEvent', () => {
    const e = bus.emit('foo.bar', { value: 42 });
    expect(e.id).toBeGreaterThan(0);
    const fetched = bus.getEvent(e.id);
    expect(fetched).toBeDefined();
    expect(fetched!.type).toBe('foo.bar');
    expect(fetched!.payload).toEqual({ value: 42 });
  });

  it('rejects unknown event types', () => {
    expect(() =>
      bus.emitRaw('not.registered', { value: 1 } as never),
    ).toThrow(/not registered/);
  });

  it('rejects payloads that fail schema validation', () => {
    expect(() =>
      bus.emit('foo.bar', { value: 'not-a-number' } as never),
    ).toThrow();
  });

  it('is idempotent on dedup_key', () => {
    const a = bus.emit('foo.bar', { value: 1 }, { dedupKey: 'k1' });
    const b = bus.emit('foo.bar', { value: 999 }, { dedupKey: 'k1' });
    expect(b.id).toBe(a.id);
    // Original payload preserved.
    expect(b.payload).toEqual({ value: 1 });
  });

  it('emits internal events without registry validation', () => {
    expect(() =>
      bus.emitRaw('_internal.something', { custom: 'shape' }),
    ).not.toThrow();
  });
});
