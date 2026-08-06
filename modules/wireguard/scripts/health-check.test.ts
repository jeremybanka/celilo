import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { HookLogger } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { wireguardHealthCheck } from './health-check';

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

    const out = await wireguardHealthCheck({ config, logger: silentLogger(), run });
    expect(out.status).toBe('healthy');
  });

  // The check worth having: the tunnel can be perfectly healthy while a converge
  // has removed every rule that made it reach anything.
  test('unhealthy when the rendered ruleset grants the subnet no reach', async () => {
    const { run } = createMockRunner([
      { match: 'wg show wg0', result: { ok: true, stdout: WG_SHOW, stderr: '' } },
      { match: 'iptables-save', result: { ok: false, stdout: '', stderr: '' } },
    ]);

    const out = await wireguardHealthCheck({ config, logger: silentLogger(), run });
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
    });
    expect(statusOf(out, 'peers_configured')).toBe('pass');
  });

  test('short-circuits when the interface is down', async () => {
    const { run } = createMockRunner([
      { match: 'wg show wg0', result: { ok: false, stdout: '', stderr: 'No such device' } },
    ]);

    const out = await wireguardHealthCheck({ config, logger: silentLogger(), run });
    expect(out.status).toBe('unhealthy');
    expect(out.checks).toHaveLength(1);
  });
});
