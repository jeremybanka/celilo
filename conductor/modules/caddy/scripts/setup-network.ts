/**
 * Caddy Network Setup Hook (on_install)
 *
 * Runs after Caddy is deployed. Sets up:
 * 1. Port exposure via firewall capability (handles full chain to internet)
 * 2. DNS A record via dns_registrar capability
 */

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

interface DnsRegistrarCapability {
  registerHost(opts: { host: string; ip?: string }): Promise<{
    success: boolean;
    outputs: Record<string, unknown>;
    error?: string;
  }>;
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

  const hostname = config.hostname || 'www';

  // Step 1: Expose service via firewall (handles full chain to internet)
  logger.info(`Exposing ${containerIp} ports 80,443 via firewall...`);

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

  // Step 2: Register DNS A record via dns_registrar capability
  const dnsRegistrar = context.capabilities?.dns_registrar as DnsRegistrarCapability | undefined;
  if (dnsRegistrar) {
    logger.info(`Registering DNS: ${hostname} → ${publicIp}...`);
    try {
      const result = await dnsRegistrar.registerHost({ host: hostname, ip: publicIp });
      if (result.success) {
        logger.success(`DNS registered: ${hostname} → ${result.outputs.registered_ip || publicIp}`);
      } else {
        logger.error(`DNS registration failed: ${result.error}`);
        return {
          success: false,
          error: `DNS registration failed: ${result.error}\n\nRecovery: fix the issue above, then run:\n  conductor module run-hook caddy on_install`,
          public_ip: publicIp,
        };
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`DNS registration failed: ${msg}`);
      return {
        success: false,
        error: `DNS registration failed: ${msg}\n\nRecovery: fix the issue above, then run:\n  conductor module run-hook caddy on_install`,
        public_ip: publicIp,
      };
    }
  } else {
    logger.warn('dns_registrar capability not available — skipping DNS registration');
    logger.warn('Deploy a DNS registrar module first (e.g., namecheap)');
  }

  return { public_ip: publicIp };
}
