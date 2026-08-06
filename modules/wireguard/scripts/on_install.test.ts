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
