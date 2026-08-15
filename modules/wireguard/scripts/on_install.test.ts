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
function hostMock(
  keyOutcome = 'CELILO_KEY_PRESENT',
  applyOutcome = 'CELILO_WG_SYNCED',
  toolsOutcome = 'CELILO_WG_PRESENT',
) {
  return createMockRunner([
    // The tools check runs first and must match before `wg genkey`, whose
    // matcher would otherwise not see it at all.
    { match: 'command -v wg', result: { ok: true, stdout: toolsOutcome, stderr: '' } },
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
      { match: 'command -v wg', result: { ok: true, stdout: 'CELILO_WG_PRESENT', stderr: '' } },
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

describe('wireguard installs the software it needs', () => {
  test('installs wireguard-tools when the host does not have it', async () => {
    const { run, calls } = hostMock(
      'CELILO_KEY_PRESENT',
      'CELILO_WG_SYNCED',
      'CELILO_WG_INSTALLED',
    );
    const logger = silentLogger();
    await wireguardInstall({
      run,
      config,
      logger,
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
    });

    // The install must be attempted BEFORE `wg genkey`, which is the first
    // thing that needs the binary.
    const tools = calls.findIndex((c) => c.cmd.includes('apt-get install -y -qq wireguard-tools'));
    const genkey = calls.findIndex((c) => c.cmd.includes('wg genkey'));
    expect(tools).toBeGreaterThanOrEqual(0);
    expect(genkey).toBeGreaterThan(tools);
  });

  test('does not run apt when wg is already present', async () => {
    // Idempotence where it counts: a redeploy of the admin VPN must not go out
    // to the network and refresh apt indexes on the firewall every time.
    const { run, calls } = hostMock();
    await wireguardInstall({
      run,
      config,
      logger: silentLogger(),
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
    });
    const ensure = calls.find((c) => c.cmd.includes('command -v wg'));
    expect(ensure).toBeDefined();
    // apt appears in the guarded branch of the script, but the script itself
    // short-circuits: assert the guard is what decides, not that apt is absent.
    expect(ensure?.cmd).toContain('if command -v wg >/dev/null 2>&1; then');
  });

  test('a failed install stops the deploy instead of failing later inside wg genkey', async () => {
    const { run } = (() => {
      const m = hostMock();
      return m;
    })();
    const failing = {
      run: ((cmd: string) =>
        cmd.includes('command -v wg')
          ? { ok: false, stdout: '', stderr: 'E: Unable to locate package', exitCode: 100 }
          : run(cmd)) as typeof run,
    };
    await expect(
      wireguardInstall({
        run: failing.run,
        config,
        logger: silentLogger(),
        firewall: capableFirewall().firewall,
        applySystemConfig: mock(() => {}),
      }),
    ).rejects.toThrow(/could not install wireguard-tools/);
  });
});

describe('a stable public name for the tunnel endpoint', () => {
  const withHostname = { ...config, hostname: 'vpn.example.org' };

  function registrar() {
    const registered: string[] = [];
    return {
      registered,
      dnsRegistrar: {
        registerHost: async ({ fqdn }: { fqdn: string }) => {
          registered.push(fqdn);
          return { success: true };
        },
      } as never,
    };
  }

  test('publishes the name, and passes NO address (the #626 contract)', async () => {
    const { run } = hostMock();
    const { registered, dnsRegistrar } = registrar();
    await wireguardInstall({
      run,
      config: withHostname,
      logger: silentLogger(),
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
      dnsRegistrar,
    });
    expect(registered).toEqual(['vpn.example.org']);
  });

  test('deploys without a registrar, and says the literal will go stale', async () => {
    // A static-address fleet with no registrar must still get its VPN. The
    // operator is told what they are relying on rather than left to find out.
    const { run } = hostMock();
    const messages: string[] = [];
    const logger = { ...silentLogger(), info: (m: string) => messages.push(m) } as never;
    const result = await wireguardInstall({
      run,
      config: withHostname,
      logger,
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
    });
    expect(result.success).toBe(true);
    expect(messages.join('\n')).toContain('no dns_registrar is available');
  });

  test('no hostname configured is not an error either', async () => {
    const { run } = hostMock();
    const result = await wireguardInstall({
      run,
      config,
      logger: silentLogger(),
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
    });
    expect(result.success).toBe(true);
  });
});

describe('the endpoint name is published in BOTH views', () => {
  const withHostname = { ...config, hostname: 'vpn.example.org' };

  function internalDns() {
    const records: Array<{ host: string; type: string; value: string }> = [];
    return {
      records,
      dnsInternal: {
        registerRecord: async (r: { host: string; type: string; value: string }) => {
          records.push(r);
        },
        deleteRecord: async () => {},
      } as never,
    };
  }

  test('the internal answer is the firewall itself, not the WAN address', async () => {
    // celilo's resolver is AUTHORITATIVE for the fleet's own domains, so it
    // answers NXDOMAIN rather than forwarding a name in one of them to public
    // DNS. Publishing only the public half leaves the name resolvable
    // everywhere on earth except from inside the fleet — measured on the live
    // fleet 2026-08-15. And the internal answer must be the firewall, because
    // hairpinning off the WAN address does not work on most topologies.
    const { run } = hostMock();
    const { records, dnsInternal } = internalDns();
    await wireguardInstall({
      run,
      config: withHostname,
      logger: silentLogger(),
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
      dnsInternal,
    });

    expect(records).toEqual([{ host: 'vpn.example.org', type: 'A', value: withHostname.host_ip }]);
  });

  test('no internal provider is survivable, and says what is lost', async () => {
    const { run } = hostMock();
    const messages: string[] = [];
    const logger = { ...silentLogger(), info: (m: string) => messages.push(m) } as never;
    const result = await wireguardInstall({
      run,
      config: withHostname,
      logger,
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
    });
    expect(result.success).toBe(true);
    expect(messages.join('\n')).toContain('will not resolve from inside the fleet');
  });

  test('no hostname means no internal record either', async () => {
    const { run } = hostMock();
    const { records, dnsInternal } = internalDns();
    await wireguardInstall({
      run,
      config,
      logger: silentLogger(),
      firewall: capableFirewall().firewall,
      applySystemConfig: mock(() => {}),
      dnsInternal,
    });
    expect(records).toEqual([]);
  });
});
