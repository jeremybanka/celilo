import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { HookLogger } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { createControlPlaneVpn } from './control-plane-vpn-functions';
import type { WireguardPeer } from './wireguard-config';

const CLIENT_A = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const CLIENT_B = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';
const SERVER_KEY = 'AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM=';

/** The operator's own peer, in the static half of the subnet. */
const OPERATOR_PEER: WireguardPeer = {
  name: 'operator-laptop',
  public_key: CLIENT_B,
  allowed_ips: '10.255.255.10/32',
};

const config: WireguardConfig = {
  host_ip: '192.168.0.254',
  interface: 'wg0',
  listen_port: 51820,
  client_subnet: '10.255.255.0/24',
  client_pool: '10.255.255.128/25',
  peers: [OPERATOR_PEER],
  registered_peers: [],
  post_up: [],
  post_down: [],
};

function silentLogger(): HookLogger {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
  } as unknown as HookLogger;
}

/** Captures what would be persisted, instead of shelling out to celilo. */
function writeSpy() {
  const written: WireguardPeer[][] = [];
  return {
    written,
    writeRegisteredPeers: (peers: WireguardPeer[]) => written.push(structuredClone(peers)),
    /** The most recently persisted set. */
    last: () => written[written.length - 1] ?? [],
  };
}

/**
 * Registering reaches the BOX now, not just celilo's config (celilo#928), so the
 * runner has to answer the two commands that carries: the body write and the
 * `wg syncconf` that activates it. `failApply` makes the second one fail, which
 * is how the rollback path is exercised.
 */
function vpn(overrides: Partial<WireguardConfig> = {}, opts: { failApply?: boolean } = {}) {
  const spy = writeSpy();
  // ORDER AND SPECIFICITY BOTH MATTER. `buildApplyTunnelCommand` splices the
  // body file into the live config, so its command ALSO contains the body path —
  // a `celilo-body` matcher listed first swallows the activation command and
  // hands it the write's success, which makes `failApply` silently do nothing.
  // Match the activation on `wg syncconf`, which only it carries, and list it
  // first.
  const { run, calls } = createMockRunner([
    { match: 'wg show wg0 public-key', result: { ok: true, stdout: SERVER_KEY, stderr: '' } },
    {
      match: 'wg syncconf',
      result: opts.failApply
        ? { ok: false, stdout: '', stderr: 'wg: Unable to modify interface' }
        : { ok: true, stdout: 'CELILO_WG_SYNCED', stderr: '' },
    },
    { match: 'celilo-body', result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
  ]);
  const cap = createControlPlaneVpn({
    config: { ...config, ...overrides },
    logger: silentLogger(),
    run,
    writeRegisteredPeers: spy.writeRegisteredPeers,
    now: () => new Date('2026-08-16T12:00:00.000Z'),
  });
  /**
   * The tunnel body most recently pushed to the host, as rendered. Identified by
   * carrying stdin — `applyRenderedConfig` streams the content in, and it is the
   * only one of the two commands that does.
   */
  const renderedBody = (): string => {
    const writes = calls.filter((c) => (c.input ?? '').length > 0);
    return writes[writes.length - 1]?.input ?? '';
  };
  /** True once the interface has been told to pick the new config up. */
  const applied = (): boolean => calls.some((c) => c.cmd.includes('wg syncconf'));
  return { cap, spy, calls, renderedBody, applied };
}

describe('registerClient', () => {
  test('records a client and persists it', async () => {
    const { cap, spy } = vpn();
    const result = await cap.registerClient({
      publicKey: CLIENT_A,
      address: '10.255.255.130',
      label: 'peba phone',
    });

    expect(result).toEqual({ created: true });
    expect(spy.last()).toEqual([
      {
        name: 'peba phone',
        public_key: CLIENT_A,
        allowed_ips: '10.255.255.130/32',
        registered_at: '2026-08-16T12:00:00.000Z',
      },
    ]);
  });

  test('is idempotent on the public key — a replayed reconcile is a no-op', async () => {
    const { cap, spy } = vpn();
    await cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'phone' });
    const second = await cap.registerClient({
      publicKey: CLIENT_A,
      address: '10.255.255.130',
      label: 'phone',
    });

    expect(second).toEqual({ created: false });
    expect(spy.last()).toHaveLength(1);
  });

  /**
   * The accumulator, and why it exists. The capability is seeded once from the
   * config the loader passes in; if each call re-read that snapshot, the second
   * registration in a reconcile would overwrite the first and the loss would be
   * silent.
   */
  test('two registrations in one run both survive', async () => {
    const { cap, spy } = vpn();
    await cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'phone' });
    await cap.registerClient({ publicKey: CLIENT_B, address: '10.255.255.131', label: 'laptop' });

    expect(spy.last().map((p) => p.public_key)).toEqual([CLIENT_A, CLIENT_B]);
  });

  test('refuses an address outside the pool, naming both', async () => {
    const { cap } = vpn();
    await expect(
      cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.10', label: 'sneaky' }),
    ).rejects.toThrow(/10\.255\.255\.10 is outside the client pool 10\.255\.255\.128\/25/);
  });

  test('refuses a mask wider than /32 — it would route other clients here', async () => {
    const { cap } = vpn();
    await expect(
      cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.128/25', label: 'greedy' }),
    ).rejects.toThrow(/would route other clients' traffic to this one/);
  });

  test('refuses a duplicate address and leaves the existing registration alone', async () => {
    const { cap, spy } = vpn();
    await cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'first' });
    await expect(
      cap.registerClient({ publicKey: CLIENT_B, address: '10.255.255.130', label: 'second' }),
    ).rejects.toThrow(/already registered to 'first'/);

    expect(spy.last()).toHaveLength(1);
    expect(spy.last()[0].name).toBe('first');
  });

  test('refuses to move a registered key to a different address', async () => {
    const { cap } = vpn();
    await cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'phone' });
    await expect(
      cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.131', label: 'phone' }),
    ).rejects.toThrow(/cannot be moved/);
  });

  /**
   * The one field that must never be persisted. A private key pasted here would
   * land in module config — the single place key material must not reach — so
   * the shape is checked rather than trusted.
   */
  test('refuses anything that is not a WireGuard public key', async () => {
    const { cap } = vpn();
    for (const bad of ['', 'not-a-key', `${CLIENT_A}extra`, CLIENT_A.replace('=', 'x')]) {
      await expect(
        cap.registerClient({ publicKey: bad, address: '10.255.255.130', label: 'x' }),
      ).rejects.toThrow(/not a WireGuard public key/);
    }
  });

  test('refuses when no pool is configured, and says how to set one', async () => {
    const { cap } = vpn({ client_pool: undefined });
    await expect(
      cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'phone' }),
    ).rejects.toThrow(/has no `client_pool`/);
  });
});

