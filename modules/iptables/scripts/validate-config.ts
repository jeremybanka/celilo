/**
 * iptables Firewall Validation Hook
 *
 * Validates SSH access. Zone selection and per-zone IPs are handled by
 * the deploy interview system.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'validate_config'.
 */

import { execSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';

export default defineHook<IptablesConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, logger }) => {
    const firewallIp = config.firewall_ip;
    const natIp = config.nat_ip;
    const rawZones = config.zones || [];
    // zones arrives as an array from the DB, or a comma-separated string (legacy)
    const zones: string[] = Array.isArray(rawZones)
      ? rawZones.map(String)
      : String(rawZones).split(',').map((z) => z.trim()).filter(Boolean);

    if (zones.length === 0) {
      throw new Error('No zones configured.');
    }

    logger.info(`Zones: ${zones.join(', ')}`);
    logger.info(`NAT IP: ${natIp}`);

    // Show per-zone firewall IPs (read from the loose config — these
    // are dynamic keys not declared in IptablesConfig).
    const looseConfig = config as unknown as Record<string, unknown>;
    for (const zone of zones) {
      const zoneIp = looseConfig[`zone_ip_${zone}`];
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
  },
});
