/**
 * Tests for the forgejo on_install hook. Covers Phase 1.2 (public_web)
 * and Phase 1.4 (Authentik OIDC) of openspec/specs/forgejo-runner/spec.md.
 *
 * The OIDC tests stub the run() function to intercept SSH commands
 * targeting the LXC. No live container is needed; we assert on the
 * exact `forgejo admin auth ...` invocations the hook would issue.
 */

import { describe, expect, test } from 'bun:test';
import { MissingProviderInputError, createSilentLogger } from '@celilo/capabilities';
import type {
  CreateOidcClientRequest,
  CreateOidcClientResult,
  DeployedSystem,
  DnsInternalCapability,
  DnsRecordRequest,
  DnsRegistrarCapability,
  ExposeServiceRequest,
  FirewallCapability,
  IdpCapability,
  PublicWebCapability,
  RegisterHostRequest,
  RegisterReverseProxyRequest,
  Runner,
  UnexposeServiceRequest,
} from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';
import { CURRENT_TOKEN_GRANT, forgejoSetup } from './setup';

const baseConfig: ForgejoConfig = {
  hostname: 'forgejo',
  forgejo_version: '9.0.0',
  forgejo_fqdn: 'forgejo.lab.example.com',
  admin_email: 'admin@example.com',
  admin_username: 'forgejo-admin',
  ssh_external_port: 2222,
  idp_auth_url: 'https://auth.lab.example.com',
};

// The container forgejo deployed onto. The framework injects this as
// ctx.systems; addresses are already CIDR-stripped (the module no longer
// strips). openspec/specs/module-systems-addressing/spec.md.
const baseSystems: DeployedSystem[] = [
  {
    name: 'main',
    hostname: 'forgejo',
    ipv4_address: '10.0.20.42',
    zone: 'app',
    infrastructure: { type: 'container_service' },
  },
];

function makePublicWeb(): PublicWebCapability & {
  reverseProxyCalls: RegisterReverseProxyRequest[];
} {
  const reverseProxyCalls: RegisterReverseProxyRequest[] = [];
  return {
    reverseProxyCalls,
    defaultHostname: 'lab.example.com',
    async registerReverseProxy(req: RegisterReverseProxyRequest) {
      reverseProxyCalls.push(req);
      return { success: true, path: req.path };
    },
    async register_route() {
      return { success: true };
    },
    async publishStaticSite() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async upload_static_assets() {
      return { success: true, filesUploaded: 0, contentHash: '' };
    },
    async unregister_routes() {},
    async getServerIp() {
      return '10.0.0.1';
    },
  } as unknown as PublicWebCapability & {
    reverseProxyCalls: RegisterReverseProxyRequest[];
  };
}

function makeFirewall(
  result: { externalIp: string; natIp: string } = {
    externalIp: '203.0.113.42',
    natIp: '10.0.0.1',
  },
): FirewallCapability & {
  exposeCalls: ExposeServiceRequest[];
  unexposeCalls: UnexposeServiceRequest[];
} {
  const exposeCalls: ExposeServiceRequest[] = [];
  const unexposeCalls: UnexposeServiceRequest[] = [];
  return {
    exposeCalls,
    unexposeCalls,
    async exposeService(req: ExposeServiceRequest) {
      exposeCalls.push(req);
      return result;
    },
    async unexposeService(req: UnexposeServiceRequest) {
      unexposeCalls.push(req);
    },
    async listExposedServices() {
      return [];
    },
  } as unknown as FirewallCapability & {
    exposeCalls: ExposeServiceRequest[];
    unexposeCalls: UnexposeServiceRequest[];
  };
}

function makeDnsRegistrar(
  success = true,
): DnsRegistrarCapability & { calls: RegisterHostRequest[] } {
  const calls: RegisterHostRequest[] = [];
  return {
    calls,
    async registerHost(req: RegisterHostRequest) {
      calls.push(req);
      return success
        ? // The registrar reports the address it DETECTED; a caller cannot
          // supply one (celilo#626), so the fake echoes a fixed value.
          { success: true, outputs: { registered_ip: '203.0.113.10' }, duration: 0 }
        : { success: false, error: 'dns registrar failed', outputs: {}, duration: 0 };
    },
  } as unknown as DnsRegistrarCapability & { calls: RegisterHostRequest[] };
}

