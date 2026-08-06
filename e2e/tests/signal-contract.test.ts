/**
 * Contract test: the REAL signal-cli daemon, not our simulator.
 *
 * The simulator is fast and lets the delivery loop be driven deterministically,
 * but it encodes our understanding of signal-cli's JSON-RPC surface. This test
 * re-checks that understanding against the actual binary so the simulator
 * cannot silently drift from it — the pebble pattern, applied to Signal.
 *
 * The account is never linked, and that is enough. signal-cli's HTTP interface
 * is served locally and never touches Signal's network, so every fact celilo's
 * client depends on is verifiable without an account, a phone number, or SGX
 * attestation.
 *
 * The one thing this cannot prove is that a LINKED account delivers a message
 * to a phone. DNS is ours in e2e and even the TLS trust store is a swappable
 * classpath resource, but CDSI/SVR2 use remote attestation whose whole purpose
 * is to make substitution impossible. See design.md D16.
 *
 * Every assertion below corresponds to a mistake that was actually made while
 * writing the client from memory.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

// The `.lab` name, not the container name: e2e containers resolve through
// the internal resolver, not Docker's embedded DNS, so a bare container name
// does not resolve and the wait would simply time out.
const SIGNAL_HOST = 'signal-cli.lab';
const RPC = `http://${SIGNAL_HOST}:8080/api/v1/rpc`;
const BASE = `http://${SIGNAL_HOST}:8080`;

describe('signal-cli JSON-RPC contract', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  /** Issue a JSON-RPC call from inside the network and return parsed JSON. */
  async function rpc(method: string, params: Record<string, unknown> = {}) {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const result = await net.exec(
      'management',
      `curl -s -X POST ${RPC} -H 'Content-Type: application/json' -d '${body}'`,
    );
    return JSON.parse(result.stdout.trim());
  }

  async function status(path: string, extra = ''): Promise<number> {
    const result = await net.exec(
      'management',
      `curl -s -o /dev/null -w '%{http_code}' ${extra} ${BASE}${path}`,
    );
    return Number(result.stdout.trim());
  }

  test('the daemon serves the contract celilo depends on', async () => {
    net = await network().withSignalCli().start();

    progress('waiting for signal-cli to accept connections', 'daemon ready');
    await net.waitFor(
      async () => (await status('/api/v1/check')) === 200,
      120_000,
      'signal-cli up',
    );

    // 1. The health endpoint exists and needs no account.
    expect(await status('/api/v1/check')).toBe(200);

    // 2. Content-Type is enforced. A client sending text/plain gets 415, not a
    //    confusing parse error.
    expect(await status('/api/v1/rpc', "-X POST -H 'Content-Type: text/plain' -d '{}'")).toBe(415);

    // 3. JSON-RPC is served ONLY at /api/v1/rpc.
    expect(await status('/api/v1/nope')).toBe(404);

    // 4. Errors arrive INSIDE an HTTP 200. This is the trap that makes a naive
    //    response.ok check report a rejected send as delivered.
    const unknown = await rpc('bogusMethod');
    expect(unknown.error?.code).toBe(-32601);
    expect(unknown.result).toBeUndefined();

    // 5. `receive` RESOLVES as a method name — -32602 (bad params: no such
    //    account) rather than -32601 (no such method). An earlier draft
    //    concluded from the docs that it was notification-only and rebuilt the
    //    client around SSE, so this is worth pinning.
    //
    //    STATE THE LIMIT, because a previous version of this comment did not
    //    and the overclaim cost a week: -32602 is returned during ACCOUNT
    //    RESOLUTION, before any receive logic runs. It says nothing about
    //    whether a call with a VALID account succeeds. It does not, on a
    //    daemon started the way this container starts it — `daemon --http`
    //    defaults to `--receive-mode=on-start`, which leaves the manager
    //    permanently receiving, so a real `receive` is refused with "Receive
    //    command cannot be used if messages are already being received."
    //    (ManagerImpl.java:1605 → ReceiveCommand.java:125).
    //
    //    Reaching that branch needs a linked account, which needs Signal's real
    //    network — the same limit as delivery, described above. The deployed
    //    module therefore passes `--receive-mode=manual`, and that flag is
    //    pinned by modules/signal/scripts/systemd-unit.test.ts and exercised
    //    against the simulator in simulator.test.ts.
    const receive = await rpc('receive', { account: '+15550000000' });
    expect(receive.error?.code).toBe(-32602);

    // 6. `listAccounts` returns a bare ARRAY, so empty IS the unlinked case —
    //    which is what the health check keys off.
    const accounts = await rpc('listAccounts');
    expect(Array.isArray(accounts.result)).toBe(true);
    expect(accounts.result).toEqual([]);

    // 7. `version` responds without an account.
    const version = await rpc('version');
    expect(typeof version.result?.version).toBe('string');

    // 8. The SSE receive stream exists alongside the method.
    const sse = await net.exec(
      'management',
      `curl -s -o /dev/null -w '%{content_type}' --max-time 3 ${BASE}/api/v1/events || true`,
    );
    expect(sse.stdout).toContain('text/event-stream');

    progress.done('signal-cli contract verified against the real daemon');
  }, 300_000);
});
