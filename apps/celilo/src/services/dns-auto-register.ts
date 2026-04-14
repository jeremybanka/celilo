/**
 * Automatic DNS registration for deployed modules.
 *
 * After any module deploys successfully, registers its hostname as an
 * A record in the internal DNS server (if dns_internal capability is
 * available). When the dns_internal provider itself deploys, backfills
 * records for all previously-deployed modules.
 */

import type { HookLogger } from '@celilo/capabilities';
import type { DnsInternalCapability } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import {
  capabilities as capabilitiesTable,
  moduleConfigs,
  moduleInfrastructure,
  modules,
  systemConfig,
} from '../db/schema';
import { loadCapabilityFunctions } from '../hooks/capability-loader';

/**
 * Get a module's hostname and IP for DNS registration.
 * Returns null if the module doesn't have both.
 */
async function getModuleHostAndIp(
  moduleId: string,
  db: DbClient,
): Promise<{ hostname: string; ip: string } | null> {
  // Get hostname from module config
  const hostnameConfig = db
    .select()
    .from(moduleConfigs)
    .where(eq(moduleConfigs.moduleId, moduleId))
    .all()
    .find((c) => c.key === 'hostname');

  if (!hostnameConfig?.value) return null;

  // Get IP: try container_ip first, then machine IP
  const containerIpConfig = db
    .select()
    .from(moduleConfigs)
    .where(eq(moduleConfigs.moduleId, moduleId))
    .all()
    .find((c) => c.key === 'container_ip');

  let ip = containerIpConfig?.value;

  if (!ip) {
    // Try machine IP from infrastructure assignment
    const infra = db
      .select()
      .from(moduleInfrastructure)
      .where(eq(moduleInfrastructure.moduleId, moduleId))
      .all();

    if (infra.length > 0 && infra[0].machineId) {
      const { machines } = await import('../db/schema');
      const machine = db.select().from(machines).where(eq(machines.id, infra[0].machineId)).get();
      if (machine) {
        ip = machine.ipAddress;
      }
    }
  }

  if (!ip) return null;

  // Strip CIDR notation
  const bareIp = ip.split('/')[0];

  return { hostname: hostnameConfig.value, ip: bareIp };
}

/**
 * Get the system's primary domain.
 */
function getPrimaryDomain(db: DbClient): string | null {
  const record = db.select().from(systemConfig).where(eq(systemConfig.key, 'primary_domain')).get();

  return record?.value || null;
}

/**
 * Load the dns_internal capability if it's available.
 * Returns null if no dns_internal provider is registered.
 */
async function loadDnsInternal(
  db: DbClient,
  logger: HookLogger,
): Promise<DnsInternalCapability | null> {
  const providers = db
    .select()
    .from(capabilitiesTable)
    .where(eq(capabilitiesTable.capabilityName, 'dns_internal'))
    .all();

  if (providers.length === 0) return null;

  // Load capability functions using the provider's own module ID as context
  const caps = await loadCapabilityFunctions(providers[0].moduleId, db, logger);
  return (caps.dns_internal as DnsInternalCapability) || null;
}

/**
 * Auto-register a module's hostname in internal DNS after successful deploy.
 *
 * If the deployed module IS the dns_internal provider, also backfills
 * records for all previously-deployed modules.
 */
export async function autoRegisterDns(
  moduleId: string,
  db: DbClient,
  logger: HookLogger,
): Promise<void> {
  const primaryDomain = getPrimaryDomain(db);
  if (!primaryDomain) {
    return; // No domain configured, skip silently
  }

  const dnsInternal = await loadDnsInternal(db, logger);
  if (!dnsInternal) {
    return; // No dns_internal provider, skip silently
  }

  // Check if the module being deployed IS the dns_internal provider
  const providers = db
    .select()
    .from(capabilitiesTable)
    .where(eq(capabilitiesTable.capabilityName, 'dns_internal'))
    .all();
  const isProvider = providers.some((p) => p.moduleId === moduleId);

  if (isProvider) {
    // Backfill: register all deployed modules
    logger.info('dns_internal provider deployed -- backfilling DNS records for all modules');
    const allModules = db
      .select()
      .from(modules)
      .all()
      .filter((m) => m.id !== moduleId); // Skip self

    for (const mod of allModules) {
      const hostInfo = await getModuleHostAndIp(mod.id, db);
      if (!hostInfo) continue;

      const fqdn = `${hostInfo.hostname}.${primaryDomain}`;
      try {
        await dnsInternal.registerRecord({
          host: fqdn,
          type: 'A',
          value: hostInfo.ip,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`Failed to register ${fqdn}: ${msg}`);
      }
    }
  }

  // Register the deployed module itself
  const hostInfo = await getModuleHostAndIp(moduleId, db);
  if (!hostInfo) return;

  const fqdn = `${hostInfo.hostname}.${primaryDomain}`;
  try {
    await dnsInternal.registerRecord({
      host: fqdn,
      type: 'A',
      value: hostInfo.ip,
    });
    logger.success(`Registered DNS: ${fqdn} → ${hostInfo.ip}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.warn(`DNS registration failed for ${fqdn}: ${msg}`);
    // Non-fatal -- deployment still succeeded
  }
}

/**
 * Remove a module's DNS record when the module is removed.
 */
export async function autoDeregisterDns(
  moduleId: string,
  db: DbClient,
  logger: HookLogger,
): Promise<void> {
  const primaryDomain = getPrimaryDomain(db);
  if (!primaryDomain) return;

  const dnsInternal = await loadDnsInternal(db, logger);
  if (!dnsInternal) return;

  const hostInfo = await getModuleHostAndIp(moduleId, db);
  if (!hostInfo) return;

  const fqdn = `${hostInfo.hostname}.${primaryDomain}`;
  try {
    await dnsInternal.deleteRecord({
      host: fqdn,
      type: 'A',
      value: hostInfo.ip,
    });
    logger.success(`Removed DNS: ${fqdn}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.warn(`DNS cleanup failed for ${fqdn}: ${msg}`);
    // Non-fatal
  }
}
