import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { capabilities, pluginConfigs, secrets, systemConfig } from '../db/schema';
import type { ResolutionContext } from './types';

/**
 * Build resolution context for a plugin
 *
 * Execution function (Rule 10.1) - performs database queries
 *
 * @param pluginId - Plugin to build context for
 * @param db - Database client (optional, for testing)
 * @returns Resolution context with all data sources
 */
export async function buildResolutionContext(
  pluginId: string,
  db = getDb(),
): Promise<ResolutionContext> {
  // Fetch plugin configuration (self)
  const configRows = db
    .select()
    .from(pluginConfigs)
    .where(eq(pluginConfigs.pluginId, pluginId))
    .all();

  const selfConfig: Record<string, string> = {};
  for (const row of configRows) {
    selfConfig[row.key] = row.value;
  }

  // Fetch secrets (encrypted values should be decrypted by caller)
  const secretRows = db.select().from(secrets).where(eq(secrets.pluginId, pluginId)).all();

  const secretsMap: Record<string, string> = {};
  for (const row of secretRows) {
    // Note: In Phase 0, we're storing plaintext for testing
    // Phase 0.5 will add actual encryption/decryption
    secretsMap[row.name] = row.encryptedValue;
  }

  // Fetch all capabilities (for capability variables)
  const capabilityRows = db.select().from(capabilities).all();

  const capabilitiesMap: Record<string, Record<string, unknown>> = {};
  for (const row of capabilityRows) {
    // Parse JSON data if it's a string
    const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    capabilitiesMap[row.capabilityName] = data as Record<string, unknown>;
  }

  // Fetch system configuration (for $system: variables)
  const systemConfigRows = db.select().from(systemConfig).all();

  const systemConfigMap: Record<string, string> = {};
  for (const row of systemConfigRows) {
    systemConfigMap[row.key] = row.value;
  }

  return {
    pluginId,
    selfConfig,
    systemConfig: systemConfigMap,
    secrets: secretsMap,
    capabilities: capabilitiesMap,
  };
}

/**
 * Build resolution context from explicit data (for testing)
 *
 * Policy function - no database access
 *
 * @param pluginId - Plugin ID
 * @param data - Explicit data sources
 * @returns Resolution context
 */
export function buildContextFromData(
  pluginId: string,
  data: {
    selfConfig?: Record<string, string>;
    systemConfig?: Record<string, string>;
    secrets?: Record<string, string>;
    capabilities?: Record<string, Record<string, unknown>>;
  } = {},
): ResolutionContext {
  return {
    pluginId,
    selfConfig: data.selfConfig ?? {},
    systemConfig: data.systemConfig ?? {},
    secrets: data.secrets ?? {},
    capabilities: data.capabilities ?? {},
  };
}
