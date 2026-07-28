/**
 * Zone Detector
 * Auto-detects network zone from IP address by matching against system subnets
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { type NetworkZone, systemConfig } from '../db/schema';

/**
 * Parse CIDR notation to get network address and prefix length
 */
function parseCIDR(cidr: string): { network: string; prefixLength: number } {
  const [ip, prefix] = cidr.split('/');
  return {
    network: ip,
    prefixLength: Number.parseInt(prefix, 10),
  };
}

/**
 * Convert IP address string to 32-bit integer
 */
function ipToInt(ip: string): number {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  return (parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3];
}

/**
 * Check if an IP address is in a CIDR subnet
 */
function ipInSubnet(ip: string, cidr: string): boolean {
  try {
    const { network, prefixLength } = parseCIDR(cidr);
    const ipInt = ipToInt(ip);
    const networkInt = ipToInt(network);

    // Create subnet mask
    const mask = ~((1 << (32 - prefixLength)) - 1);

    // Check if IP is in subnet
    return (ipInt & mask) === (networkInt & mask);
  } catch {
    return false;
  }
}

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
    if (subnet && ipInSubnet(ip, subnet)) {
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
