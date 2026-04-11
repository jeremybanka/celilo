/**
 * Authentik Admin Setup Hook (on_install)
 *
 * Runs after Authentik is deployed via Ansible. Sets up:
 * 1. Admin user password via bootstrap token API
 * 2. Reverse proxy route via public_web capability
 * 3. DNS A record via dns_registrar capability
 * 4. Port exposure via firewall capability
 */

import type { HookContext } from '@conductor/capabilities';

interface FirewallCapability {
  exposeService(opts: {
    internalIp: string;
    ports: number[];
    protocol?: 'TCP' | 'UDP';
    description: string;
  }): Promise<{ externalIp: string; natIp: string }>;
}

interface DnsRegistrarCapability {
  registerHost(opts: { host: string; ip?: string }): Promise<{
    success: boolean;
    outputs: Record<string, unknown>;
    error?: string;
  }>;
}

interface PublicWebCapability {
  register_route(opts: {
    slug: string;
    type: 'reverse_proxy';
    path: string;
    moduleId: string;
    targetHost: string;
    targetPort: number;
    subdomain?: string;
    websocket?: boolean;
  }): Promise<{ success: boolean; caddyPath?: string }>;
}

async function waitForApi(apiUrl: string, token: string, logger: HookContext['logger'], maxRetries = 30): Promise<void> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      const resp = await fetch(`${apiUrl}/api/v3/admin/version/`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.ok) {
        logger.success('Authentik API is ready');
        return;
      }
    } catch {
      // Not ready yet
    }
    logger.info(`Waiting for Authentik API... (${i + 1}/${maxRetries})`);
    await new Promise((r) => setTimeout(r, 10000));
  }
  throw new Error('Authentik API did not become ready within timeout');
}

async function setupAdminViaApi(
  apiUrl: string,
  token: string,
  adminPassword: string,
  adminEmail: string,
  logger: HookContext['logger'],
): Promise<void> {
  // Find the akadmin user
  logger.info('Looking up akadmin user...');
  const usersResp = await fetch(`${apiUrl}/api/v3/core/users/?username=akadmin`, {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });

  if (!usersResp.ok) {
    throw new Error(`Failed to query users: ${usersResp.status} ${await usersResp.text()}`);
  }

  const usersData = (await usersResp.json()) as { results: Array<{ pk: number; username: string }> };
  if (!usersData.results || usersData.results.length === 0) {
    throw new Error('akadmin user not found — bootstrap token may not have created it');
  }

  const adminUser = usersData.results[0];
  logger.info(`Found akadmin user (pk=${adminUser.pk})`);

  // Set admin password
  logger.info('Setting admin password...');
  const pwResp = await fetch(`${apiUrl}/api/v3/core/users/${adminUser.pk}/set_password/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: adminPassword }),
  });

  if (!pwResp.ok) {
    throw new Error(`Failed to set password: ${pwResp.status} ${await pwResp.text()}`);
  }
  logger.success('Admin password set');

  // Update admin email if provided
  if (adminEmail) {
    logger.info(`Setting admin email to ${adminEmail}...`);
    const emailResp = await fetch(`${apiUrl}/api/v3/core/users/${adminUser.pk}/`, {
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

export default async function setupAdmin(context: HookContext): Promise<Record<string, unknown>> {
  const config = context.config as Record<string, string>;
  const secrets = context.secrets as Record<string, string>;
  const { logger } = context;

  const containerIp = (config.container_ip || '').split('/')[0];
  if (!containerIp) {
    throw new Error('No container IP found');
  }

  const apiUrl = `http://${containerIp}:9000`;
  const bootstrapToken = secrets.authentik_bootstrap_token;
  const adminPassword = secrets.admin_password;
  const adminEmail = config.admin_email || '';
  const hostname = 'auth';
  const primaryDomain = config.primary_domain || '';

  if (!bootstrapToken) {
    throw new Error('authentik_bootstrap_token secret not found');
  }
  if (!adminPassword) {
    throw new Error('admin_password secret not found');
  }

  // Step 1: Wait for Authentik API
  await waitForApi(apiUrl, bootstrapToken, logger);

  // Step 2: Set up admin user via API
  try {
    await setupAdminViaApi(apiUrl, bootstrapToken, adminPassword, adminEmail, logger);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`API-based admin setup failed: ${msg}`);
    logger.info('Falling back to Playwright-based setup...');
    // TODO: Implement Playwright fallback using archive/namecheap-api/scripts/namecheap-browser.ts as reference
    throw new Error(`Admin setup failed: ${msg}. Playwright fallback not yet implemented.`);
  }

  // Step 3: Expose port via firewall
  const firewall = context.capabilities?.firewall as FirewallCapability | undefined;
  let publicIp = '';

  if (firewall) {
    logger.info(`Exposing ${containerIp} port 9000 via firewall...`);
    try {
      const result = await firewall.exposeService({
        internalIp: containerIp,
        ports: [9000],
        protocol: 'TCP',
        description: 'Authentik identity provider',
      });
      publicIp = result.externalIp;
      logger.success(`Service exposed via ${publicIp}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new Error(`Port exposure failed: ${msg}`);
    }
  } else {
    logger.warn('firewall capability not available — skipping port exposure');
  }

  // Step 4: Register reverse proxy route via public_web capability
  const publicWeb = context.capabilities?.public_web as PublicWebCapability | undefined;
  if (publicWeb) {
    logger.info(`Registering reverse proxy: auth.${primaryDomain} → ${containerIp}:9000...`);
    try {
      await publicWeb.register_route({
        slug: 'authentik',
        type: 'reverse_proxy',
        path: '/',
        moduleId: 'authentik',
        targetHost: containerIp,
        targetPort: 9000,
        subdomain: 'auth',
      });
      logger.success('Reverse proxy route registered');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Route registration failed: ${msg}`);
    }
  } else {
    logger.warn('public_web capability not available — skipping reverse proxy setup');
  }

  // Step 5: Register DNS A record
  const dnsRegistrar = context.capabilities?.dns_registrar as DnsRegistrarCapability | undefined;
  if (dnsRegistrar && publicIp) {
    logger.info(`Registering DNS: ${hostname} → ${publicIp}...`);
    try {
      const result = await dnsRegistrar.registerHost({ host: hostname, ip: publicIp });
      if (result.success) {
        logger.success(`DNS registered: ${hostname} → ${result.outputs.registered_ip || publicIp}`);
      } else {
        logger.error(`DNS registration failed: ${result.error}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`DNS registration failed: ${msg}`);
    }
  } else if (!dnsRegistrar) {
    logger.warn('dns_registrar capability not available — skipping DNS registration');
  }

  const authUrl = primaryDomain ? `https://auth.${primaryDomain}` : `http://${containerIp}:9000`;

  return {
    api_url: apiUrl,
    auth_url: authUrl,
    public_ip: publicIp,
  };
}
