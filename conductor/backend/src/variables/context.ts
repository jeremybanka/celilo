import { eq } from 'drizzle-orm';
import { getDb } from '../db/client';
import { capabilities, pluginConfigs, secrets } from '../db/schema';
import type { ResolutionContext } from './types';

/**
 * Default system configuration
 * Phase 0: Hardcoded values
 * Phase 1+: Load from database or environment
 */
const DEFAULT_SYSTEM_CONFIG: Record<string, string> = {
  'management.ip': '192.168.0.10',
  'management.hostname': 'conductor',
  'network.domain': 'homelab.local',
  'network.dns_servers': '1.1.1.1,8.8.8.8',
};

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

  return {
    pluginId,
    selfConfig,
    systemConfig: { ...DEFAULT_SYSTEM_CONFIG },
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
    systemConfig: { ...DEFAULT_SYSTEM_CONFIG, ...data.systemConfig },
    secrets: data.secrets ?? {},
    capabilities: data.capabilities ?? {},
  };
}
