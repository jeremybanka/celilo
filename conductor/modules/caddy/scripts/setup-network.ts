/**
 * Caddy Network Setup Hook (on_install)
 *
 * Runs after Caddy is deployed. Sets up:
 * 1. Port exposure via firewall capability (handles full chain to internet)
 * 2. DNS A record for www.<domain> pointing to public IP
 */

import { execSync } from 'node:child_process';
import type { HookContext } from '../../../backend/src/hooks/types';

interface FirewallCapability {
  exposeService(opts: {
    internalIp: string;
    ports: number[];
    protocol?: 'TCP' | 'UDP';
    description: string;
  }): Promise<{ externalIp: string; natIp: string }>;
  listExposedServices(): Promise<
    Array<{
      externalPort: number;
      internalIp: string;
      internalPort: number;
      protocol: string;
      description: string;
    }>
  >;
}

export default async function setupNetwork(
  context: HookContext,
): Promise<Record<string, unknown>> {
  const config = context.config as Record<string, string>;
  const { logger } = context;

  const firewall = context.capabilities?.firewall as FirewallCapability | undefined;
  if (!firewall) {
    logger.warn('firewall capability not available — skipping port exposure');
    logger.warn('Deploy a firewall module first (e.g., greenwave or iptables)');
    return {};
  }

  // Get Caddy container IP (strip CIDR if present)
  const containerIp = (config.container_ip || config['ip.primary'] || '').split('/')[0];
  if (!containerIp) {
    logger.warn('No container IP found — cannot expose service');
    return {};
  }

  const primaryDomain = config.primary_domain || config.registrar_primary_domain || '';
  const hostname = config.hostname || 'www';
  const dnsServerIp = config.dns_server_ip || '';
  const tsigKeyName = config.tsig_key_name || '';
  const tsigSecret = config.tsig_secret || '';

  // Step 1: Expose service via firewall (handles full chain to internet)
  logger.info(`Exposing ${containerIp} ports 80,443 via firewall...`);

  // List existing exposures for visibility
  try {
    const existing = await firewall.listExposedServices();
    if (existing.length > 0) {
      logger.info(`Firewall has ${existing.length} existing exposure(s):`);
      for (const svc of existing) {
        logger.info(`  ${svc.externalPort}/${svc.protocol} → ${svc.internalIp}:${svc.internalPort} (${svc.description})`);
      }
    }
  } catch (error) {
    logger.warn(`Could not list existing exposures: ${error instanceof Error ? error.message : String(error)}`);
  }

  let publicIp: string;
  try {
    const result = await firewall.exposeService({
      internalIp: containerIp,
      ports: [80, 443],
      protocol: 'TCP',
      description: 'Caddy HTTPS reverse proxy',
    });
    publicIp = result.externalIp;
    logger.success(`Service exposed: ${containerIp}:80,443 → internet via ${publicIp}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Port exposure failed: ${msg}`);
  }

  // Step 2: Register DNS A record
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
