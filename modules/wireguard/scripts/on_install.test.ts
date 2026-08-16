import { describe, expect, test } from 'bun:test';
import { createMockRunner } from '@celilo/capabilities';
import type { FirewallCapability, HookLogger } from '@celilo/capabilities';
import type { WireguardConfig } from '../celilo/types';
import { wireguardInstall } from './on_install';
import type { WireguardPeer } from './wireguard-config';

const PEER_A = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=';

/**
 * A tunnel celilo ALREADY owns — `registered_peers` present, so the install
 * takes no ownership claim and writes no config.
 *
 * That matters for more than realism. The claim's production path shells out to
 * the real `celilo` binary, which resolves the real DB: a fixture with
 * `registered_peers` absent makes every test that forgets to inject a stub
 * attempt a write against the operator's live fleet state. Tests that exercise
 * the claim inject `persistRegisteredPeers` explicitly.
 */
const config: WireguardConfig = {
  host_ip: '192.168.0.254',
  interface: 'wg0',
  listen_port: 51820,
  client_subnet: '10.255.255.0/24',
  peers: [{ name: 'laptop', public_key: PEER_A, allowed_ips: '10.255.255.2/32' }],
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

/** Mock runner covering every SSH the install issues. */
function hostMock(
  keyOutcome = 'CELILO_KEY_PRESENT',
  applyOutcome = 'CELILO_WG_SYNCED',
  toolsOutcome = 'CELILO_WG_PRESENT',
  /** What the running `wg0.conf` holds. Empty = a box with nothing on it yet. */
  boxConf = '',
) {
  return createMockRunner([
    // The tools check runs first and must match before `wg genkey`, whose
    // matcher would otherwise not see it at all.
    { match: 'command -v wg', result: { ok: true, stdout: toolsOutcome, stderr: '' } },
    { match: 'wg genkey', result: { ok: true, stdout: keyOutcome, stderr: '' } },
    { match: 'cat /etc/wireguard/wg0.conf', result: { ok: true, stdout: boxConf, stderr: '' } },
    { match: 'CELILO_APPLY_OK', result: { ok: true, stdout: 'CELILO_APPLY_OK', stderr: '' } },
    { match: 'wg syncconf', result: { ok: true, stdout: applyOutcome, stderr: '' } },
  ]);
}

/** A running tunnel with one peer on it, as `parsePeerBlocks` will read it. */
const BOX_CONF_WITH_PEER = [
  '[Interface]',
  'PrivateKey = secret',
  'Address = 10.255.255.1/24',
  '',
  '[Peer]',
  '# already-here',
  `PublicKey = ${PEER_A}`,
  'AllowedIPs = 10.255.255.2/32',
].join('\n');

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

    const result = await wireguardInstall({
      config,
      firewall,
      logger: silentLogger(),
      run,
    });

    expect(result.success).toBe(true);
    expect(registered).toEqual([
      { subnet: '10.255.255.0/24', description: 'WireGuard admin VPN clients (wg0)' },
    ]);
    expect(exposed[0].internalIp).toBe('192.168.0.254');
    expect(exposed[0].ports).toEqual([51820]);
    expect(exposed[0].protocol).toBe('UDP');
  });

  /**
   * The module READS the control-plane-vpn network; it has no way to write one.
   * celilo owns the namespace and the deploy will not reach this hook until the
   * network is defined
   * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md),
   * so an unset subnet here means the derivation broke — which is worth saying rather
   * than building a tunnel around `undefined`.
   */
  test('refuses when the control-plane-vpn network did not reach the hook', async () => {
    const { run } = hostMock();
    const { firewall } = capableFirewall();

    await expect(
      wireguardInstall({
        config: { ...config, client_subnet: undefined },
        firewall,
        logger: silentLogger(),
        run,
      }),
    ).rejects.toThrow(/network\.control-plane-vpn\.subnet/);
  });

  test('never sends key material to the host — the rendered body carries none', async () => {
    const { run, calls } = hostMock();
    const { firewall } = capableFirewall();

    await wireguardInstall({
      config,
      firewall,
      logger: silentLogger(),
      run,
    });

    for (const call of calls) {
      expect(call.input ?? '').not.toContain('PrivateKey');
    }
  });

  test('FAILS LOUDLY when the provider cannot grant reach — naming provider and subnet', async () => {
    // The failure this contract exists to forbid: a tunnel that deploys
    // "successfully" and can see nothing, with no error at the point of failure.
    const { run, calls } = hostMock();

    await expect(
      wireguardInstall({
        config,
        firewall: unsupportingFirewall(),
        logger: silentLogger(),
        run,
      }),
    ).rejects.toThrow(/greenwave/);

    // And nothing was half-applied: the check runs before any host work.
    expect(calls).toEqual([]);
  });

  test('names the subnet that could not be granted reach', async () => {
    const { run } = hostMock();
    await expect(
      wireguardInstall({
        config,
        firewall: unsupportingFirewall(),
        logger: silentLogger(),
        run,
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
      }),
    ).rejects.toThrow(/firewall capability not available/);
  });

  test('a failed tunnel apply does not go on to claim reach', async () => {
    const { run } = createMockRunner([
      { match: 'command -v wg', result: { ok: true, stdout: 'CELILO_WG_PRESENT', stderr: '' } },
      { match: 'wg genkey', result: { ok: true, stdout: 'CELILO_KEY_PRESENT', stderr: '' } },
      { match: 'cat /etc/wireguard/wg0.conf', result: { ok: true, stdout: '', stderr: '' } },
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
      }),
    ).rejects.toThrow(/could not apply wg0/);
    expect(registered).toEqual([]);
  });
});

