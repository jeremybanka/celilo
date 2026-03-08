/**
 * IPAM (IP Address Management) Allocator
 * Automatically allocates VMID and container IP addresses from zone subnets
 * Prevents conflicts and tracks allocations
 */

import { eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import { ipAllocations, ipReservations, systemConfig } from '../db/schema';
import type { NewIpAllocation, NewIpReservation } from '../db/schema';
import { generateIPsInSubnet, isIPInRange, isInSubnet, stripCIDR } from './subnet-parser';

export interface IPAMAllocation {
  vmid: number;
  containerIp: string; // CIDR format (e.g., "10.0.10.10/24")
}

/**
 * Allocate VMID and container IP for a plugin
 * Automatically selects next available from zone subnet
 */
export async function allocateResources(
  pluginId: string,
  zone: 'dmz' | 'app' | 'secure',
  db: Database,
): Promise<IPAMAllocation> {
  // Allocate VMID (sequential from 2100)
  const vmid = await allocateVMID(db);

  // Get zone subnet from system config
  const subnetKey = `network.${zone}.subnet`;
  const subnetRecords = await db
    .select()
    .from(systemConfig)
    .where(eq(systemConfig.key, subnetKey))
    .all();

  if (subnetRecords.length === 0) {
    throw new Error(
      `Network zone '${zone}' not configured. Run: conductor system config set ${subnetKey} "10.0.X.0/24"`,
    );
  }

  const subnet = subnetRecords[0].value;

  // Allocate IP from zone subnet
  const containerIp = await allocateIPFromSubnet(subnet, zone, db);

  // Record allocation
  const newAllocation: NewIpAllocation = {
    pluginId,
    vmid,
    containerIp,
    zone,
  };

  await db.insert(ipAllocations).values(newAllocation).run();

  return { vmid, containerIp };
}

/**
 * Allocate next available VMID
 * Starts from 2100 and increments sequentially
 */
export async function allocateVMID(db: Database): Promise<number> {
  // Get all allocated VMIDs
  const allocations = await db.select().from(ipAllocations).all();

  if (allocations.length === 0) {
    // First allocation starts at 2100
    return 2100;
  }

  // Find max VMID and increment
  const maxVmid = Math.max(...allocations.map((a) => a.vmid));
  return maxVmid + 1;
}

/**
 * Allocate next available IP from subnet
 * Skips allocated IPs and reserved IPs
 * Reserves .1-.9 for infrastructure
 */
export async function allocateIPFromSubnet(
  subnet: string,
  zone: 'dmz' | 'app' | 'secure',
  db: Database,
): Promise<string> {
  // Get all allocated IPs in this subnet
  const allocations = await db.select().from(ipAllocations).where(eq(ipAllocations.zone, zone)).all();
  const allocatedIPs = new Set(allocations.map((a) => a.containerIp));

  // Get all reservations in this zone
  const reservations = await db.select().from(ipReservations).where(eq(ipReservations.zone, zone)).all();

  // Find first available IP
  for (const candidateIP of generateIPsInSubnet(subnet)) {
    // Skip if already allocated
    if (allocatedIPs.has(candidateIP)) {
      continue;
    }

    // Skip if reserved
    const isReserved = reservations.some((r) =>
      isIPInRange(stripCIDR(candidateIP), r.ipStart, r.ipEnd),
    );

    if (isReserved) {
      continue;
    }

    // Found available IP
    return candidateIP;
  }

  throw new Error(`No available IPs in subnet ${subnet} (zone: ${zone})`);
}

/**
 * Deallocate resources for a plugin
 * Removes VMID and IP allocation
 */
export async function deallocateResources(pluginId: string, db: Database): Promise<void> {
  await db.delete(ipAllocations).where(eq(ipAllocations.pluginId, pluginId)).run();
}

/**
 * Get allocation for a plugin
 */
export async function getAllocation(pluginId: string, db: Database): Promise<IPAMAllocation | null> {
  const allocations = await db
    .select()
    .from(ipAllocations)
    .where(eq(ipAllocations.pluginId, pluginId))
    .all();

  if (allocations.length === 0) {
    return null;
  }

  const allocation = allocations[0];
  return {
    vmid: allocation.vmid,
    containerIp: allocation.containerIp,
  };
}

/**
 * Reserve an IP or IP range
 * Prevents IPAM from allocating reserved IPs
 */
export async function reserveIP(
  ipStart: string,
  zone: 'dmz' | 'app' | 'secure',
  reason: string,
  ipEnd: string | null,
  db: Database,
): Promise<void> {
  const newReservation: NewIpReservation = {
    ipStart: stripCIDR(ipStart),
    ipEnd: ipEnd ? stripCIDR(ipEnd) : null,
    zone,
    reason,
  };

  await db.insert(ipReservations).values(newReservation).run();
}

/**
 * Remove IP reservation
 */
export async function unreserveIP(ipStart: string, zone: 'dmz' | 'app' | 'secure', db: Database): Promise<void> {
  const ip = stripCIDR(ipStart);
  await db
    .delete(ipReservations)
    .where(eq(ipReservations.ipStart, ip))
    .where(eq(ipReservations.zone, zone))
    .run();
}

/**
 * List all IP reservations
 */
export async function listReservations(db: Database) {
  return await db.select().from(ipReservations).all();
}

/**
 * Get all allocated IPs in a subnet (for debugging/status)
 */
export async function getAllocatedIPsInSubnet(subnet: string, db: Database): Promise<string[]> {
  const allocations = await db.select().from(ipAllocations).all();

  return allocations.filter((a) => isInSubnet(a.containerIp, subnet)).map((a) => a.containerIp);
}

/**
 * Check if a specific IP is available
 */
export async function isIPAvailable(
  ip: string,
  zone: 'dmz' | 'app' | 'secure',
  db: Database,
): Promise<boolean> {
  // Check if allocated
  const allocations = await db
    .select()
    .from(ipAllocations)
    .where(eq(ipAllocations.containerIp, ip))
    .all();

  if (allocations.length > 0) {
    return false;
  }

  // Check if reserved
  const reservations = await db.select().from(ipReservations).where(eq(ipReservations.zone, zone)).all();

  const isReserved = reservations.some((r) => isIPInRange(stripCIDR(ip), r.ipStart, r.ipEnd));

  return !isReserved;
}
