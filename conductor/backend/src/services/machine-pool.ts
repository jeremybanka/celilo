import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { type NetworkZone, machines, pluginInfrastructure } from '../db/schema';
import { decryptSecret, encryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import type { Machine, ResourceAllocation } from '../types/infrastructure';
import { EncryptionEnvelopeSchema, parseJsonWithValidation } from '../validation/schemas';

/**
 * Machine filters
 */
export interface MachineFilters {
  zone?: NetworkZone;
}

/**
 * Add a new machine to the pool
 */
export async function addMachine(
  machine: Omit<Machine, 'id' | 'createdAt' | 'updatedAt' | 'sshKeyEncrypted'> & {
    sshKey: string;
  },
): Promise<Machine> {
  const db = getDb();
  const id = randomUUID();
  const now = new Date();

  // Encrypt SSH key
  const masterKey = await getOrCreateMasterKey();
  const encrypted = encryptSecret(machine.sshKey, masterKey);

  const values = {
    id,
    hostname: machine.hostname,
    zone: machine.zone,
    ipAddress: machine.ipAddress,
    sshUser: machine.sshUser,
    sshKeyEncrypted: JSON.stringify(encrypted),
    hardware: machine.hardware, // Drizzle auto-stringifies with mode: 'json'
    assignedPluginIds: machine.assignedPluginIds, // Drizzle auto-stringifies with mode: 'json'
    earmarkedPlugin: machine.earmarkedPlugin || null,
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(machines).values(values);

  return {
    id,
    hostname: machine.hostname,
    zone: machine.zone,
    ipAddress: machine.ipAddress,
    sshUser: machine.sshUser,
    sshKeyEncrypted: JSON.stringify(encrypted),
    hardware: machine.hardware,
    assignedPluginIds: machine.assignedPluginIds,
    earmarkedPlugin: machine.earmarkedPlugin || null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Get machine by ID
 */
export async function getMachine(id: string): Promise<Machine | null> {
  const db = getDb();

  const result = await db.select().from(machines).where(eq(machines.id, id)).limit(1);

  if (result.length === 0) {
    return null;
  }

  const row = result[0];

  // Drizzle auto-parses JSON with mode: 'json'
  // Add fallback for corrupted data
  const hardware = row.hardware || { cpu_cores: 0, memory_mb: 0, disk_gb: 0 };
  const assignedPluginIds = Array.isArray(row.assignedPluginIds) ? row.assignedPluginIds : [];

  return {
    id: row.id,
    hostname: row.hostname,
    zone: row.zone as NetworkZone,
    ipAddress: row.ipAddress,
    sshUser: row.sshUser,
    sshKeyEncrypted: row.sshKeyEncrypted,
    hardware,
    assignedPluginIds,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

/**
 * Get machine by hostname
 */
export async function getMachineByHostname(hostname: string): Promise<Machine | null> {
  const db = getDb();

  const result = await db.select().from(machines).where(eq(machines.hostname, hostname)).limit(1);

  if (result.length === 0) {
    return null;
  }

  const row = result[0];

  // Drizzle auto-parses JSON with mode: 'json'
  // Add fallback for corrupted data
  const hardware = row.hardware || { cpu_cores: 0, memory_mb: 0, disk_gb: 0 };
  const assignedPluginIds = Array.isArray(row.assignedPluginIds) ? row.assignedPluginIds : [];

  return {
    id: row.id,
    hostname: row.hostname,
    zone: row.zone as NetworkZone,
    ipAddress: row.ipAddress,
    sshUser: row.sshUser,
    sshKeyEncrypted: row.sshKeyEncrypted,
    hardware,
    assignedPluginIds,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

/**
 * Get decrypted SSH key for a machine
 */
export async function getMachineSshKey(machineId: string): Promise<string> {
  const machine = await getMachine(machineId);
  if (!machine) {
    throw new Error(`Machine not found: ${machineId}`);
  }

  const masterKey = await getOrCreateMasterKey();
  const encrypted = parseJsonWithValidation(
    machine.sshKeyEncrypted,
    EncryptionEnvelopeSchema,
    'SSH key encryption envelope',
  );
  return decryptSecret(encrypted, masterKey);
}

/**
 * List machines with optional filters
 */
export async function listMachines(filters?: MachineFilters): Promise<Machine[]> {
  const db = getDb();

  // Apply zone filter
  const results = filters?.zone
    ? await db.select().from(machines).where(eq(machines.zone, filters.zone))
    : await db.select().from(machines);

  return results.map((row) => {
    // Drizzle auto-parses JSON with mode: 'json'
    // Add fallback for corrupted data
    const hardware = row.hardware || { cpu_cores: 0, memory_mb: 0, disk_gb: 0 };
    const assignedPluginIds = Array.isArray(row.assignedPluginIds) ? row.assignedPluginIds : [];

    return {
      id: row.id,
      hostname: row.hostname,
      zone: row.zone as NetworkZone,
      ipAddress: row.ipAddress,
      sshUser: row.sshUser,
      sshKeyEncrypted: row.sshKeyEncrypted,
      hardware,
      assignedPluginIds,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  });
}

/**
 * Remove a machine from the pool
 */
export async function removeMachine(id: string): Promise<void> {
  const db = getDb();

  await db.delete(machines).where(eq(machines.id, id));
}

/**
 * Assign a plugin to a machine
 */
export async function assignPluginToMachine(machineId: string, pluginId: string): Promise<void> {
  const machine = await getMachine(machineId);
  if (!machine) {
    throw new Error(`Machine not found: ${machineId}`);
  }

  const updatedPluginIds = [...machine.assignedPluginIds, pluginId];
  const db = getDb();

  await db
    .update(machines)
    .set({
      assignedPluginIds: updatedPluginIds, // Drizzle auto-stringifies with mode: 'json'
      updatedAt: new Date(),
    })
    .where(eq(machines.id, machineId));
}

/**
 * Unassign a plugin from a machine
 */
export async function unassignPluginFromMachine(
  machineId: string,
  pluginId: string,
): Promise<void> {
  const machine = await getMachine(machineId);
  if (!machine) {
    throw new Error(`Machine not found: ${machineId}`);
  }

  const updatedPluginIds = machine.assignedPluginIds.filter((id) => id !== pluginId);
  const db = getDb();

  await db
    .update(machines)
    .set({
      assignedPluginIds: updatedPluginIds, // Drizzle auto-stringifies with mode: 'json'
      updatedAt: new Date(),
    })
    .where(eq(machines.id, machineId));
}

/**
 * Get resource allocation for all plugins on a machine
 * Calculates total CPU, memory, and disk used by assigned plugins
 */
export async function getPluginResourcesOnMachine(machineId: string): Promise<ResourceAllocation> {
  const machine = await getMachine(machineId);
  if (!machine) {
    throw new Error(`Machine not found: ${machineId}`);
  }

  // If no plugins assigned, return zero allocation
  if (machine.assignedPluginIds.length === 0) {
    return { cpu: 0, memory: 0, disk: 0 };
  }

  const db = getDb();

  // Get all plugin infrastructure records for this machine
  const _infraRecords = await db
    .select()
    .from(pluginInfrastructure)
    .where(eq(pluginInfrastructure.machineId, machineId));

  // TODO: Load plugin manifests to get resource requirements
  // For now, return placeholder allocation
  // This will be implemented when we integrate with plugin-generator

  return { cpu: 0, memory: 0, disk: 0 };
}