/**
 * celilo#765. The module used to append the running config's `[Peer]` blocks
 * whenever module config declared none, which left the BOX the source of truth
 * forever: the last peer could not be revoked, and a hand-added peer rode along
 * on every deploy unreported. Adoption is a one-time IMPORT now.
 */
describe('wireguard adopts a running tunnel once, then owns it', () => {
  /**
   * A first deploy: nobody has said anything about peers, and celilo holds no
   * record — `registered_peers` ABSENT, which is what marks the tunnel as one
   * celilo has not yet claimed.
   */
  const undeclared: WireguardConfig = {
    ...config,
    peers: undefined,
    registered_peers: undefined,
  };

  function persistSpy() {
    const written: WireguardPeer[][] = [];
    return { written, persistRegisteredPeers: (peers: WireguardPeer[]) => written.push(peers) };
  }

  test('the first deploy imports the running peers into celilo', async () => {
    const { run } = hostMock(
      'CELILO_KEY_ADOPTED',
      'CELILO_WG_SYNCED',
      'CELILO_WG_PRESENT',
      BOX_CONF_WITH_PEER,
    );
    const { firewall } = capableFirewall();
    const spy = persistSpy();

    await wireguardInstall({
      config: undeclared,
      firewall,
      logger: silentLogger(),
      run,
      persistRegisteredPeers: spy.persistRegisteredPeers,
    });

    // Whole peers, not just keys: an import that lost `AllowedIPs` would render
    // the peer back with no route, so the client connects and reaches nothing.
    expect(spy.written).toEqual([
      [{ name: 'already-here', public_key: PEER_A, allowed_ips: '10.255.255.2/32' }],
    ]);
  });

  /**
   * THE INSTALLED-BASE GUARD. The live fleet's wireguard has a stored
   * `peers = []` right now, written by celilo's own variable-default seeding
   * because the previous manifest declared `default: []` — not by the operator.
   * Obeying it would `wg syncconf` the admin tunnel down to zero peers, and that
   * tunnel is the way into the box being deployed to.
   */
  test('refuses an empty list on a tunnel it has never owned, rather than wiping it', async () => {
    const { run } = hostMock(
      'CELILO_KEY_PRESENT',
      'CELILO_WG_SYNCED',
      'CELILO_WG_PRESENT',
      BOX_CONF_WITH_PEER,
    );
    const { firewall, registered } = capableFirewall();
    const spy = persistSpy();

    await expect(
      wireguardInstall({
        config: { ...undeclared, peers: [] },
        firewall,
        logger: silentLogger(),
        run,
        persistRegisteredPeers: spy.persistRegisteredPeers,
      }),
    ).rejects.toThrow(/celilo will not guess which you meant/);

    // Nothing was written and nothing was claimed — the deploy stopped before
    // the render, so the running tunnel is untouched.
    expect(spy.written).toEqual([]);
    expect(registered).toEqual([]);
  });

  test('claims the tunnel even when there is nothing to import', async () => {
    // The key EXISTING is what ends adoption. Without this write, the guard
    // above would fire on every deploy forever instead of exactly once.
    const { run } = hostMock();
    const { firewall } = capableFirewall();
    const spy = persistSpy();

    await wireguardInstall({
      config: { ...config, registered_peers: undefined },
      firewall,
      logger: silentLogger(),
      run,
      persistRegisteredPeers: spy.persistRegisteredPeers,
    });

    expect(spy.written).toEqual([[]]);
  });

  test('the second deploy imports nothing — celilo already holds the record', async () => {
    const { run } = hostMock(
      'CELILO_KEY_PRESENT',
      'CELILO_WG_SYNCED',
      'CELILO_WG_PRESENT',
      BOX_CONF_WITH_PEER,
    );
    const { firewall } = capableFirewall();
    const spy = persistSpy();

    await wireguardInstall({
      config: {
        ...undeclared,
        registered_peers: [
          { name: 'already-here', public_key: PEER_A, allowed_ips: '10.255.255.2/32' },
        ],
      },
      firewall,
      logger: silentLogger(),
      run,
      persistRegisteredPeers: spy.persistRegisteredPeers,
    });

    expect(spy.written).toEqual([]);
  });

  test('on an OWNED tunnel, a declared-empty list revokes and reports the box as drift', async () => {
    const { run } = hostMock(
      'CELILO_KEY_PRESENT',
      'CELILO_WG_SYNCED',
      'CELILO_WG_PRESENT',
      BOX_CONF_WITH_PEER,
    );
    const { firewall } = capableFirewall();
    const spy = persistSpy();
    const warnings: string[] = [];
    const logger = { ...silentLogger(), warn: (m: string) => warnings.push(m) } as HookLogger;

    await wireguardInstall({
      config: { ...config, peers: [] },
      firewall,
      logger,
      run,
      persistRegisteredPeers: spy.persistRegisteredPeers,
    });

    expect(spy.written).toEqual([]);
    expect(warnings.join('\n')).toContain(PEER_A);
    expect(warnings.join('\n')).toContain('does not account for');
  });

  /**
   * D6's shape, applied to the one read that can destroy a tunnel. A missing
   * config already comes back as empty output, so a non-ok result means the host
   * did not answer — and on the adoption deploy, treating that as "no peers"
   * renders an empty peer set over a live tunnel and disconnects every client.
   */
  test('a host that does not answer is not a host with no peers', async () => {
    const { run } = createMockRunner([
      { match: 'command -v wg', result: { ok: true, stdout: 'CELILO_WG_PRESENT', stderr: '' } },
      { match: 'wg genkey', result: { ok: true, stdout: 'CELILO_KEY_PRESENT', stderr: '' } },
      {
        match: 'cat /etc/wireguard/wg0.conf',
        result: { ok: false, stdout: '', stderr: 'Connection timed out' },
      },
    ]);
    const { firewall, registered } = capableFirewall();

    await expect(
      wireguardInstall({
        config: undeclared,
        firewall,
        logger: silentLogger(),
        run,
        persistRegisteredPeers: () => {},
      }),
    ).rejects.toThrow(/could not read the running config/);
    expect(registered).toEqual([]);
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
      dnsInternal,
    });
    expect(records).toEqual([]);
  });
});
