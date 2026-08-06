/**
 * Authentik Admin Setup Hook (on_install)
 *
 * Runs after Authentik is deployed via Ansible. Sets up:
 * 1. Admin user password via bootstrap token API
 * 2. Reverse proxy route via public_web capability
 * 3. DNS A record via dns_registrar capability
 * 4. Port exposure via firewall capability
 */

import { defineHook } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsRegistrarCapability,
  Fetcher,
  FirewallCapability,
  HookLogger,
  PublicWebCapability,
} from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';

export interface WaitForApiDeps {
  fetchImpl: Fetcher;
  apiUrl: string;
  token: string;
  logger: HookLogger;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function waitForApi(deps: WaitForApiDeps): Promise<void> {
  const maxRetries = deps.maxRetries ?? 60;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 0; i < maxRetries; i++) {
    try {
      const resp = await deps.fetchImpl(`${deps.apiUrl}/api/v3/admin/version/`, {
        headers: { Authorization: `Bearer ${deps.token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        deps.logger.success('Authentik API is ready');
        return;
      }
    } catch {
      // Not ready yet
    }
    deps.logger.info(`Waiting for Authentik API... (${i + 1}/${maxRetries})`);
    await sleep(5000);
  }
  throw new Error('Authentik API did not become ready within timeout');
}

export interface SetupAdminDeps {
  fetchImpl: Fetcher;
  apiUrl: string;
  token: string;
  adminPassword: string;
  adminEmail: string;
  logger: HookLogger;
}

export async function setupAdminViaApi(deps: SetupAdminDeps): Promise<void> {
  const { fetchImpl, apiUrl, token, adminPassword, adminEmail, logger } = deps;

  logger.info('Looking up akadmin user...');
  const usersResp = await fetchImpl(`${apiUrl}/api/v3/core/users/?username=akadmin`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });

  if (!usersResp.ok) {
    throw new Error(`Failed to query users: ${usersResp.status} ${await usersResp.text()}`);
  }

  const usersData = (await usersResp.json()) as {
    results: Array<{ pk: number; username: string }>;
  };
  if (!usersData.results || usersData.results.length === 0) {
    throw new Error('akadmin user not found — bootstrap token may not have created it');
  }

  const adminUser = usersData.results[0];
  logger.info(`Found akadmin user (pk=${adminUser.pk})`);

  logger.info('Setting admin password...');
  const pwResp = await fetchImpl(`${apiUrl}/api/v3/core/users/${adminUser.pk}/set_password/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: adminPassword }),
  });

  if (!pwResp.ok) {
    throw new Error(`Failed to set password: ${pwResp.status} ${await pwResp.text()}`);
  }
  logger.success('Admin password set');

  if (adminEmail) {
    logger.info(`Setting admin email to ${adminEmail}...`);
    const emailResp = await fetchImpl(`${apiUrl}/api/v3/core/users/${adminUser.pk}/`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: adminEmail }),
    });

    if (!emailResp.ok) {
      logger.warn(`Failed to set admin email: ${emailResp.status}`);
    } else {
      logger.success('Admin email set');
    }
  }
}

export interface AuthentikSetupAdminDeps {
  fetchImpl: Fetcher;
  config: AuthentikConfig;
  secrets: Record<string, string>;
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: {
    firewall?: FirewallCapability;
    public_web?: PublicWebCapability;
    dns_registrar?: DnsRegistrarCapability;
  };
  sleep?: (ms: number) => Promise<void>;
  waitMaxRetries?: number;
}

