/**
 * iptables Firewall Validation Hook
 *
 * Validates SSH access and updates capability registration with configured zones.
 * Zone selection and per-zone IPs are handled by the deploy interview system.
 */

import { execSync } from 'node:child_process';
import type { HookContext } from '../../../backend/src/hooks/types';

export default async function validateConfig(
  context: HookContext,
): Promise<Record<string, unknown>> {
  const config = context.config as Record<string, string>;
  const { logger } = context;

  const firewallIp = config.firewall_ip;
  const natIp = config.nat_ip;
  const zonesStr = config.zones || '';
  const zones = zonesStr.split(',').map((z) => z.trim()).filter(Boolean);

  if (zones.length === 0) {
    throw new Error('No zones configured.');
  }

  logger.info(`Zones: ${zones.join(', ')}`);
  logger.info(`NAT IP: ${natIp}`);

  // Show per-zone firewall IPs
  for (const zone of zones) {
    const zoneIp = config[`zone_ip_${zone}`];
    if (zoneIp) {
      logger.info(`  ${zone}: ${zoneIp}`);
    } else {
      logger.warn(`  ${zone}: no IP configured`);
    }
  }

  // Validate SSH access
  logger.info(`Testing SSH to ${firewallIp}...`);
  try {
    const result = execSync(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${firewallIp} "hostname && iptables --version"`,
      { encoding: 'utf-8', timeout: 10000 },
    ).trim();
    const lines = result.split('\n');
    logger.success(`Connected to: ${lines[0]}`);
    logger.info(`iptables: ${lines[1] || 'available'}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot SSH to firewall at ${firewallIp}: ${msg}`);
  }

  // Update capability zones in the database
  try {
    const { getDb } = await import('../../../backend/src/db/client');
    const { capabilities } = await import('../../../backend/src/db/schema');
    const { eq, and } = await import('drizzle-orm');
    const db = getDb();

    const cap = db
      .select()
      .from(capabilities)
      .where(and(eq(capabilities.moduleId, 'iptables'), eq(capabilities.capabilityName, 'firewall')))
      .get();

    if (cap) {
      db.update(capabilities)
        .set({ zones })
        .where(eq(capabilities.id, cap.id))
        .run();
      logger.success(`Firewall capability zones: ${zones.join(', ')}`);
    }
  } catch {
    logger.warn('Could not update capability zones');
  }

  return {};
}