function makeIdp(
  result: CreateOidcClientResult = {
    client_id: 'forgejo-client-id',
    client_secret: 'forgejo-client-secret',
    provider_id: 42,
    application_slug: 'forgejo',
  },
): IdpCapability & { calls: CreateOidcClientRequest[] } {
  const calls: CreateOidcClientRequest[] = [];
  return {
    calls,
    async create_oidc_client(req: CreateOidcClientRequest) {
      calls.push(req);
      return result;
    },
    async revoke_oidc_client() {},
    async create_user() {
      return { user_id: 0, created: true };
    },
    async create_token() {
      return { token: '', created: true };
    },
  } as unknown as IdpCapability & { calls: CreateOidcClientRequest[] };
}

/**
 * Returns a run stub and an inspectable list of commands it received.
 * Default stdout shape mimics the responses Forgejo's CLI produces for
 * the unhappy-path tests; individual tests override for happy paths.
 */
function makeRun(handler?: (cmd: string) => { stdout: string; stderr: string }) {
  const commands: string[] = [];
  const inputs: (string | undefined)[] = [];
  const run: Runner = (cmd, opts) => {
    commands.push(cmd);
    inputs.push(opts?.input);
    const r = handler ? handler(cmd) : { stdout: '', stderr: '' };
    return { ok: true, ...r };
  };
  return { run, commands, inputs };
}

/**
 * Build the full capabilities object the setup hook expects today.
 * Tests that focus on a specific phase override individual caps;
 * everything else gets a sensible default so the hook can reach
 * the phase under test without short-circuiting.
 */
function makeDnsInternal(): DnsInternalCapability & {
  registerCalls: DnsRecordRequest[];
  deleteCalls: DnsRecordRequest[];
} {
  const registerCalls: DnsRecordRequest[] = [];
  const deleteCalls: DnsRecordRequest[] = [];
  return {
    registerCalls,
    deleteCalls,
    async registerRecord(req: DnsRecordRequest) {
      registerCalls.push(req);
    },
    async deleteRecord(req: DnsRecordRequest) {
      deleteCalls.push(req);
    },
  } as unknown as DnsInternalCapability & {
    registerCalls: DnsRecordRequest[];
    deleteCalls: DnsRecordRequest[];
  };
}

function makeAllCaps() {
  return {
    public_web: makePublicWeb(),
    idp: makeIdp(),
    firewall: makeFirewall(),
    dns_registrar: makeDnsRegistrar(),
    dns_internal: makeDnsInternal(),
  };
}

describe('forgejo setup hook (Phase 1.2 — public_web wiring)', () => {
  test('registers a reverse-proxy route under the forgejo FQDN', async () => {
    const caps = makeAllCaps();
    const { run } = makeRun();
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: caps,
      run,
    });
    const publicWeb = caps.public_web;

    expect(publicWeb.reverseProxyCalls).toHaveLength(1);
    const call = publicWeb.reverseProxyCalls[0];
    expect(call.path).toBe('/');
    expect(call.targetHost).toBe('10.0.20.42');
    expect(call.targetPort).toBe(3000);
    expect(call.hostname).toBe('forgejo.lab.example.com');
    expect(call.websocket).toBe(true);
  });

  test('uses the deployed system ipv4_address as the reverse-proxy targetHost', async () => {
    const caps = makeAllCaps();
    const { run } = makeRun();
    await forgejoSetup({
      config: baseConfig,
      systems: [{ ...baseSystems[0], ipv4_address: '10.0.20.99' }],
      logger: createSilentLogger(),
      capabilities: caps,
      run,
    });

    expect(caps.public_web.reverseProxyCalls[0].targetHost).toBe('10.0.20.99');
  });

  test('throws when no system was deployed', async () => {
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: [],
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb(), idp: makeIdp() },
      }),
    ).rejects.toThrow('No deployed system found for forgejo');
  });

  test('throws when public_web capability is not available', async () => {
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { idp: makeIdp() },
      }),
    ).rejects.toThrow('public_web capability not available');
  });

  test('lets MissingProviderInputError propagate (framework needs it for ensure interview)', async () => {
    const failingPublicWeb = makePublicWeb();
    failingPublicWeb.registerReverseProxy = async () => {
      throw new MissingProviderInputError({
        providerModuleId: 'caddy',
        ensureId: 'managed_hostname',
        value: 'forgejo_fqdn',
      });
    };
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: failingPublicWeb, idp: makeIdp() },
      }),
    ).rejects.toThrow(MissingProviderInputError);
  });

  test('wraps other registerReverseProxy errors with module context', async () => {
    const failingPublicWeb = makePublicWeb();
    failingPublicWeb.registerReverseProxy = async () => {
      throw new Error('caddy unreachable');
    };
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: failingPublicWeb, idp: makeIdp() },
      }),
    ).rejects.toThrow('Forgejo public_web registration failed: caddy unreachable');
  });
});

