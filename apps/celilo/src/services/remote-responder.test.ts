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

/**
 * When the client can't reach a decider it says so. The responder must relay
 * that as an error reply — the waiting command then fails loudly instead of the
 * question quietly resolving to `defaultValue`, which is how a breaking update
 * came to be recorded as "operator declined".
 */
test('an ask that cannot be answered replies with an error, not the default', async () => {
  const responder = startRemoteResponder({
    busDbPath,
    ask: async () => {
      throw new Error("stdin isn't a terminal and no answer was pre-staged");
    },
  });

  const bus = openBus({ dbPath: busDbPath, events: NO_SCHEMAS });
  try {
    const replies = (await bus.query(
      'interview.required.module-upgrade:iptables.apply_breaking' as never,
      {
        scope: 'module-upgrade:iptables',
        key: 'apply_breaking',
        kind: 'confirm',
        message: 'Apply breaking update for iptables?',
        required: true,
        defaultValue: 'false',
      } as never,
      { timeoutMs: 8000, pollIntervalMs: 100, expect: 'first' } as never,
    )) as BusEvent[];

    expect(replies).toHaveLength(1);
    const payload = replies[0].payload as { value?: unknown; error?: string };
    expect(payload.value).toBeUndefined();
    expect(payload.error).toContain('terminal');
  } finally {
    bus.close();
    responder.close();
  }
}, 15_000);

test('forwards the question scope/key so a client can pre-stage an answer', async () => {
  const asked: WireInterview[] = [];
  const responder = startRemoteResponder({
    busDbPath,
    ask: async (iv) => {
      asked.push(iv);
      return true;
    },
  });

  const bus = openBus({ dbPath: busDbPath, events: NO_SCHEMAS });
  try {
    await bus.query(
      'interview.required.module-upgrade:iptables.apply_breaking' as never,
      {
        scope: 'module-upgrade:iptables',
        key: 'apply_breaking',
        kind: 'confirm',
        message: 'Apply breaking update for iptables?',
        required: true,
      } as never,
      { timeoutMs: 8000, pollIntervalMs: 100, expect: 'first' } as never,
    );
    expect(asked[0].scope).toBe('module-upgrade:iptables');
    expect(asked[0].key).toBe('apply_breaking');
  } finally {
    bus.close();
    responder.close();
  }
}, 15_000);