describe('revokeClient', () => {
  test('removes a registered client', async () => {
    const { cap, spy } = vpn();
    await cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'phone' });

    expect(await cap.revokeClient({ publicKey: CLIENT_A })).toEqual({ revoked: true });
    expect(spy.last()).toEqual([]);
  });

  test('an unknown key is not an error — a tombstone reconcile replays', async () => {
    const { cap } = vpn();
    expect(await cap.revokeClient({ publicKey: CLIENT_A })).toEqual({ revoked: false });
  });

  /**
   * D2's structural safety, asserted rather than assumed. `revokeClient` can
   * only rewrite `registered_peers`, so an operator's declared peer is not
   * merely protected by care — it is not reachable from here at all. CLIENT_B is
   * the operator's peer in this fixture.
   */
  test('CANNOT remove an operator-declared peer', async () => {
    const { cap, spy } = vpn();
    const result = await cap.revokeClient({ publicKey: OPERATOR_PEER.public_key });

    expect(result).toEqual({ revoked: false });
    // Nothing was persisted at all — the operator's `peers` key is never written.
    expect(spy.written).toEqual([]);
  });

  test('revoking the LAST registered client leaves an empty set, not an absent one', async () => {
    // The empty array must actually be persisted: absent would read as "celilo
    // has never claimed this tunnel" (celilo#765) rather than "no clients".
    const { cap, spy } = vpn();
    await cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'phone' });
    await cap.revokeClient({ publicKey: CLIENT_A });

    expect(spy.last()).toEqual([]);
    expect(spy.written).toHaveLength(2);
  });
});

