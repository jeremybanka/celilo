/**
 * Capability Function Loader
 *
 * Loads capability function modules from provider modules and builds
 * callable interfaces for injection into hook contexts.
 *
 * When a module declares `requires.capabilities: [{ name: dns_registrar }]`,
 * this loader finds the provider module (namecheap), loads its function module
 * (scripts/register-host.ts), and builds the interface using the provider's
 * config and secrets.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicWeb, wrapWithLogging } from '@conductor/capabilities';
import type { HookLogger, RouteOps } from '@conductor/capabilities';
import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import {
  capabilities,
  machines,
  moduleConfigs,
  moduleInfrastructure,
  modules,
  secrets,
  webRoutes,
} from '../db/schema';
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
  dns_registrar: {
    script: 'scripts/register-host.ts',
    factory: 'default',
  },
  firewall: {
    script: 'scripts/firewall-functions.ts',
    factory: 'createFirewall',
  },
  // public_web: handled via framework implementation (createPublicWeb from @conductor/capabilities)
  idp: {
    script: 'scripts/idp-functions.ts',
    factory: 'createIdp',
  },
};

/**
 * Load capability function interfaces for a consuming module
 *
 * Finds all required capabilities, loads their function modules from
 * provider modules, and returns a map of capability name → callable interface.
 *
 * The consuming module's ID is captured into the public_web factory so the
 * Phase 5 API surface (no per-call moduleId) knows whose routes to
 * register/unregister.
 *
 * The hook's logger is captured by the framework's auto-logging wrapper
 * (HOOK_API_V2 Phase 6 / D6) so every capability method call produces
 * `→ <cap>.<method>` / `✓` / `✗` markers without per-call boilerplate
 * inside the hook script.
 *
 * @param consumingModuleId - The consuming module's ID
 * @param db - Database connection
 * @param logger - Hook logger captured by the auto-logging wrapper
 * @returns Map of capability name to function interface
 */
