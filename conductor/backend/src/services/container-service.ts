import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client';
import { type NetworkZone, containerServices } from '../db/schema';
import { decryptSecret, encryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import type { ContainerService, TestResult } from '../types/infrastructure';
import { EncryptionEnvelopeSchema, parseJsonWithValidation } from '../validation/schemas';

/**
 * Zod schemas for provider-specific credentials
 * Validates external data from database storage (Rule 3.7)
 */
const ProxmoxCredentialsSchema = z.object({
  api_url: z.string().url(),
  token_id: z.string().min(1),
  token_secret: z.string().min(1),
});

const DigitalOceanCredentialsSchema = z.object({
  api_token: z.string().min(1),
});

export type ProxmoxCredentials = z.infer<typeof ProxmoxCredentialsSchema>;
export type DigitalOceanCredentials = z.infer<typeof DigitalOceanCredentialsSchema>;
export type ServiceCredentials = ProxmoxCredentials | DigitalOceanCredentials;

/**
 * Container service filters
 */
export interface ContainerServiceFilters {
  zones?: NetworkZone[];
}

/**
 * Add a new container service
 */
export async function addContainerService(
  service: Omit<ContainerService, 'id' | 'createdAt' | 'updatedAt' | 'apiCredentialsEncrypted'> & {
    apiCredentials: Record<string, unknown>;
  },
): Promise<ContainerService> {
  const db = getDb();
  const id = randomUUID();
  const now = new Date();

  // Encrypt API credentials
  const masterKey = await getOrCreateMasterKey();
  const encrypted = encryptSecret(JSON.stringify(service.apiCredentials), masterKey);

  const values = {
    id,
    name: service.name,
    providerName: service.providerName,
    zones: service.zones, // Drizzle auto-stringifies with mode: 'json'
    apiCredentialsEncrypted: JSON.stringify(encrypted),
    providerConfig: service.providerConfig, // Drizzle auto-stringifies with mode: 'json'
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(containerServices).values(values);

  return {
    id,
    name: service.name,
    providerName: service.providerName,
    zones: service.zones,
    apiCredentialsEncrypted: JSON.stringify(encrypted),
    providerConfig: service.providerConfig,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Get container service by ID
 */
export async function getContainerService(id: string): Promise<ContainerService | null> {
  const db = getDb();

  const result = await db
    .select()
    .from(containerServices)
    .where(eq(containerServices.id, id))
    .limit(1);

  if (result.length === 0) {
    return null;
  }

  const row = result[0];

  return {
    id: row.id,
    name: row.name,
    providerName: row.providerName as ContainerService['providerName'],
    zones: row.zones, // Drizzle auto-parses with mode: 'json'
    apiCredentialsEncrypted: row.apiCredentialsEncrypted,
    providerConfig: row.providerConfig, // Drizzle auto-parses with mode: 'json'
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

/**
 * Get container service by name
 */
export async function getContainerServiceByName(name: string): Promise<ContainerService | null> {
  const db = getDb();

  const result = await db
    .select()
    .from(containerServices)
    .where(eq(containerServices.name, name))
    .limit(1);

  if (result.length === 0) {
    return null;
  }

  const row = result[0];

  return {
    id: row.id,
    name: row.name,
    providerName: row.providerName as ContainerService['providerName'],
    zones: row.zones, // Drizzle auto-parses with mode: 'json'
    apiCredentialsEncrypted: row.apiCredentialsEncrypted,
    providerConfig: row.providerConfig, // Drizzle auto-parses with mode: 'json'
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

/**
 * Get decrypted API credentials for a service
 * Returns validated, typed credentials based on provider (Rule 3.7)
 */
export async function getServiceCredentials(serviceId: string): Promise<ServiceCredentials> {
  const service = await getContainerService(serviceId);
  if (!service) {
    throw new Error(`Container service not found: ${serviceId}`);
  }

  const masterKey = await getOrCreateMasterKey();
  const encrypted = parseJsonWithValidation(
    service.apiCredentialsEncrypted,
    EncryptionEnvelopeSchema,
    'service credentials encryption envelope',
  );
  const decrypted = decryptSecret(encrypted, masterKey);
  const parsed = JSON.parse(decrypted);

  // Validate based on provider type
  if (service.providerName === 'proxmox') {
    return ProxmoxCredentialsSchema.parse(parsed);
  }
  if (service.providerName === 'digitalocean') {
    return DigitalOceanCredentialsSchema.parse(parsed);
  }

  throw new Error(
    `Unsupported provider for credential validation: ${service.providerName}. Supported providers: proxmox, digitalocean`,
  );
}

/**
 * List container services with optional filters
 */
export async function listContainerServices(
  filters?: ContainerServiceFilters,
): Promise<ContainerService[]> {
  const db = getDb();

  const results = await db.select().from(containerServices);

  let services = results.map((row) => ({
    id: row.id,
    name: row.name,
    providerName: row.providerName as ContainerService['providerName'],
    zones: row.zones, // Drizzle auto-parses with mode: 'json'
    apiCredentialsEncrypted: row.apiCredentialsEncrypted,
    providerConfig: row.providerConfig, // Drizzle auto-parses with mode: 'json'
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  }));

  // Apply zone filter
  if (filters?.zones && filters.zones.length > 0) {
    services = services.filter((service) =>
      filters.zones?.some((zone) => service.zones.includes(zone)),
    );
  }

  return services;
}

/**
 * Remove a container service
 */
export async function removeContainerService(id: string): Promise<void> {
  const db = getDb();

  await db.delete(containerServices).where(eq(containerServices.id, id));
}

/**
 * Test connection to a container service
 * This is a placeholder - actual implementation depends on provider
 */
export async function testConnection(service: ContainerService): Promise<TestResult> {
  // TODO: Implement provider-specific connection tests
  // For now, just return success
  return {
    success: true,
    message: `Connection test for ${service.providerName} not yet implemented`,
  };
}
