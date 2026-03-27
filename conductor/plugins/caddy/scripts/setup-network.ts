/**
 * Caddy Network Setup Hook (on_install)
 *
 * Runs after Caddy is deployed. Sets up:
 * 1. Port forwarding on ISP router (80/443 → Caddy container)
 * 2. DNS A record for www.<domain> pointing to public IP
 */

import { execSync } from 'node:child_process';
import type { HookContext } from '../../../backend/src/hooks/types';

interface IspRouterCapability {
  getPublicIp(): Promise<string>;
  addPortForward(forward: {
    externalPort: number;
    internalPort: number;
    internalIp: string;
    protocol: 'TCP' | 'UDP' | 'TCP/UDP';
    description: string;
  }): Promise<void>;
}

export default async function setupNetwork(
  context: HookContext,
): Promise<Record<string, unknown>> {
  const config = context.config as Record<string, string>;
  const { logger } = context;

  const router = context.capabilities?.isp_router as IspRouterCapability | undefined;
  if (!router) {
    logger.warn('isp_router capability not available — skipping port forwarding');
    logger.warn('Deploy the greenwave plugin first: conductor plugin deploy greenwave');
    return {};
  }

  // Get Caddy container IP (strip CIDR if present)
  const containerIp = (config.container_ip || config['ip.primary'] || '').split('/')[0];
  if (!containerIp) {
    logger.warn('No container IP found — cannot set up port forwarding');
    return {};
  }

  // primary_domain is derived from $system:primary_domain but may not be in plugin_configs.
  // The hook executor imports from the backend, so we can import the DB client directly.
  let primaryDomain = config.primary_domain || config.registrar_primary_domain || '';
  const hostname = config.hostname || 'www';
  const dnsServerIp = config.dns_server_ip || '';
  const tsigKeyName = config.tsig_key_name || '';
  const tsigSecret = config.tsig_secret || '';

  // Step 1: Port forwarding
  logger.info(`Setting up port forwards: 80,443 → ${containerIp}...`);

  // First, list existing forwards for visibility
  try {
    const existing = await router.listPortForwards();
    logger.info(`Router has ${existing.length} existing port forward(s):`);
    for (const fwd of existing) {
      logger.info(`  ${fwd.externalPort}/${fwd.protocol} → ${fwd.internalIp}:${fwd.internalPort} (${fwd.description}, via: ${fwd.via})`);
    }
  } catch (error) {
    logger.warn(`Could not list existing forwards: ${error instanceof Error ? error.message : String(error)}`);
  }

  const portsToForward = [
    { port: 80, desc: 'Caddy HTTP' },
    { port: 443, desc: 'Caddy HTTPS' },
  ];

  const forwardErrors: string[] = [];
  for (const { port, desc } of portsToForward) {
    try {
      await router.addPortForward({
        externalPort: port,
        internalPort: port,
        internalIp: containerIp,
        protocol: 'TCP',
        description: desc,
      });
      logger.success(`Port ${port}/TCP → ${containerIp} forwarded`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Port ${port}/TCP forward failed: ${msg}`);
      forwardErrors.push(`${port}/TCP: ${msg}`);
    }
  }

  if (forwardErrors.length > 0) {
    throw new Error(
      `Port forwarding failed:\n${forwardErrors.map((e) => `  ${e}`).join('\n')}`,
    );
  }

  // Step 2: Get public IP
  logger.info('Querying public IP from router...');
  let publicIp: string;
  try {
    publicIp = await router.getPublicIp();
    logger.success(`Public IP: ${publicIp}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`Failed to get public IP: ${msg}`);
    return {};
  }

  // Step 3: Register DNS A record
  if (dnsServerIp && tsigKeyName && tsigSecret && primaryDomain) {
    const fqdn = `${hostname}.${primaryDomain}`;
    logger.info(`Registering DNS: ${fqdn} → ${publicIp}...`);

    try {
      const nsupdateCmd = `nsupdate -y hmac-sha256:${tsigKeyName}:${tsigSecret} <<EOF
server ${dnsServerIp}
zone ${primaryDomain}.
update delete ${fqdn}. A
update add ${fqdn}. 300 A ${publicIp}
send
EOF`;

      execSync(nsupdateCmd, { encoding: 'utf-8', timeout: 10000, shell: '/bin/bash' });
      logger.success(`DNS A record registered: ${fqdn} → ${publicIp}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to register DNS: ${msg}`);
    }
  } else {
    logger.warn('Missing DNS config — skipping A record registration');
    if (!dnsServerIp) logger.warn('  Missing: dns_server_ip');
    if (!tsigKeyName) logger.warn('  Missing: tsig_key_name');
    if (!tsigSecret) logger.warn('  Missing: tsig_secret');
    if (!primaryDomain) logger.warn('  Missing: primary_domain');
  }

  return { public_ip: publicIp };
}
