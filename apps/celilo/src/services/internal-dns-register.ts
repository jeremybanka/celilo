/**
 * Internal-DNS registration driven by system.created / system.destroyed
 * events (v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md D5).
 *
 * This is the backend-side worker the `celilo internal-dns handle-event`
 * command invokes. It lives here (not in a module script) because it needs
 * the capability loader, DB, and master key — things a sandboxed module
 * subprocess can't touch. The module's subscription handler is a thin shell
 * that shells back into the celilo CLI, which calls this.
 *
 * Two behaviours, mirroring (and replacing) the old direct-call
 * dns-auto-register.ts:
 *   - register a host's A record in EVERY managed zone (D3), and
 *   - when the dns_internal PROVIDER itself comes up, backfill records for
 *     every already-deployed module (their system.created events already
 *     fired and won't replay).
 */

import type { DnsInternalCapability, HookLogger } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { capabilities as capabilitiesTable, modules, systemConfig } from '../db/schema';
import { loadCapabilityFunctions } from '../hooks/capability-loader';
import { getModuleHostAndIp } from './system-identity';

/**
 * The set of internal zones a managed host should resolve under: the
 * registrar-managed domains (dns_registrar.domain_list, if a registrar is
 * deployed) unioned with the system primary_domain. Deduped, order-stable.
 * Empty when neither is configured.
 */
export async function resolveManagedZones(db: DbClient, logger: HookLogger): Promise<string[]> {
  const zones: string[] = [];

  const primary = db
    .select()
    .from(systemConfig)
    .where(eq(systemConfig.key, 'primary_domain'))
    .get()?.value;
  if (primary) zones.push(primary);

  // dns_registrar.domain_list is a computed capability field; the variable
  // resolver evaluates the marker in the provider's context. Read it via the
  // resolution context so we get the real array, not the stored marker.
  try {
    const registrar = db
      .select()
      .from(capabilitiesTable)
      .where(eq(capabilitiesTable.capabilityName, 'dns_registrar'))
      .get();
    if (registrar) {
      const { buildResolutionContext } = await import('../variables/context');
      // Build context for the registrar provider itself, so its computed
      // domain_list resolves against its own secrets.
      const ctx = await buildResolutionContext(registrar.moduleId, db);
      const capData = ctx.capabilities.dns_registrar as Record<string, unknown> | undefined;
      const list = capData?.domain_list;
      if (Array.isArray(list)) {
        for (const d of list) {
          if (typeof d === 'string' && d.length > 0) zones.push(d);
        }
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn(`Could not resolve dns_registrar.domain_list: ${msg}`);
  }

  return [...new Set(zones)];
}

/**
 * Load the deployed dns_internal capability, or null if none is registered.
 * Exported so the CLI command can resolve it and pass it in; the orchestration
 * below takes the capability as an argument (injectable for unit tests, no
 * disk-backed loader needed).
 */
export async function loadDnsInternal(
  db: DbClient,
  logger: HookLogger,
): Promise<DnsInternalCapability | null> {
  const provider = db
    .select()
    .from(capabilitiesTable)
    .where(eq(capabilitiesTable.capabilityName, 'dns_internal'))
    .get();
  if (!provider) return null;

  const caps = await loadCapabilityFunctions(provider.moduleId, db, logger);
  return (caps.dns_internal as DnsInternalCapability) ?? null;
}

/** True when `moduleId` is the module providing dns_internal. */
function isDnsInternalProvider(moduleId: string, db: DbClient): boolean {
  const rows = db
    .select()
    .from(capabilitiesTable)
    .where(eq(capabilitiesTable.capabilityName, 'dns_internal'))
    .all();
  return rows.some((r) => r.moduleId === moduleId);
}

/** Register one host (bare hostname → ip) across all managed zones. */
async function registerHostInZones(
  dnsInternal: DnsInternalCapability,
  hostname: string,
  ip: string,
  zones: string[],
  logger: HookLogger,
): Promise<void> {
  for (const zone of zones) {
    const fqdn = `${hostname}.${zone}`;
    try {
      await dnsInternal.registerRecord({ host: fqdn, type: 'A', value: ip });
      logger.success(`Registered DNS: ${fqdn} → ${ip}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`DNS registration failed for ${fqdn}: ${msg}`);
    }
  }
}

/** Deregister one host across all managed zones. */
async function deregisterHostInZones(
  dnsInternal: DnsInternalCapability,
  hostname: string,
  ip: string,
  zones: string[],
  logger: HookLogger,
): Promise<void> {
  for (const zone of zones) {
    const fqdn = `${hostname}.${zone}`;
    try {
      await dnsInternal.deleteRecord({ host: fqdn, type: 'A', value: ip });
      logger.success(`Removed DNS: ${fqdn}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`DNS cleanup failed for ${fqdn}: ${msg}`);
    }
  }
}

export interface SystemEventPayload {
  module: string;
  hostname: string;
  targetIp: string;
}

/**
 * Handle a `system.created` event: register the host in every managed zone.
 * If the host that came up IS the dns_internal provider, also backfill every
 * already-deployed module (whose own events already fired and won't replay).
 *
 * No-op (logged) when no dns_internal provider or no managed zones exist.
 */
export async function handleSystemCreated(
  payload: SystemEventPayload,
  db: DbClient,
  logger: HookLogger,
  dnsInternal: DnsInternalCapability | null,
): Promise<void> {
  if (!dnsInternal) {
    logger.info('No dns_internal provider deployed — skipping registration');
    return;
  }

  const zones = await resolveManagedZones(db, logger);
  if (zones.length === 0) {
    logger.info('No managed zones (no primary_domain / registrar) — skipping registration');
    return;
  }

  // Register the system that just came up.
  await registerHostInZones(dnsInternal, payload.hostname, payload.targetIp, zones, logger);

  // Backfill: if the dns_internal provider itself just deployed, register
  // every other already-deployed module (their system.created already fired).
  if (isDnsInternalProvider(payload.module, db)) {
    logger.info('dns_internal provider deployed — backfilling records for existing modules');
    const others = db
      .select()
      .from(modules)
      .all()
      .filter((m) => m.id !== payload.module);
    for (const mod of others) {
      const identity = await getModuleHostAndIp(mod.id, db);
      if (!identity) continue;
      await registerHostInZones(dnsInternal, identity.hostname, identity.ip, zones, logger);
    }
  }
}

/** Handle a `system.destroyed` event: deregister the host from all zones. */
export async function handleSystemDestroyed(
  payload: SystemEventPayload,
  db: DbClient,
  logger: HookLogger,
  dnsInternal: DnsInternalCapability | null,
): Promise<void> {
  if (!dnsInternal) return;

  const zones = await resolveManagedZones(db, logger);
  if (zones.length === 0) return;

  await deregisterHostInZones(dnsInternal, payload.hostname, payload.targetIp, zones, logger);
}