describe('listClients', () => {
  test('reports what is registered, and never a private key', async () => {
    const { cap } = vpn({
      registered_peers: [
        {
          name: 'phone',
          public_key: CLIENT_A,
          allowed_ips: '10.255.255.130/32',
          registered_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    expect(await cap.listClients()).toEqual([
      {
        publicKey: CLIENT_A,
        address: '10.255.255.130/32',
        label: 'phone',
        registeredAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
  });

  test('does not report operator-declared peers as registered clients', async () => {
    // They are real peers on the tunnel, but they did not come through this
    // capability and a consumer must not think it can revoke them.
    const { cap } = vpn();
    expect(await cap.listClients()).toEqual([]);
  });
});

describe('getEndpoint', () => {
  test('reads the server key LIVE and prefers the published name', async () => {
    const { cap } = vpn({ hostname: 'vpn.example.org' });
    expect(await cap.getEndpoint()).toEqual({
      endpoint: 'vpn.example.org:51820',
      serverPublicKey: SERVER_KEY,
      clientPool: '10.255.255.128/25',
    });
  });

  test('falls back to the literal address when no name is published', async () => {
    const { cap } = vpn();
    expect((await cap.getEndpoint()).endpoint).toBe('192.168.0.254:51820');
  });

  test('a host that will not answer is an error, not an empty key', async () => {
    const { run } = createMockRunner([
      { match: 'wg show', result: { ok: false, stdout: '', stderr: 'no such device' } },
    ]);
    const cap = createControlPlaneVpn({
      config,
      logger: silentLogger(),
      run,
      writeRegisteredPeers: () => {},
    });
    await expect(cap.getEndpoint()).rejects.toThrow(/could not read wg0's public key/);
  });
});

/**
 * celilo#928. Registration used to write celilo's config and stop there, on the
 * reasoning that the next deploy would render it out — and nothing runs that
 * deploy. A device enrolled through the self-service UI showed as `active` while
 * the interface had never heard of its key; revocation was worse, leaving access
 * in place indefinitely against a design promising a one-minute window.
 *
 * These assert on what reached the HOST, not on what was persisted, because the
 * whole defect was the gap between those two.
 */
describe('a registration reaches the tunnel, not just celilo config', () => {
  test('the new peer is rendered onto the interface and activated', async () => {
    const { cap, renderedBody, applied } = vpn();
    await cap.registerClient({
      publicKey: CLIENT_A,
      address: '10.255.255.130',
      label: 'peba phone',
    });

    expect(renderedBody()).toContain(CLIENT_A);
    expect(renderedBody()).toContain('10.255.255.130/32');
    expect(applied()).toBe(true);
  });

  /**
   * The catastrophic case. Rendering only `registered_peers` would strip the
   * operator's own peers off the interface — and on THIS module that is the
   * reach used to repair the box, so it takes away the means of recovery.
   */
  test("the operator's own peers survive an enrolment", async () => {
    const { cap, renderedBody } = vpn();
    await cap.registerClient({
      publicKey: CLIENT_A,
      address: '10.255.255.130',
      label: 'peba phone',
    });

    expect(renderedBody()).toContain(OPERATOR_PEER.public_key);
    expect(renderedBody()).toContain(OPERATOR_PEER.allowed_ips);
  });

  test('a revocation removes the peer from the interface', async () => {
    const { cap, renderedBody } = vpn({
      registered_peers: [
        { name: 'old phone', public_key: CLIENT_A, allowed_ips: '10.255.255.130/32' },
      ],
    });
    await cap.revokeClient({ publicKey: CLIENT_A });

    expect(renderedBody()).not.toContain(CLIENT_A);
    expect(renderedBody()).toContain(OPERATOR_PEER.public_key);
  });

  /**
   * Ordering, and why it is not stylistic. `planReconcile` sends only what is
   * missing, so a peer persisted before a failed apply is never retried — the
   * next tick reads it as done and the drift is permanent. Persisting only what
   * reached the interface keeps the failure retryable.
   */
  test('an apply that fails persists nothing, so the next tick retries', async () => {
    const { cap, spy } = vpn({}, { failApply: true });

    await expect(
      cap.registerClient({ publicKey: CLIENT_A, address: '10.255.255.130', label: 'peba phone' }),
    ).rejects.toThrow(/could not apply wg0/);

    expect(spy.written).toHaveLength(0);
  });

  test('a revocation whose apply fails keeps the client, rather than losing it', async () => {
    const { cap, spy } = vpn(
      {
        registered_peers: [
          { name: 'old phone', public_key: CLIENT_A, allowed_ips: '10.255.255.130/32' },
        ],
      },
      { failApply: true },
    );

    await expect(cap.revokeClient({ publicKey: CLIENT_A })).rejects.toThrow(/could not apply wg0/);

    expect(spy.written).toHaveLength(0);
    // Still in the in-memory set, so the next tick re-attempts the revocation
    // rather than reporting a device removed that still has access.
    expect(await cap.listClients()).toHaveLength(1);
  });
});
