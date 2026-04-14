/**
 * Capability Lookup
 *
 * Zone-aware capability provider lookup. Supports both zone-scoped
 * capabilities (like firewall) and zone-agnostic ones (like dns_registrar).
 */

import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { capabilities } from '../db/schema';

export interface CapabilityProviderInfo {
  id: number;
  moduleId: string;
  capabilityName: string;
  version: string;
  data: Record<string, unknown>;
  zones: string[] | null;
}

/**
 * Find a capability provider, optionally filtered by zone.
 *
 * - If zone is provided: prefer providers whose zones include that zone.
 *   Falls back to zone-agnostic providers (zones is null).
 * - If zone is not provided: return the first matching provider.
 *
 * @param name - Capability name (e.g., "firewall", "dns_registrar")
 * @param zone - Optional zone filter (e.g., "dmz", "internal")
 * @param db - Database client
 */
export function findCapabilityProvider(
  name: string,
  db: DbClient,
  zone?: string,
): CapabilityProviderInfo | null {
  const all = db.select().from(capabilities).where(eq(capabilities.capabilityName, name)).all();

  if (all.length === 0) return null;

  if (zone) {
    // First: try to find a provider that explicitly covers this zone
    const zoneMatch = all.find((c) => {
      const zones = c.zones as string[] | null;
      return zones?.includes(zone);
    });
    if (zoneMatch) return toInfo(zoneMatch);

    // Second: fall back to zone-agnostic provider (zones is null)
    const agnostic = all.find((c) => c.zones === null || c.zones === undefined);
    if (agnostic) return toInfo(agnostic);

    // No match for this zone
    return null;
  }

  // No zone specified: return first provider
  return toInfo(all[0]);
}

/**
 * Find all providers of a capability (across all zones)
 */
export function findAllCapabilityProviders(name: string, db: DbClient): CapabilityProviderInfo[] {
  return db
    .select()
    .from(capabilities)
    .where(eq(capabilities.capabilityName, name))
    .all()
    .map(toInfo);
}

function toInfo(row: {
  id: number;
  moduleId: string;
  capabilityName: string;
  version: string;
  data: Record<string, unknown>;
  zones: string[] | null;
}): CapabilityProviderInfo {
  return {
    id: row.id,
    moduleId: row.moduleId,
    capabilityName: row.capabilityName,
    version: row.version,
    data: row.data as Record<string, unknown>,
    zones: row.zones as string[] | null,
  };
}
