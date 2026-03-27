/**
 * Capability Function Loader
 *
 * Loads capability function modules from provider plugins and builds
 * callable interfaces for injection into hook contexts.
 *
 * When a plugin declares `requires.capabilities: [{ name: email_reader }]`,
 * this loader finds the provider plugin (gmail), loads its function module
 * (scripts/email-reader.ts), and builds the interface using the provider's
 * config and secrets.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { capabilities, pluginConfigs, plugins, secrets } from '../db/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';

/**
 * Mapping of capability names to their function module entry points.
 * The module must export a factory function that creates the capability interface.
 *
 * Convention: capability function modules live at scripts/<capability-name>.ts
 * and export a `create<CapabilityName>` factory function.
 */
const CAPABILITY_MODULE_MAP: Record<string, { script: string; factory: string }> = {
  email_reader: {
    script: 'scripts/email-reader.ts',
    factory: 'createEmailReader',
  },
  firewall: {
    script: 'scripts/firewall-functions.ts',
    factory: 'createFirewall',
  },
};

/**
 * Load capability function interfaces for a consuming plugin
 *
 * Finds all required capabilities, loads their function modules from
 * provider plugins, and returns a map of capability name → callable interface.
 *
 * @param pluginId - The consuming plugin's ID
 * @param db - Database connection
 * @returns Map of capability name to function interface
 */