describe('forgejo setup hook (Phase 1.4 — Authentik OIDC wiring)', () => {
  test('calls idp.create_oidc_client with the right request shape', async () => {
    const caps = makeAllCaps();
    const { run } = makeRun();
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: caps,
      run,
    });
    const idp = caps.idp;

    expect(idp.calls).toHaveLength(1);
    const req = idp.calls[0];
    expect(req.client_name).toBe('forgejo');
    expect(req.client_type).toBe('confidential');
    expect(req.redirect_uris).toEqual([
      'https://forgejo.lab.example.com/user/oauth2/authentik/callback',
    ]);
    expect(req.groups).toEqual(['forgejo-admins', 'forgejo-users']);
    expect(req.scopes).toEqual(['openid', 'email', 'profile', 'groups']);
  });

  test('SSHes "forgejo admin auth list" first to decide add vs update', async () => {
    const { run, commands } = makeRun();
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
    });

    // First command after the create_oidc_client call should be the
    // SSH+admin-auth-list, second should be the SSH+admin-auth-add.
    expect(commands[0]).toContain('admin auth list');
    expect(commands[0]).toContain('ssh -o StrictHostKeyChecking=no');
    expect(commands[0]).toContain('root@10.0.20.42');
  });

  test('runs add-oauth (not update-oauth) when no source exists', async () => {
    const { run, commands, inputs } = makeRun((cmd) => {
      if (cmd.includes('admin auth list')) {
        // List shows no rows — fresh install.
        return { stdout: 'ID  Name  Type  Enabled\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    });
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
    });

    const cliIdx = commands.findIndex((c) => c.includes('admin auth add-oauth'));
    const cliCmd = commands[cliIdx];
    expect(cliCmd).toBeDefined();
    expect(cliCmd).toContain('--name authentik');
    expect(cliCmd).toContain('--provider openidConnect');
    expect(cliCmd).toContain('forgejo-client-id'); // --key value (shell-escaped)
    expect(cliCmd).toContain(
      'https://auth.lab.example.com/application/o/forgejo/.well-known/openid-configuration',
    );
    expect(cliCmd).toContain('--admin-group forgejo-admins');
    expect(cliCmd).toContain('--skip-local-2fa');
    // The client secret is NOT on the command line — it rides stdin as $SECRET.
    expect(cliCmd).toContain('--secret "$SECRET"');
    expect(cliCmd).not.toContain('forgejo-client-secret');
    expect(inputs[cliIdx]).toBe('forgejo-client-secret\n');
    expect(commands.some((c) => c.includes('admin auth update-oauth'))).toBe(false);
  });

  test('runs update-oauth with the parsed id when source exists', async () => {
    const { run, commands } = makeRun((cmd) => {
      if (cmd.includes('admin auth list')) {
        return {
          stdout: 'ID  Name        Type    Enabled\n 7  authentik   OAuth2  true\n',
          stderr: '',
        };
      }
      return { stdout: '', stderr: '' };
    });
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
    });

    const cliCmd = commands.find((c) => c.includes('admin auth update-oauth'));
    expect(cliCmd).toBeDefined();
    expect(cliCmd).toContain('--id 7');
    expect(commands.some((c) => c.includes('admin auth add-oauth'))).toBe(false);
  });

  test('throws when idp_auth_url is missing (manifest derive_from failed)', async () => {
    await expect(
      forgejoSetup({
        config: { ...baseConfig, idp_auth_url: undefined },
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb(), idp: makeIdp() },
        run: makeRun().run,
      }),
    ).rejects.toThrow('idp_auth_url');
  });

  test('throws when idp capability is not available', async () => {
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb() },
      }),
    ).rejects.toThrow('idp capability not available');
  });

  test('OIDC client secret rides stdin verbatim — no shell-escaping even with quotes', async () => {
    const idp = makeIdp({
      client_id: "id-with-'-quote",
      client_secret: "secret-with-'-quote",
      provider_id: 42,
      application_slug: 'forgejo',
    });
    const { run, commands, inputs } = makeRun((cmd) => {
      if (cmd.includes('admin auth list')) return { stdout: '', stderr: '' };
      return { stdout: '', stderr: '' };
    });
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: { ...makeAllCaps(), idp },
      run,
    });

    const cliIdx = commands.findIndex((c) => c.includes('admin auth add-oauth'));
    // The secret with a single quote NEVER touches the command line (stdin is
    // binary-safe, so no escaping is needed) — it arrives on stdin verbatim.
    expect(commands[cliIdx]).not.toContain("secret-with-'-quote");
    expect(inputs[cliIdx]).toBe("secret-with-'-quote\n");
    // The non-secret --key value is still passed (shell-escaped) on the command.
    expect(commands[cliIdx]).toContain('id-with-');
  });

  test('forgejo CLI stderr (other than Warnings) is surfaced as an error', async () => {
    const { run } = makeRun((cmd) => {
      if (cmd.includes('admin auth list')) return { stdout: '', stderr: '' };
      if (cmd.includes('admin auth add-oauth'))
        return { stdout: '', stderr: 'Error: invalid issuer URL' };
      return { stdout: '', stderr: '' };
    });
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { public_web: makePublicWeb(), idp: makeIdp() },
        run,
      }),
    ).rejects.toThrow('forgejo admin auth add-oauth failed: Error: invalid issuer URL');
  });

  test('forgejo CLI stderr starting with Warning: is tolerated', async () => {
    const { run } = makeRun((cmd) => {
      if (cmd.includes('admin auth list')) return { stdout: '', stderr: '' };
      if (cmd.includes('admin auth add-oauth'))
        return { stdout: '', stderr: 'Warning: deprecated flag' };
      return { stdout: '', stderr: '' };
    });
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: makeAllCaps(),
        run,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('forgejo setup hook (Phase 1.5 — SSH + DNS wiring)', () => {
  test('exposes SSH on ssh_external_port via firewall.exposeService', async () => {
    const caps = makeAllCaps();
    const { run } = makeRun();
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: caps,
      run,
    });
    expect(caps.firewall.exposeCalls).toHaveLength(1);
    const req = caps.firewall.exposeCalls[0];
    expect(req.internalIp).toBe('10.0.20.42');
    expect(req.ports).toEqual([2222]);
    expect(req.protocol).toBe('TCP');
    expect(req.description).toContain('Forgejo');
    expect(req.description).toContain('forgejo.lab.example.com');
  });

  test('honors a non-default ssh_external_port', async () => {
    const caps = makeAllCaps();
    const { run } = makeRun();
    await forgejoSetup({
      config: { ...baseConfig, ssh_external_port: 22022 },
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: caps,
      run,
    });
    expect(caps.firewall.exposeCalls[0].ports).toEqual([22022]);
  });

  test('registers public DNS without an IP, so no internal address can leak', async () => {
    const caps = makeAllCaps();
    const { run } = makeRun();
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: caps,
      run,
    });
    // Two public DNS A records: the HTTPS hostname (forgejo.<fqdn>)
    // and the SSH hostname (git-ssh.forgejo.<fqdn>) — both point at
    // the firewall's public IP. The SSH hostname exists so internal
    // and external clients use the same URL; see setup.ts
    // `gitSshHostname` comment.
    expect(caps.dns_registrar.calls).toHaveLength(2);
    const fqdns = caps.dns_registrar.calls.map((c) => c.fqdn).sort();
    expect(fqdns).toEqual(['forgejo.lab.example.com', 'git-ssh.forgejo.lab.example.com']);
    // CRITICAL: no IP is sent at all, so the registrar publishes the source
    // address of the update — which is by construction the firewall's external
    // address. This satisfies "no RFC 1918 leaks past the public boundary"
    // (CLAUDE.md e2e Inviolable Rules) more strongly than the old assertion:
    // an internal address cannot leak through a field we never populate.
    //
    // Passing a captured externalIp is what stranded git-ssh.git.celilo.computer
    // on a dead address for 33 days after the WAN address moved — the 15-minute
    // refresh re-asserted the STORED value every tick (#464/#466), and five more
    // names for nine days in celilo#626. The request now carries a NAME and
    // nothing else, so the old `expect(req.ip).toBeUndefined()` is no longer
    // expressible — this asserts the shape that replaced it.
    for (const req of caps.dns_registrar.calls) {
      expect(Object.keys(req)).toEqual(['fqdn']);
    }
  });

  test('throws when firewall capability is not available', async () => {
    const caps = makeAllCaps();
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { ...caps, firewall: undefined },
        run: makeRun().run,
      }),
    ).rejects.toThrow('firewall capability not available');
  });

  test('registers internal DNS for git-ssh.<fqdn> pointing at the firewall NAT IP', async () => {
    // Internal DNS is the LAN-side half of split-horizon for the SSH hostname.
    // It must point at the firewall NAT IP — the LAN-reachable ingress, same as
    // caddy-fronted hostnames (ISS-0094) — NOT forgejo's container IP, which LAN
    // devices can't route into the service zone to reach (ISS-0111). The firewall
    // DNATs natIp:<ssh_port> → forgejo, so SSH still bypasses caddy.
    const caps = makeAllCaps();
    const { run } = makeRun();
    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: caps,
      run,
    });
    expect(caps.dns_internal.registerCalls).toHaveLength(1);
    const req = caps.dns_internal.registerCalls[0];
    expect(req.host).toBe('git-ssh.forgejo.lab.example.com');
    expect(req.type).toBe('A');
    // The NAT IP returned by firewall.exposeService (10.0.0.1 in this mock),
    // NOT the container IP (10.0.20.42) that LAN devices can't reach.
    expect(req.value).toBe('10.0.0.1');
  });

  test('still succeeds when dns_internal capability is missing (best-effort)', async () => {
    // If knot-unbound-internal isn't deployed, external SSH still
    // works via firewall DNAT. Internal-LAN clients lose the
    // hostname-based path but can fall back to ~/.ssh/config
    // overrides. Setup logs a warning but doesn't throw.
    const caps = makeAllCaps();
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { ...caps, dns_internal: undefined },
        run: makeRun().run,
      }),
    ).resolves.toBeUndefined();
  });

  test('throws when dns_registrar capability is not available', async () => {
    const caps = makeAllCaps();
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: { ...caps, dns_registrar: undefined },
        run: makeRun().run,
      }),
    ).rejects.toThrow('dns_registrar capability not available');
  });

  test('surfaces DNS registration failure as an error', async () => {
    const caps = makeAllCaps();
    caps.dns_registrar = makeDnsRegistrar(false); // simulated failure
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: caps,
        run: makeRun().run,
      }),
    ).rejects.toThrow('Forgejo DNS registration failed');
  });

  test('lets MissingProviderInputError from dns_registrar propagate (for ensure interview)', async () => {
    const caps = makeAllCaps();
    caps.dns_registrar = {
      async registerHost() {
        throw new MissingProviderInputError({
          providerModuleId: 'namecheap',
          ensureId: 'managed_domain',
          value: 'forgejo_fqdn',
        });
      },
    } as unknown as typeof caps.dns_registrar;
    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: caps,
        run: makeRun().run,
      }),
    ).rejects.toThrow(MissingProviderInputError);
  });
});