export async function authentikSetupAdmin(
  deps: AuthentikSetupAdminDeps,
): Promise<{ api_url: string; auth_url: string }> {
  const { fetchImpl, config, secrets, systems, logger, capabilities, sleep } = deps;

  const containerIp = systems[0]?.ipv4_address ?? '';
  if (!containerIp) {
    throw new Error('No deployed system found');
  }

  const apiUrl = `http://${containerIp}:9000`;
  const bootstrapToken = secrets.authentik_bootstrap_token;
  const adminPassword = secrets.admin_password;
  const adminEmail = config.admin_email || '';

  if (!bootstrapToken) throw new Error('authentik_bootstrap_token secret not found');
  if (!adminPassword) throw new Error('admin_password secret not found');

  await waitForApi({
    fetchImpl,
    apiUrl,
    token: bootstrapToken,
    logger,
    sleep,
    maxRetries: deps.waitMaxRetries,
  });

  try {
    await setupAdminViaApi({
      fetchImpl,
      apiUrl,
      token: bootstrapToken,
      adminPassword,
      adminEmail,
      logger,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`API-based admin setup failed: ${msg}`);
    throw new Error(`Admin setup failed: ${msg}.`);
  }

  if (capabilities.firewall) {
    try {
      // The port forward is the point; `externalIp` is deliberately not
      // captured. It was returned as a `public_ip` output that authentik's
      // manifest never declared, so nothing stored it (#464) — a value that
      // looked available and never was.
      await capabilities.firewall.exposeService({
        internalIp: containerIp,
        ports: [9000],
        protocol: 'TCP',
        description: 'Authentik identity provider',
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Port exposure failed: ${msg}`);
    }
  } else {
    logger.warn('firewall capability not available — skipping port exposure');
  }

  // `domain` is required (manifest.yml: source: user, required: true) —
  // the framework rejects the deploy if it's missing. We previously
  // pulled this from public_web's defaultHostname via subdomainOf(),
  // which silently picked whichever caddy hostname happened to be
  // first. Reading config.domain directly removes that fragile
  // ordering dependency and keeps the OIDC issuer URL stable.
  const authFqdn = `auth.${config.domain}`;

  if (capabilities.public_web) {
    try {
      await capabilities.public_web.register_route({
        type: 'reverse_proxy',
        path: '/',
        targetHost: containerIp,
        targetPort: 9000,
        hostname: authFqdn,
      });
    } catch (error) {
      // MissingProviderInputError must propagate so the framework can
      // run caddy's `managed_hostname` ensure interview to add the
      // auth.<domain> FQDN to caddy's hostnames list. Swallowing it
      // here leaves caddy without a site block (and thus no cert) for
      // the auth subdomain — clients then hit a TLS internal_error.
      if (error instanceof Error && error.name === 'MissingProviderInputError') {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Route registration failed: ${msg}`);
    }
  } else {
    logger.warn('public_web capability not available — skipping reverse proxy setup');
  }

  if (capabilities.dns_registrar && authFqdn) {
    try {
      // No `ip`: the registrar publishes the source address of this update,
      // which is by construction the address the internet must dial. The old
      // `&& publicIp` gate here silently skipped DNS entirely whenever the
      // external IP was unknown — a missing record rather than a loud failure.
      const result = await capabilities.dns_registrar.registerHost({ fqdn: authFqdn });
      if (result.success) {
        logger.success(
          `DNS registered: ${authFqdn} → ${result.outputs.registered_ip || '(source IP)'}`,
        );
      } else {
        logger.error(`DNS registration failed: ${result.error}`);
      }
    } catch (error) {
      // MissingProviderInputError must propagate so the framework can
      // run the cross-module ensure interview to add the missing
      // domain or password.
      if (error instanceof Error && error.name === 'MissingProviderInputError') {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`DNS registration failed: ${msg}`);
    }
  } else if (!capabilities.dns_registrar) {
    logger.warn('dns_registrar capability not available — skipping DNS registration');
  }

  const authUrl = authFqdn ? `https://${authFqdn}` : `http://${containerIp}:9000`;

  return { api_url: apiUrl, auth_url: authUrl };
}

export default defineHook<
  AuthentikConfig,
  [],
  ['firewall', 'public_web', 'dns_registrar'],
  'on_install'
>({
  hook: 'on_install',
  requires: [],
  optional: ['firewall', 'public_web', 'dns_registrar'],
  handler: async ({ config, secrets, systems, logger, capabilities }) =>
    authentikSetupAdmin({ fetchImpl: fetch, config, secrets, systems, logger, capabilities }),
});