export async function loadCapabilityFunctions(
  _pluginId: string,
  db: DbClient,
): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};

  const masterKey = await getOrCreateMasterKey();

  // Load all available capability functions (not just required ones).
  // This allows plugins to optionally consume capabilities at runtime
  // (e.g., namecheap uses email_reader if available, falls back if not).
  const verbose = process.env.CONDUCTOR_DEBUG === '1';
  const debugLog = verbose
    ? (msg: string) => process.stderr.write(`[capability-loader] ${msg}\n`)
    : (_msg: string) => {};
  debugLog(`Loading capabilities. Registry has: ${Object.keys(CAPABILITY_MODULE_MAP).join(', ')}`);

  for (const [capName, moduleInfo] of Object.entries(CAPABILITY_MODULE_MAP)) {
    // Check if this capability is registered (a provider plugin is deployed)
    // For zone-scoped capabilities (like firewall), there may be multiple providers
    const allProviders = db
      .select()
      .from(capabilities)
      .where(eq(capabilities.capabilityName, capName))
      .all();

    if (allProviders.length === 0) {
      debugLog(` ${capName}: not registered in DB, skipping`);
      continue;
    }

    // For firewall: build the chain by loading upstream providers first
    if (capName === 'firewall' && allProviders.length > 1) {
      const firewallInterface = await buildFirewallChain(
        allProviders,
        moduleInfo,
        masterKey,
        db,
        debugLog,
      );
      if (firewallInterface) {
        result[capName] = firewallInterface;
      }
      continue;
    }

    const capability = allProviders[0];
    debugLog(`${capName}: found provider plugin ${capability.pluginId}`);

    const providerPlugin = db
      .select()
      .from(plugins)
      .where(eq(plugins.id, capability.pluginId))
      .get();

    if (!providerPlugin) {
      debugLog(` ${capName}: provider plugin record not found, skipping`);
      continue;
    }

    // Check that the function module exists
    const modulePath = join(providerPlugin.sourcePath, moduleInfo.script);
    if (!existsSync(modulePath)) {
      debugLog(` ${capName}: module not found at ${modulePath}`);
      continue;
    }
    debugLog(`${capName}: module found at ${modulePath}`);

    // Load provider's config and secrets to initialize the capability
    const providerConfig = await loadPluginConfig(capability.pluginId, db);
    const providerSecrets = await loadPluginSecrets(capability.pluginId, masterKey, db);

    try {
      // Dynamically import the capability module
      const mod = await import(modulePath);
      const factory = mod[moduleInfo.factory];

      if (typeof factory !== 'function') {
        debugLog(`${capName}: module does not export ${moduleInfo.factory}`);
        continue;
      }

      // Build credentials object based on capability type
      const capabilityInterface = buildCapabilityInterface(
        capName,
        factory,
        providerConfig,
        providerSecrets,
      );

      if (capabilityInterface) {
        result[capName] = capabilityInterface;
      }
    } catch (error) {
      debugLog(
        `${capName}: FAILED to load: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return result;
}

/**
 * Build a capability interface by calling the factory with appropriate credentials
 */
function buildCapabilityInterface(
  capabilityName: string,
  factory: (...args: unknown[]) => unknown,
  config: Record<string, unknown>,
  secrets: Record<string, string>,
): unknown {
  if (capabilityName === 'email_reader') {
    // email_reader factory expects: { clientId, clientSecret, refreshToken }
    const clientId = config.client_id as string;
    const clientSecret = secrets.client_secret;
    const refreshToken = secrets.refresh_token;

    if (!clientId || !clientSecret || !refreshToken) {
      return null;
    }

    return factory({ clientId, clientSecret, refreshToken });
  }

  if (capabilityName === 'firewall') {
    // Firewall capability can be provided by different plugins.
    // Detect which one based on available config keys.

    // greenwave: uses router REST API credentials
    if (config.router_ip && secrets.router_username && secrets.router_password) {
      return factory({
        routerIp: config.router_ip,
        routerUsername: secrets.router_username,
        routerPassword: secrets.router_password,
      });
    }

    // iptables: uses SSH access + NAT config + optional upstream firewall
    if (config.firewall_ip && config.nat_ip) {
      return factory({
        firewallIp: config.firewall_ip as string,
        natIp: config.nat_ip as string,
        upstreamZone: (config.upstream_zone as string) || 'internal',
      });
    }

    return null;
  }

  // Generic fallback: pass config and secrets
  return factory({ config, secrets });
}

/**
 * Load all config values for a plugin
 */
async function loadPluginConfig(pluginId: string, db: DbClient): Promise<Record<string, unknown>> {
  const configs = db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, pluginId)).all();

  const result: Record<string, unknown> = {};
  for (const c of configs) {
    result[c.key] = c.valueJson ? JSON.parse(c.valueJson) : c.value;
  }
  return result;
}

/**
 * Load and decrypt all secrets for a plugin
 */
async function loadPluginSecrets(
  pluginId: string,
  masterKey: Buffer,
  db: DbClient,
): Promise<Record<string, string>> {
  const secretRecords = db.select().from(secrets).where(eq(secrets.pluginId, pluginId)).all();

  const result: Record<string, string> = {};
  for (const s of secretRecords) {
    result[s.name] = decryptSecret(
      { encryptedValue: s.encryptedValue, iv: s.iv, authTag: s.authTag },
      masterKey,
    );
  }
  return result;
}

/**
 * Build a firewall capability chain from multiple providers.
 *
 * Finds the provider with has_external (leaf), then wires upstream providers
 * to delegate through it. Returns the firewall interface for the most
 * downstream provider (the one closest to the requesting plugin).
 */
async function buildFirewallChain(
  allProviders: Array<{
    id: number;
    pluginId: string;
    capabilityName: string;
    data: Record<string, unknown>;
    zones: string[] | null;
  }>,
  moduleInfo: { script: string; factory: string },
  masterKey: Buffer,
  db: DbClient,
  debugLog: (msg: string) => void,
): Promise<unknown> {
  // Find the provider with has_external (the leaf — has direct internet access)
  const hasExternal = allProviders.find((p) => {
    const data = (typeof p.data === 'string' ? JSON.parse(p.data) : p.data) as Record<
      string,
      unknown
    >;
    return data.has_external === true;
  });

  if (!hasExternal) {
    debugLog('firewall chain: no provider with external interface found');
    return null;
  }

  // Build the leaf (external) firewall first
  const leafPlugin = db.select().from(plugins).where(eq(plugins.id, hasExternal.pluginId)).get();
  if (!leafPlugin) return null;

  const leafModulePath = join(leafPlugin.sourcePath, moduleInfo.script);
  if (!existsSync(leafModulePath)) {
    debugLog(`firewall chain: leaf module not found at ${leafModulePath}`);
    return null;
  }

  const leafConfig = await loadPluginConfig(hasExternal.pluginId, db);
  const leafSecrets = await loadPluginSecrets(hasExternal.pluginId, masterKey, db);
  const leafMod = await import(leafModulePath);
  const leafFactory = leafMod[moduleInfo.factory];

  if (typeof leafFactory !== 'function') return null;

  const leafFirewall = buildCapabilityInterface('firewall', leafFactory, leafConfig, leafSecrets);
  debugLog(`firewall chain: built leaf (external) from ${hasExternal.pluginId}`);

  // Build downstream providers, wiring each to the upstream
  const downstream = allProviders.filter((p) => p.pluginId !== hasExternal.pluginId);

  if (downstream.length === 0) {
    return leafFirewall;
  }

  let currentUpstream = leafFirewall;

  for (const provider of downstream) {
    const provPlugin = db.select().from(plugins).where(eq(plugins.id, provider.pluginId)).get();
    if (!provPlugin) continue;

    const provModulePath = join(provPlugin.sourcePath, moduleInfo.script);
    if (!existsSync(provModulePath)) continue;

    const provConfig = await loadPluginConfig(provider.pluginId, db);
    const provMod = await import(provModulePath);
    const provFactory = provMod[moduleInfo.factory];

    if (typeof provFactory !== 'function') continue;

    // iptables factory takes (config, upstreamFirewall)
    const firewallIp = provConfig.firewall_ip as string;
    const natIp = provConfig.nat_ip as string;
    const upstreamZone = (provConfig.upstream_zone as string) || 'internal';

    if (!firewallIp || !natIp) continue;

    // Default to dry-run mode for safety. Set CONDUCTOR_FIREWALL_APPLY=1 to actually apply rules.
    const dryRun = process.env.CONDUCTOR_FIREWALL_APPLY !== '1';
    const downstreamFirewall = provFactory(
      { firewallIp, natIp, upstreamZone, dryRun },
      currentUpstream,
    );

    debugLog(`firewall chain: wired ${provider.pluginId} → ${hasExternal.pluginId}`);
    currentUpstream = downstreamFirewall;
  }

  return currentUpstream;
}
