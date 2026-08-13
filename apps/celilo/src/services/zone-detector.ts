/**
 * Zone Detector
 * Auto-detects network zone from IP address by matching against system subnets
 */

import { subnetContains } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { type NetworkZone, systemConfig } from '../db/schema';

/**
 * Get system network configuration for a zone
 */
async function getZoneSubnet(zone: NetworkZone): Promise<string | null> {
  const db = getDb();

  // Try to get subnet from system config
  // Format: network.{zone}.subnet (e.g., network.dmz.subnet)
  const key = `network.${zone}.subnet`;

  const result = await db.select().from(systemConfig).where(eq(systemConfig.key, key)).limit(1);

  if (result.length === 0) {
    return null;
  }

  return result[0].value;
}

/**
 * Detect network zone from IP address
 * Matches IP against system network configuration
 *
 * @param ip - IP address to check
 * @returns Detected network zone, or 'external' if no match
 */
export async function detectZoneFromIp(ip: string): Promise<NetworkZone> {
  // Check each zone's subnet
  const zones: NetworkZone[] = ['internal', 'dmz', 'app', 'secure', 'secure-mgmt'];

  for (const zone of zones) {
    const subnet = await getZoneSubnet(zone);
    if (subnet && subnetContains(subnet, ip)) {
      return zone;
    }
  }

  // No match found - must be external
  return 'external';
}

/**
 * Validate IP address format
 */
export function isValidIp(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return false;
  }

  return parts.every((part) => {
    const num = Number.parseInt(part, 10);
    return !Number.isNaN(num) && num >= 0 && num <= 255;
  });
}
