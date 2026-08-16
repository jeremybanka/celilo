import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { HookLogger } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { parseSystemConfigValue, wireguardHealthCheck } from './health-check';

const PEER_A = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';
const PEER_B = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=';

const config: WireguardConfig = {
  host_ip: '192.168.0.254',
  interface: 'wg0',
  listen_port: 51820,
  client_subnet: '10.255.255.0/24',
  peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.2/32' }],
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

const WG_SHOW = `interface: wg0\n  public key: server\n  listening port: 51820\n\npeer: ${PEER_A}\n  allowed ips: 10.255.255.2/32\n`;

function statusOf(out: { checks: Array<{ name: string; status: string }> }, name: string): string {
  return out.checks.find((c) => c.name === name)?.status ?? 'missing';
}

/**
 * The declaration lookup, stubbed.
 *
 * Injected in EVERY test on purpose. The production default shells out to
 * `celilo system config get`, so a test that omits it runs against whatever
 * celilo is installed on the machine running the suite — the operator's real
 * fleet state. Defaulting to the declared subnet keeps the pre-existing tests
 * asserting what they were written to assert.
 */
function declaredSubnet(value: string | null = config.client_subnet ?? null) {
  return () => value;
}

describe('wireguard health_check', () => {
  test('healthy when the interface is up, peers are loaded, and reach is rendered', async () => {
    const { run } = createMockRunner([
      { match: 'wg show wg0', result: { ok: true, stdout: WG_SHOW, stderr: '' } },
      {
        match: 'iptables-save',
        result: {
          ok: true,
          stdout: '-A FORWARD -s 10.255.255.0/24 -d 10.0.10.0/24 -j ACCEPT',
          stderr: '',
        },
      },
    ]);

    const out = await wireguardHealthCheck({
      config,
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(out.status).toBe('healthy');
  });

  // The check worth having: the tunnel can be perfectly healthy while a converge
  // has removed every rule that made it reach anything.
  test('unhealthy when the rendered ruleset grants the subnet no reach', async () => {
    const { run } = createMockRunner([
      { match: 'wg show wg0', result: { ok: true, stdout: WG_SHOW, stderr: '' } },
      { match: 'iptables-save', result: { ok: false, stdout: '', stderr: '' } },
    ]);

    const out = await wireguardHealthCheck({
      config,
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(out.status).toBe('unhealthy');
    expect(statusOf(out, 'interface_up')).toBe('pass');
    expect(statusOf(out, 'zone_reach_granted')).toBe('fail');
    expect(out.checks.find((c) => c.name === 'zone_reach_granted')?.message).toContain('NO reach');
  });

  test('reports a declared peer that is not loaded, by name', async () => {
    const { run } = createMockRunner([
      { match: 'wg show wg0', result: { ok: true, stdout: WG_SHOW, stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: 'ok', stderr: '' } },
    ]);

    const out = await wireguardHealthCheck({
      config: {
        ...config,
        peers: [
          ...(config.peers ?? []),
          { name: 'phone', public_key: PEER_B, allowed_ips: '10.255.255.3/32' },
        ],
      },
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(statusOf(out, 'peers_configured')).toBe('fail');
    expect(out.checks.find((c) => c.name === 'peers_configured')?.message).toContain('phone');
  });

  test('a disabled peer is not expected to be loaded', async () => {
    const { run } = createMockRunner([
      { match: 'wg show wg0', result: { ok: true, stdout: WG_SHOW, stderr: '' } },
      { match: 'iptables-save', result: { ok: true, stdout: 'ok', stderr: '' } },
    ]);

    const out = await wireguardHealthCheck({
      config: {
        ...config,
        peers: [
          ...(config.peers ?? []),
          { name: 'phone', public_key: PEER_B, allowed_ips: '10.255.255.3/32', enabled: false },
        ],
      },
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(statusOf(out, 'peers_configured')).toBe('pass');
  });

  test('short-circuits when the interface is down', async () => {
    const { run } = createMockRunner([
      { match: 'wg show wg0', result: { ok: false, stdout: '', stderr: 'No such device' } },
    ]);

    const out = await wireguardHealthCheck({
      config,
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(out.status).toBe('unhealthy');
    expect(out.checks).toHaveLength(1);
  });
});

/**
 * The declaration is what keeps the tunnel attributable.
 *
 * `wg0` classifies by subnet containment like every other leg, so
 * `network.control-plane-vpn.subnet` is the single thing standing between the
 * admin VPN and an `alien` classification. The other three checks can all pass
 * while it is missing — the interface is up, peers are loaded, reach is
 * rendered — right until something re-baselines the firewall.
 *
 * celilo owns that value now
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md),
 * so what this catches is DIVERGENCE rather than a module forgetting to write:
 * the network changed after wireguard last resolved its config, and the tunnel
 * is serving a range no longer on record.
 */
/**
 * The direction nothing used to watch (celilo#765). The old module carried a
 * hand-added `[Peer]` across every deploy in silence — and this tunnel's clients
 * are a trusted source reaching every managed zone, so that peer was an
 * unaccounted-for route into the control plane that no check ever named.
 */
describe('wireguard health_check — peers celilo does not account for', () => {
  const twoPeersLive = `${WG_SHOW}\npeer: ${PEER_B}\n  allowed ips: 10.255.255.3/32\n`;

  function runner(show: string) {
    return createMockRunner([
      { match: 'wg show wg0', result: { ok: true, stdout: show, stderr: '' } },
      {
        match: 'iptables-save',
        result: { ok: true, stdout: '-A FORWARD -s 10.255.255.0/24 -d x -j ACCEPT', stderr: '' },
      },
    ]);
  }

  test('fails, and names the key, when a peer is loaded that neither source holds', async () => {
    const { run } = runner(twoPeersLive);
    const out = await wireguardHealthCheck({
      // `registered_peers` present — celilo has claimed this tunnel, so a peer
      // it does not account for really is drift rather than un-adopted state.
      config: { ...config, registered_peers: [] },
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(statusOf(out, 'unknown_peers')).toBe('fail');
    expect(out.checks.find((c) => c.name === 'unknown_peers')?.message).toContain(PEER_B);
    expect(out.status).toBe('unhealthy');
  });

  test('a peer in celilo’s own record is accounted for, not drift', async () => {
    const { run } = runner(twoPeersLive);
    const out = await wireguardHealthCheck({
      config: {
        ...config,
        registered_peers: [{ name: 'phone', public_key: PEER_B, allowed_ips: '10.255.255.3/32' }],
      },
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(statusOf(out, 'unknown_peers')).toBe('pass');
    expect(out.status).toBe('healthy');
  });

  // Before adoption celilo holds nothing, so every running peer would read as
  // drift — which would fail the check on exactly the tunnel it is meant to help
  // an operator take over.
  test('an un-adopted tunnel is not drift, and says what to do', async () => {
    const { run } = runner(twoPeersLive);
    const out = await wireguardHealthCheck({
      config: { ...config, peers: undefined, registered_peers: undefined },
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(),
    });
    expect(statusOf(out, 'unknown_peers')).toBe('pass');
    expect(out.checks.find((c) => c.name === 'unknown_peers')?.message).toContain(
      'has not been adopted yet',
    );
  });
});

describe('wireguard health_check — the network declaration', () => {
  function healthyRunner() {
    return createMockRunner([
      { match: 'wg show wg0', result: { ok: true, stdout: WG_SHOW, stderr: '' } },
      {
        match: 'iptables-save',
        result: {
          ok: true,
          stdout: '-A FORWARD -s 10.255.255.0/24 -d 10.0.10.0/24 -j ACCEPT',
          stderr: '',
        },
      },
    ]);
  }

  test('passes when the declared subnet matches what this module serves', async () => {
    const { run } = healthyRunner();
    const out = await wireguardHealthCheck({
      config,
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet('10.255.255.0/24'),
    });
    expect(statusOf(out, 'network_declared')).toBe('pass');
    expect(out.status).toBe('healthy');
  });

  test('FAILS when the declaration is missing, even though everything else is green', async () => {
    // The whole point: (1)-(3) all pass here. Without this check the tunnel
    // reports healthy while being one converge away from being disabled.
    const { run } = healthyRunner();
    const out = await wireguardHealthCheck({
      config,
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(null),
    });
    expect(statusOf(out, 'interface_up')).toBe('pass');
    expect(statusOf(out, 'peers_configured')).toBe('pass');
    expect(statusOf(out, 'zone_reach_granted')).toBe('pass');
    expect(statusOf(out, 'network_declared')).toBe('fail');
    expect(out.status).toBe('unhealthy');
  });

  test('the failure says how to restore it — and points at celilo, not the module', async () => {
    const { run } = healthyRunner();
    const out = await wireguardHealthCheck({
      config,
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet(null),
    });
    const check = out.checks.find((c) => c.name === 'network_declared');
    expect(check?.message).toContain('alien');
    // The module cannot write the network back. Sending the operator to
    // `run-hook wireguard on_install` would be advice that cannot work.
    expect(check?.message).toContain('celilo system config set');
    expect(check?.message).not.toContain('run-hook');
  });

  test('FAILS when the declaration covers a DIFFERENT subnet', async () => {
    // A stale declaration from an earlier client_subnet leaves the current
    // interface uncovered, which is the same hazard wearing a plausible value.
    const { run } = healthyRunner();
    const out = await wireguardHealthCheck({
      config,
      logger: silentLogger(),
      run,
      readSystemConfig: declaredSubnet('10.99.99.0/24'),
    });
    expect(statusOf(out, 'network_declared')).toBe('fail');
    expect(out.checks.find((c) => c.name === 'network_declared')?.message).toContain(
      '10.99.99.0/24',
    );
  });
});

describe('parseSystemConfigValue', () => {
  // The exact shape `celilo system config get` prints, copied from a real run.
  const KEY = 'network.control-plane-vpn.subnet';

  test('takes the value out of the assignment the CLI prints', () => {
    expect(parseSystemConfigValue(KEY, `${KEY} = 10.255.255.0/24\n`)).toBe('10.255.255.0/24');
  });

  test('an unset key reads as null rather than as an empty declaration', () => {
    expect(parseSystemConfigValue(KEY, '')).toBeNull();
    expect(parseSystemConfigValue(KEY, '   \n')).toBeNull();
  });

  test('a bare value still parses, so the shape is not load-bearing', () => {
    expect(parseSystemConfigValue(KEY, '10.255.255.0/24')).toBe('10.255.255.0/24');
  });
});