describe('forgejo setup hook — celilo-bot bootstrap (ISS-0123)', () => {
  function makeBootstrapRun(
    options: {
      botExists?: boolean;
      tokenOutput?: string;
      createFails?: string;
    } = {},
  ) {
    const commands: string[] = [];
    const run: Runner = (cmd) => {
      commands.push(cmd);
      if (cmd.includes('admin user list')) {
        return {
          ok: true,
          stdout: options.botExists
            ? 'ID  Username     Email\n1  celilo-bot  celilo-bot@forgejo.lab.example.com\n'
            : '',
          stderr: '',
        };
      }
      if (cmd.includes('admin user create')) {
        return {
          ok: true,
          stdout: '',
          stderr: options.createFails ?? '',
        };
      }
      if (cmd.includes('generate-access-token')) {
        return {
          ok: true,
          stdout: options.tokenOutput ?? 'glpat-fresh-bot-token\n',
          stderr: '',
        };
      }
      // Pass all other commands (auth list, add-oauth, etc.) silently.
      return { ok: true, stdout: '', stderr: '' };
    };
    return { run, commands };
  }

  test('creates celilo-bot on first deploy (user not in list)', async () => {
    const stored: Record<string, string> = {};
    const setSecret = async (name: string, value: string) => {
      stored[name] = value;
    };
    const { run, commands } = makeBootstrapRun({ botExists: false, tokenOutput: 'glpat-tok\n' });

    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
      secrets: {},
      setSecret,
    });

    expect(commands.some((c) => c.includes('admin user create') && c.includes('celilo-bot'))).toBe(
      true,
    );
    expect(stored.forge_api_token).toBe('glpat-tok');
  });

  test('skips user creation when celilo-bot already exists', async () => {
    const stored: Record<string, string> = {};
    const setSecret = async (name: string, value: string) => {
      stored[name] = value;
    };
    const { run, commands } = makeBootstrapRun({ botExists: true, tokenOutput: 'glpat-tok2\n' });

    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
      secrets: {},
      setSecret,
    });

    expect(commands.some((c) => c.includes('admin user create'))).toBe(false);
    expect(stored.forge_api_token).toBe('glpat-tok2');
  });

  test('skips token mint when forge_api_token is set AND its recorded grant is current', async () => {
    const stored: Record<string, string> = {};
    const setSecret = async (name: string, value: string) => {
      stored[name] = value;
    };
    const { run, commands } = makeBootstrapRun({ botExists: true });

    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
      secrets: {
        forge_api_token: 'existing-token',
        forge_api_token_grant: CURRENT_TOKEN_GRANT,
      },
      setSecret,
    });

    expect(commands.some((c) => c.includes('generate-access-token'))).toBe(false);
    expect(stored.forge_api_token).toBeUndefined();
  });

  // The token's PRESENCE is not sufficient — its granted scopes have to match
  // what the code now needs. Widening TOKEN_SCOPES in source is otherwise a
  // no-op on every already-deployed forge: on_install short-circuits on "token
  // already set", the old narrow token survives, and the failure surfaces much
  // later as a 403 from whatever needed the new scope.
  test('re-mints when the token predates the current scope grant', async () => {
    const stored: Record<string, string> = {};
    const setSecret = async (name: string, value: string) => {
      stored[name] = value;
    };
    const { run, commands } = makeBootstrapRun({ botExists: true });

    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
      // A token minted before forge_api_token_grant existed at all — the state
      // every currently-deployed forge is in.
      secrets: { forge_api_token: 'existing-token' },
      setSecret,
    });

    const mint = commands.find((c) => c.includes('generate-access-token'));
    expect(mint).toBeDefined();
    expect(mint).toContain('write:admin');
    expect(mint).toContain('write:user');
    expect(stored.forge_api_token).toBe('glpat-fresh-bot-token');
    expect(stored.forge_api_token_grant).toBe(CURRENT_TOKEN_GRANT);
  });

  test('records the grant alongside a freshly minted token', async () => {
    const stored: Record<string, string> = {};
    const setSecret = async (name: string, value: string) => {
      stored[name] = value;
    };
    const { run } = makeBootstrapRun({ botExists: true });

    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
      secrets: {},
      setSecret,
    });

    expect(stored.forge_api_token_grant).toBe(CURRENT_TOKEN_GRANT);
  });

  test('throws when user creation returns a non-Warning stderr', async () => {
    const { run } = makeBootstrapRun({ botExists: false, createFails: 'Error: duplicate user' });

    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: makeAllCaps(),
        run,
        secrets: {},
        setSecret: async () => {},
      }),
    ).rejects.toThrow('Failed to create celilo-bot: Error: duplicate user');
  });

  test('throws when generate-access-token returns empty output', async () => {
    const { run } = makeBootstrapRun({ botExists: true, tokenOutput: '' });

    await expect(
      forgejoSetup({
        config: baseConfig,
        systems: baseSystems,
        logger: createSilentLogger(),
        capabilities: makeAllCaps(),
        run,
        secrets: {},
        setSecret: async () => {},
      }),
    ).rejects.toThrow('Token mint failed');
  });

  test('skips bootstrap entirely when setSecret is not provided (existing tests unaffected)', async () => {
    const { run, commands } = makeBootstrapRun({ botExists: false });

    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
    });

    // No bootstrap commands should appear.
    expect(commands.some((c) => c.includes('admin user list'))).toBe(false);
    expect(commands.some((c) => c.includes('admin user create'))).toBe(false);
    expect(commands.some((c) => c.includes('generate-access-token'))).toBe(false);
  });

  test('token stored uses the trimmed output (no trailing newline)', async () => {
    const stored: Record<string, string> = {};
    const setSecret = async (name: string, value: string) => {
      stored[name] = value;
    };
    const { run } = makeBootstrapRun({
      botExists: true,
      tokenOutput: '   glpat-trimmed-token   \n',
    });

    await forgejoSetup({
      config: baseConfig,
      systems: baseSystems,
      logger: createSilentLogger(),
      capabilities: makeAllCaps(),
      run,
      secrets: {},
      setSecret,
    });

    expect(stored.forge_api_token).toBe('glpat-trimmed-token');
  });
});