export async function loadCapabilityFunctions(
  consumingModuleId: string,
  db: DbClient,
  logger: HookLogger,
): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};

  const masterKey = await getOrCreateMasterKey();

  // Load all available capability functions (not just required ones).
  // This allows modules to optionally consume capabilities at runtime
  // (e.g., caddy uses dns_registrar if available, falls back if not).
  const verbose = process.env.CONDUCTOR_DEBUG === '1';
  const debugLog = verbose
    ? (msg: string) => process.stderr.write(`[capability-loader] ${msg}\n`)
    : (_msg: string) => {};
  debugLog(
    `Loading capabilities. Registry has: public_web (framework), ${Object.keys(CAPABILITY_MODULE_MAP).join(', ')}`,
  );

  // Handle public_web via framework implementation (no dynamic import needed)
  const publicWebProviders = db
    .select()
    .from(capabilities)
    .where(eq(capabilities.capabilityName, 'public_web'))
    .all();

  if (publicWebProviders.length > 0) {
    const provider = publicWebProviders[0];
    debugLog(`public_web: found provider module ${provider.moduleId}`);
    const providerConfig = await loadModuleConfig(provider.moduleId, db);
    const providerSecrets = await loadModuleSecrets(provider.moduleId, masterKey, db);
    const routeOps = buildRouteOps(db);

    // Inject machine IP if module is deployed to a machine (not in moduleConfigs table)
    if (!providerConfig.container_ip) {
      const infra = db
        .select()
        .from(moduleInfrastructure)
        .where(eq(moduleInfrastructure.moduleId, provider.moduleId))
        .get();
      if (infra?.machineId) {
        const machine = db.select().from(machines).where(eq(machines.id, infra.machineId)).get();
        if (machine) {
          providerConfig.container_ip = machine.ipAddress;
          debugLog(`public_web: injected container_ip=${machine.ipAddress} from machine`);
        }
      }
    }

    try {
      // createPublicWeb internally applies wrapWithLogging using the
      // logger we pass in here, so the consumer doesn't need to wrap
      // anything at this layer.
      result.public_web = createPublicWeb({
        moduleId: consumingModuleId,
        logger,
        config: providerConfig,
        secrets: providerSecrets,
        routeOps,
      });
      debugLog(`public_web: loaded via framework implementation for ${consumingModuleId}`);
    } catch (error) {
      debugLog(
        `public_web: FAILED to load: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  } else {
    debugLog('public_web: not registered in DB, skipping');
  }

  for (const [capName, moduleInfo] of Object.entries(CAPABILITY_MODULE_MAP)) {
    // Check if this capability is registered (a provider module is deployed)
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
        // Wrap with auto-logging at the loader site (HOOK_API_V2 D6).
        // Once these factories migrate to defineCapabilityFunction in
        // Phase 8, the wrap-on-load step becomes redundant — that
        // helper does its own wrapping internally.
        result[capName] = wrapWithLogging(firewallInterface as object, logger, capName);
      }
      continue;
    }

    const capability = allProviders[0];
    debugLog(`${capName}: found provider module ${capability.moduleId}`);

    const providerModule = db
      .select()
      .from(modules)
      .where(eq(modules.id, capability.moduleId))
      .get();

    if (!providerModule) {
      debugLog(` ${capName}: provider module record not found, skipping`);
      continue;
    }

    // Check that the function module exists
    const modulePath = join(providerModule.sourcePath, moduleInfo.script);
    if (!existsSync(modulePath)) {
      debugLog(` ${capName}: module not found at ${modulePath}`);
      continue;
    }
    debugLog(`${capName}: module found at ${modulePath}`);

    // Load provider's config and secrets to initialize the capability
    const providerConfig = await loadModuleConfig(capability.moduleId, db);
    const providerSecrets = await loadModuleSecrets(capability.moduleId, masterKey, db);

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
        // Wrap with auto-logging at the loader site (HOOK_API_V2 D6).
        // Module-side factories don't yet take a logger parameter; once
        // they migrate to defineCapabilityFunction in Phase 8 the
        // wrap-on-load becomes redundant (that helper wraps internally).
        result[capName] = wrapWithLogging(capabilityInterface as object, logger, capName);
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
  if (capabilityName === 'dns_registrar') {
    // dns_registrar wraps the register-host hook into a callable interface.
    // Consuming modules call: context.capabilities.dns_registrar.registerHost({ host, ip })
    return {
      registerHost: async (opts: { host: string; ip?: string }) => {
        const context = {
          host: opts.host,
          ip: opts.ip,
          config,
          secrets,
          logger: {
            info: (msg: string) => process.stderr.write(`[dns_registrar] ${msg}\n`),
            warn: (msg: string) => process.stderr.write(`[dns_registrar] WARN: ${msg}\n`),
            error: (msg: string) => process.stderr.write(`[dns_registrar] ERROR: ${msg}\n`),
            success: (msg: string) => process.stderr.write(`[dns_registrar] ${msg}\n`),
          },
          debug: false,
          screenshotDir: '',
          capabilities: {},
        };
        return factory(context);
      },
    };
  }

  if (capabilityName === 'firewall') {
    // Firewall capability can be provided by different modules.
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
      });
    }

    return null;
  }

  // Generic fallback: pass config and secrets
  return factory({ config, secrets });
}

/**
 * Load all config values for a module
 */
async function loadModuleConfig(moduleId: string, db: DbClient): Promise<Record<string, unknown>> {
  const configs = db.select().from(moduleConfigs).where(eq(moduleConfigs.moduleId, moduleId)).all();

  const result: Record<string, unknown> = {};
  for (const c of configs) {
    result[c.key] = c.valueJson ? JSON.parse(c.valueJson) : c.value;
  }
  return result;
}

/**
 * Load and decrypt all secrets for a module
 */
async function loadModuleSecrets(
  moduleId: string,
  masterKey: Buffer,
  db: DbClient,
): Promise<Record<string, string>> {
  const secretRecords = db.select().from(secrets).where(eq(secrets.moduleId, moduleId)).all();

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
 * downstream provider (the one closest to the requesting module).
 */
async function buildFirewallChain(
  allProviders: Array<{
    id: number;
    moduleId: string;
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
  const leafModule = db.select().from(modules).where(eq(modules.id, hasExternal.moduleId)).get();
  if (!leafModule) return null;

  const leafModulePath = join(leafModule.sourcePath, moduleInfo.script);
  if (!existsSync(leafModulePath)) {
    debugLog(`firewall chain: leaf module not found at ${leafModulePath}`);
    return null;
  }

  const leafConfig = await loadModuleConfig(hasExternal.moduleId, db);
  const leafSecrets = await loadModuleSecrets(hasExternal.moduleId, masterKey, db);
  const leafMod = await import(leafModulePath);
  const leafFactory = leafMod[moduleInfo.factory];

  if (typeof leafFactory !== 'function') return null;

  const leafFirewall = buildCapabilityInterface('firewall', leafFactory, leafConfig, leafSecrets);
  debugLog(`firewall chain: built leaf (external) from ${hasExternal.moduleId}`);

  // Build downstream providers, wiring each to the upstream
  const downstream = allProviders.filter((p) => p.moduleId !== hasExternal.moduleId);

  if (downstream.length === 0) {
    return leafFirewall;
  }

  let currentUpstream = leafFirewall;

  for (const provider of downstream) {
    const provModule = db.select().from(modules).where(eq(modules.id, provider.moduleId)).get();
    if (!provModule) continue;

    const provModulePath = join(provModule.sourcePath, moduleInfo.script);
    if (!existsSync(provModulePath)) continue;

    const provConfig = await loadModuleConfig(provider.moduleId, db);
    const provMod = await import(provModulePath);
    const provFactory = provMod[moduleInfo.factory];

    if (typeof provFactory !== 'function') continue;

    // iptables factory takes (config, upstreamFirewall)
    const firewallIp = provConfig.firewall_ip as string;
    const natIp = provConfig.nat_ip as string;

    if (!firewallIp || !natIp) continue;

    // Apply rules by default. Set CONDUCTOR_FIREWALL_DRY_RUN=1 to preview without applying.
    const dryRun = process.env.CONDUCTOR_FIREWALL_DRY_RUN === '1';
    const downstreamFirewall = provFactory({ firewallIp, natIp, dryRun }, currentUpstream);

    debugLog(`firewall chain: wired ${provider.moduleId} → ${hasExternal.moduleId}`);
    currentUpstream = downstreamFirewall;
  }

  return currentUpstream;
}

/**
 * Build RouteOps for the public_web capability implementation.
 * Wraps database operations so the capability never touches the DB directly.
 */
function buildRouteOps(db: DbClient): RouteOps {
  return {
    getRoutes(moduleId: string) {
      return db.select().from(webRoutes).where(eq(webRoutes.moduleId, moduleId)).all();
    },
    getAllRoutes() {
      return db.select().from(webRoutes).all();
    },
    upsertRoute(route) {
      // Delete existing route for this path + module, then insert
      db.delete(webRoutes)
        .where(and(eq(webRoutes.path, route.path), eq(webRoutes.moduleId, route.moduleId)))
        .run();
      db.insert(webRoutes)
        .values({
          slug: route.slug,
          moduleId: route.moduleId,
          type: route.type,
          path: route.path,
          targetHost: route.targetHost ?? null,
          targetPort: route.targetPort ?? null,
          subdomain: route.subdomain ?? null,
          websocket: route.websocket ?? false,
          contentHash: route.contentHash ?? null,
        })
        .run();
    },
    deleteRoute(moduleId: string, path: string) {
      db.delete(webRoutes)
        .where(and(eq(webRoutes.moduleId, moduleId), eq(webRoutes.path, path)))
        .run();
    },
    deleteRoutesBySlug(slug: string) {
      db.delete(webRoutes).where(eq(webRoutes.slug, slug)).run();
    },
    deleteRoutesByModule(moduleId: string) {
      db.delete(webRoutes).where(eq(webRoutes.moduleId, moduleId)).run();
    },
  };
}
