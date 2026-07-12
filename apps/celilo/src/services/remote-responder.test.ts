import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type BusEvent, defineEvents, openBus } from '@celilo/event-bus';
import { type WireInterview, startRemoteResponder } from './remote-responder';

const NO_SCHEMAS = defineEvents({});

let dir: string;
let busDbPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'celilo-remresp-'));
  busDbPath = join(dir, 'events.db');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test('forwards an interview.required question to ask and replies with the answer', async () => {
  const asked: WireInterview[] = [];
  const responder = startRemoteResponder({
    busDbPath,
    ask: async (iv) => {
      asked.push(iv);
      return 'acme.example.com';
    },
  });

  const bus = openBus({ dbPath: busDbPath, events: NO_SCHEMAS });
  try {
    const replies = (await bus.query(
      'interview.required.site.hostname' as never,
      {
        scope: 'site',
        key: 'hostname',
        kind: 'text',
        message: 'Hostname for the site?',
        required: true,
      } as never,
      { timeoutMs: 8000, pollIntervalMs: 100, expect: 'first' } as never,
    )) as BusEvent[];

    expect(replies).toHaveLength(1);
    expect((replies[0].payload as { value: unknown }).value).toBe('acme.example.com');
    expect(asked).toHaveLength(1);
    expect(asked[0].message).toBe('Hostname for the site?');
    expect(asked[0].kind).toBe('text');
  } finally {
    bus.close();
    responder.close();
  }
}, 15_000);

test('answers responder.probe with kind daemon', async () => {
  const responder = startRemoteResponder({ busDbPath, ask: async () => 'unused' });

  const bus = openBus({ dbPath: busDbPath, events: NO_SCHEMAS });
  try {
    const replies = (await bus.query(
      'responder.probe' as never,
      {} as never,
      {
        timeoutMs: 8000,
        pollIntervalMs: 100,
        expect: 'first',
      } as never,
    )) as BusEvent[];

    expect(replies).toHaveLength(1);
    expect((replies[0].payload as { kind: string }).kind).toBe('daemon');
  } finally {
    bus.close();
    responder.close();
  }
}, 15_000);
