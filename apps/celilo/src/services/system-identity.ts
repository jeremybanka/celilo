/**
 * Resolve a deployed module's "system identity" — the hostname and IP of the
 * machine / container-service instance it runs on. Used to populate
 * system.created / system.destroyed event payloads (D5) and to enumerate hosts
 * for a dns_internal provider's deploy-time DNS backfill.
 */

import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { moduleConfigs, moduleInfrastructure } from '../db/schema';

export interface SystemIdentity {
  hostname: string;
  /** IPv4 address, CIDR stripped. */
  ip: string;
}

/**
 * Get a module's hostname and IP. Returns null if either can't be resolved
 * (e.g. a config-only module with no host). IP resolution prefers the
 * module's own `target_ip` config, then falls back to the IP of the machine
 * it was assigned via the infrastructure table.
 */
export async function getModuleHostAndIp(
  moduleId: string,
  db: DbClient,
): Promise<SystemIdentity | null> {
  const configs = db.select().from(moduleConfigs).where(eq(moduleConfigs.moduleId, moduleId)).all();

  const hostname = configs.find((c) => c.key === 'hostname')?.value;
  if (!hostname) return null;

  let ip = configs.find((c) => c.key === 'target_ip')?.value;

  if (!ip) {
    // Fall back to the assigned machine's IP (machine-pool deploys).
    const infra = db
      .select()
      .from(moduleInfrastructure)
      .where(eq(moduleInfrastructure.moduleId, moduleId))
      .all();

    if (infra.length > 0 && infra[0].machineId) {
      const { machines } = await import('../db/schema');
      const machine = db.select().from(machines).where(eq(machines.id, infra[0].machineId)).get();
      if (machine) ip = machine.ipAddress;
    }
  }

  if (!ip) return null;

  return { hostname, ip: ip.split('/')[0] };
}
