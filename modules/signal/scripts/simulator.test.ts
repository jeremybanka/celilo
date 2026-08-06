/**
 * The signal module's client, driven against the signal-cli simulator.
 *
 * `signal-rpc.test.ts` covers the client's branches with a stubbed transport.
 * This drives the same client over real HTTP against a server that behaves
 * like signal-cli — including reporting failures inside an HTTP 200, revoking
 * a device link, and interleaving receipts with real messages.
 *
 * LIMIT, stated plainly: the simulator encodes the same understanding of
 * signal-cli's JSON-RPC surface that the client does. If that understanding is
 * wrong, both are wrong together and this still passes. It proves the client
 * handles a realistic server's SHAPE of behaviour, not that the shape is right.
 * One run against a real daemon is what would settle that.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createSignalNotifier } from './notification';

const ACCOUNT = '+15551234567';
const PETER = '+15550001111';
const PORT = 18102;
const BASE = `http://127.0.0.1:${PORT}`;
// Verified: the real daemon serves JSON-RPC only at this path (404 otherwise).
const RPC = `${BASE}/api/v1/rpc`;

let simulator: ReturnType<typeof Bun.spawn>;

const notifier = createSignalNotifier({
  rpc: { endpoint: RPC, account: ACCOUNT, transport: (u, i) => fetch(u, i) },
  logger: { info: () => {}, warn: () => {}, error: () => {}, success: () => {} },
});

const control = (path: string, body?: unknown) =>
  fetch(`${BASE}/_control/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });

beforeAll(async () => {
  const simulatorPath = join(
    import.meta.dir,
    '../../../packages/e2e/simulators/signal-cli/server.ts',
  );
  simulator = Bun.spawn(['bun', simulatorPath], {
    env: {
      ...process.env,
      SIGNAL_RPC_PORT: String(PORT),
      SIGNAL_KNOWN_RECIPIENTS: PETER,
      // The deployed unit's flag. The simulator defaults to signal-cli's real
      // default (`on-start`), where `receive` is refused — see the
      // receive-mode test at the bottom of this file.
      SIGNAL_RECEIVE_MODE: 'manual',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });

  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${BASE}/_control/sent`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw new Error('signal simulator did not start');
});

afterAll(() => simulator?.kill());

beforeEach(async () => {
  await control('reset');
});

describe('signal client against a realistic daemon', () => {
  test('sends and gets a message id back', async () => {
    const result = await notifier.send({ address: PETER, body: 'caddy is down' });
    expect(result.messageId).toMatch(/^\d+$/);

    const sent = (await (await fetch(`${BASE}/_control/sent`)).json()) as {
      sent: { recipient: string; message: string }[];
    };
    expect(sent.sent[0]).toMatchObject({ recipient: PETER, message: 'caddy is down' });
  });

  test('appends the reply instruction when a token is supplied', async () => {
    await notifier.send({ address: PETER, body: 'caddy is down', token: 'K7QM2X' });
    const sent = (await (await fetch(`${BASE}/_control/sent`)).json()) as {
      sent: { message: string }[];
    };
    expect(sent.sent[0].message).toBe('caddy is down\n\nreply K7QM2X');
  });

  // The trap, over real HTTP: the server answers 200 and the send failed.
  test('a rejected recipient throws rather than reporting success', async () => {
    await expect(notifier.send({ address: '+15559998888', body: 'x' })).rejects.toThrow(
      'Unregistered user',
    );
  });

  test('a revoked device link makes sends fail loudly', async () => {
    await control('unlink');
    await expect(notifier.send({ address: PETER, body: 'x' })).rejects.toThrow(
      /not registered|link/i,
    );
    await control('relink');
  });

  // THE THIRD TRAP. signal-cli raises a JSON-RPC error only when NOTHING
  // succeeded, so a per-recipient failure arrives inside a success. A client
  // checking only `error` records an undelivered page as delivered.
  test('a per-recipient failure inside a SUCCESS response still throws', async () => {
    await control('soft-fail', { recipient: PETER });
    await expect(notifier.send({ address: PETER, body: 'x' })).rejects.toThrow(
      'UNREGISTERED_FAILURE',
    );
  });

  test('receive returns replies and drops receipts and typing indicators', async () => {
    await control('inbound', { from: PETER, body: 'K7QM2X' });
    const received = await notifier.receive?.(null);

    expect(received?.messages).toHaveLength(1);
    expect(received?.messages[0]).toMatchObject({ senderAddress: PETER, body: 'K7QM2X' });
  });

  test('an empty queue yields no messages, not an error', async () => {
    const received = await notifier.receive?.(null);
    expect(received?.messages).toEqual([]);
  });

  test('the cursor advances to the newest message id', async () => {
    await control('inbound', { from: PETER, body: 'first' });
    await control('inbound', { from: PETER, body: 'second' });
    const received = await notifier.receive?.(null);

    expect(received?.messages.map((m) => m.body)).toEqual(['first', 'second']);
    expect(received?.cursor).toBe(received?.messages[1].messageId);
  });

  test('the cursor is preserved when nothing arrived', async () => {
    const received = await notifier.receive?.('previous-cursor');
    expect(received?.cursor).toBe('previous-cursor');
  });
});

/**
 * The bug this module shipped with, reproduced against a daemon started the
 * way the module USED to start it.
 *
 * signal-cli's `--receive-mode` defaults to `on-start`, which drains every
 * inbound message into the daemon's own SSE stream and refuses the `receive`
 * JSON-RPC call. Replies arrived, were consumed, and were unreadable — while
 * `send` and every health check kept working, so nothing looked wrong.
 *
 * The client must SURFACE that refusal. Reporting an empty queue instead is
 * what made a broken ack path indistinguishable from a quiet one.
 */
describe('a daemon started with the default receive-mode', () => {
  const DEFAULT_PORT = 18103;
  const defaultModeNotifier = createSignalNotifier({
    rpc: {
      endpoint: `http://127.0.0.1:${DEFAULT_PORT}/api/v1/rpc`,
      account: ACCOUNT,
      transport: (u, i) => fetch(u, i),
    },
    logger: { info: () => {}, warn: () => {}, error: () => {}, success: () => {} },
  });
  let onStart: ReturnType<typeof Bun.spawn>;

  beforeAll(async () => {
    const simulatorPath = join(
      import.meta.dir,
      '../../../packages/e2e/simulators/signal-cli/server.ts',
    );
    // No SIGNAL_RECEIVE_MODE — the simulator takes signal-cli's own default.
    onStart = Bun.spawn(['bun', simulatorPath], {
      env: { ...process.env, SIGNAL_RPC_PORT: String(DEFAULT_PORT) },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    for (let i = 0; i < 100; i++) {
      try {
        await fetch(`http://127.0.0.1:${DEFAULT_PORT}/_control/sent`);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    throw new Error('signal simulator did not start');
  });

  afterAll(() => onStart?.kill());

  test('refuses the read, and the client says so rather than reporting silence', async () => {
    await expect(defaultModeNotifier.receive?.(null)).rejects.toThrow(/already being received/);
  });
});
