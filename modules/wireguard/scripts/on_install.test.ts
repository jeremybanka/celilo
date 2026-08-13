import { describe, expect, mock, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { FirewallCapability, HookLogger } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { wireguardInstall } from './on_install';

const PEER_A = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';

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

/** Mock runner covering every SSH the install issues. */
function hostMock(keyOutcome = 'CELILO_KEY_PRESENT', applyOutcome = 'CELILO_WG_SYNCED') {
  return createMockRunner([
    { match: 'wg genkey', result: { ok: true, stdout: keyOutcome, stderr: '' } },
    { match: 'CELILO_APPLY_OK', result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    { match: 'wg syncconf', result: { ok: true, stdout: applyOutcome, stderr: '' } },
  ]);
}

function capableFirewall() {
  const registered: Array<{ subnet: string; description: string }> = [];
  const exposed: Array<{ internalIp: string; ports: unknown[]; protocol?: string }> = [];
  const firewall = {
    providerModuleId: 'iptables',
    exposeService: async (req: { internalIp: string; ports: unknown[]; protocol?: string }) => {
      exposed.push(req);
      return { externalIp: '203.0.113.5', natIp: '192.168.0.253' };
    },
    unexposeService: async () => {},
    listExposedServices: async () => [],
    registerTrustedSource: async (req: { subnet: string; description: string }) => {
      registered.push(req);
    },
    withdrawTrustedSource: async () => {},
    listTrustedSources: async () => [],
  } as unknown as FirewallCapability;
  return { firewall, registered, exposed };
}

/** A provider that renders no ruleset of its own — greenwave's shape. */
function unsupportingFirewall() {
  return {
    providerModuleId: 'greenwave',
    exposeService: async () => ({ externalIp: '203.0.113.5', natIp: '203.0.113.5' }),
    unexposeService: async () => {},
    listExposedServices: async () => [],
  } as unknown as FirewallCapability;
}

describe('wireguard on_install', () => {
  test('registers the client subnet as a trusted source and exposes the listen port', async () => {
    const { run } = hostMock();
    const { firewall, registered, exposed } = capableFirewall();
    const applySystemConfig = mock(() => {});

    const result = await wireguardInstall({
      config,
      firewall,
      logger: silentLogger(),
      run,
      applySystemConfig,
    });

    expect(result.success).toBe(true);
    expect(registered).toEqual([
      { subnet: '10.255.255.0/24', description: 'WireGuard admin VPN clients (wg0)' },
    ]);
    expect(exposed[0].internalIp).toBe('192.168.0.254');
    expect(exposed[0].ports).toEqual([51820]);
    expect(exposed[0].protocol).toBe('UDP');
  });

  test('records network.control-plane-vpn.subnet so DNS and firewall share ONE declaration', async () => {
    const { run } = hostMock();
    const { firewall } = capableFirewall();
    const applySystemConfig = mock(() => {});

    await wireguardInstall({ config, firewall, logger: silentLogger(), run, applySystemConfig });

    expect(applySystemConfig).toHaveBeenCalledWith([
      'network.control-plane-vpn.subnet=10.255.255.0/24',
    ]);
  });

  test('never sends key material to the host — the rendered body carries none', async () => {
    const { run, calls } = hostMock();
    const { firewall } = capableFirewall();

    await wireguardInstall({
      config,
      firewall,
      logger: silentLogger(),
      run,
      applySystemConfig: () => {},
    });

    for (const call of calls) {
      expect(call.input ?? '').not.toContain('PrivateKey');
    }
  });

  test('FAILS LOUDLY when the provider cannot grant reach — naming provider and subnet', async () => {
    // The failure this contract exists to forbid: a tunnel that deploys
    // "successfully" and can see nothing, with no error at the point of failure.
    const { run } = hostMock();
    const applySystemConfig = mock(() => {});

    await expect(
      wireguardInstall({
        config,
        firewall: unsupportingFirewall(),
        logger: silentLogger(),
        run,
        applySystemConfig,
      }),
    ).rejects.toThrow(/greenwave/);

    // And nothing was half-applied: the check runs before any host work.
    expect(applySystemConfig).not.toHaveBeenCalled();
    expect(run).toBeDefined();
  });

  test('names the subnet that could not be granted reach', async () => {
    const { run } = hostMock();
    await expect(
      wireguardInstall({
        config,
        firewall: unsupportingFirewall(),
        logger: silentLogger(),
        run,
        applySystemConfig: () => {},
      }),
    ).rejects.toThrow(/10\.255\.255\.0\/24/);
  });

  test('fails when there is no firewall at all', async () => {
    const { run } = hostMock();
    await expect(
      wireguardInstall({
        config,
        firewall: undefined,
        logger: silentLogger(),
        run,
        applySystemConfig: () => {},
      }),
    ).rejects.toThrow(/firewall capability not available/);
  });

  test('a failed tunnel apply does not go on to claim reach', async () => {
    const { run } = createMockRunner([
      { match: 'wg genkey', result: { ok: true, stdout: 'CELILO_KEY_PRESENT', stderr: '' } },
      { match: 'CELILO_APPLY_OK', result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
      { match: 'wg syncconf', result: { ok: false, stdout: '', stderr: 'CELILO_WG_INVALID' } },
    ]);
    const { firewall, registered } = capableFirewall();

    await expect(
      wireguardInstall({
        config,
        firewall,
        logger: silentLogger(),
        run,
        applySystemConfig: () => {},
      }),
    ).rejects.toThrow(/could not apply wg0/);
    expect(registered).toEqual([]);
  });
});

/**
 * §9.2 — the ORDER, not merely that both happen.
 *
 * The firewall classifies every interface on its host, and one that no
 * declaration accounts for is ALIEN. On a firewall celilo has already brought
 * to a known-good state an alien interface is DISABLED — DROP rules and link
 * down (design D5/D12). So creating `wg0` before declaring the network it
 * serves opens a window in which the admin VPN is indistinguishable from an
 * intruder's interface, and a converge firing in that window — a timer, the
 * registry-poll CD, any unrelated module deploy — shuts the tunnel down.
 *
 * Asserting that both calls happened would pass with the old, broken ordering.
 * Only the sequence proves the window is closed.
 */
describe('wireguard declares the network BEFORE it creates the interface (§9.2)', () => {
  /** Every side effect in the order it occurred, so sequence is assertable. */
  function recordingDeps() {
    const sequence: string[] = [];
    const applySystemConfig = (pairs: string[]) => {
      sequence.push(`declare:${pairs.join(',')}`);
    };
    const run = ((cmd: string) => {
      if (cmd.includes('wg genkey')) {
        sequence.push('key');
        return { ok: true, stdout: 'CELILO_KEY_PRESENT', stderr: '', exitCode: 0 };
      }
      if (cmd.includes('wg syncconf') || cmd.includes('wg-quick')) {
        sequence.push('activate');
        return { ok: true, stdout: 'CELILO_WG_SYNCED', stderr: '', exitCode: 0 };
      }
      sequence.push('write-body');
      return { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '', exitCode: 0 };
    }) as unknown as Parameters<typeof wireguardInstall>[0]['run'];
    return { sequence, applySystemConfig, run };
  }

  test('the declaration precedes the interface coming up', async () => {
    const { sequence, applySystemConfig, run } = recordingDeps();
    const { firewall } = capableFirewall();

    await wireguardInstall({ config, firewall, logger: silentLogger(), run, applySystemConfig });

    const declaredAt = sequence.findIndex((s) => s.startsWith('declare:'));
    const activatedAt = sequence.indexOf('activate');

    expect(declaredAt).toBeGreaterThanOrEqual(0);
    expect(activatedAt).toBeGreaterThanOrEqual(0);
    // The whole property, in one comparison.
    expect(declaredAt).toBeLessThan(activatedAt);
  });

  test('the declaration is the FIRST side effect, before any host command', async () => {
    // Stronger than "before activation": nothing touches the box until the
    // network is on record, so there is no window at all.
    const { sequence, applySystemConfig, run } = recordingDeps();
    const { firewall } = capableFirewall();

    await wireguardInstall({ config, firewall, logger: silentLogger(), run, applySystemConfig });

    expect(sequence[0]).toBe('declare:network.control-plane-vpn.subnet=10.255.255.0/24');
  });

  test('it declares the NETWORK, never the interface name', async () => {
    // design D3: a module may create an interface, but only the firewall
    // decides what it is for. A module that could name an interface directly
    // could hand celilo an allow-list entry for any interface on the box.
    const { sequence, applySystemConfig, run } = recordingDeps();
    const { firewall } = capableFirewall();

    await wireguardInstall({ config, firewall, logger: silentLogger(), run, applySystemConfig });

    const declarations = sequence.filter((s) => s.startsWith('declare:'));
    expect(declarations).toEqual(['declare:network.control-plane-vpn.subnet=10.255.255.0/24']);
    expect(declarations.join()).not.toContain('wg0');
  });
});
