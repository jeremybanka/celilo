import { eq } from 'drizzle-orm';
import { getWellKnownCapability, isWellKnown } from '../capabilities/well-known';
import { getDb } from '../db/client';
import type { DbClient } from '../db/client';
import {
  capabilities,
  machines,
  moduleConfigs,
  moduleInfrastructure,
  modules,
  secrets,
  systemConfig,
  systemSecrets,
} from '../db/schema';
import { allocateResources, getAllocation } from '../ipam/allocator';
import type { ModuleManifest } from '../manifest/schema';
import { decryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import { upsertModuleConfig } from '../services/module-config';
import { resolveComputedFields } from './computed/evaluate';
import { containsComputedMarker } from './computed/marker';
import { buildProviderLookup } from './computed/provider-lookup';
import { applyDeclarativeDerivations } from './declarative-derivation';
import { applyIndex, parsePath } from './parser';
import type { ResolutionContext } from './types';

/**
 * Strip CIDR notation from IP address
 * Policy function - pure string manipulation
 *
 * @param ipWithCidr - IP address with optional CIDR (e.g., "10.0.10.10/24")
 * @returns IP address without CIDR (e.g., "10.0.10.10")
 */
function stripCidr(ipWithCidr: string): string {
  const slashIndex = ipWithCidr.indexOf('/');
  if (slashIndex === -1) {
    return ipWithCidr;
  }
  return ipWithCidr.slice(0, slashIndex);
}

/**
 * Auto-assign hostname and zone from well-known capabilities
 * Policy function - derives values from capability registry
 *
 * Zero-config systems
 * If module provides a well-known capability, auto-assign:
 * - hostname from canonical_hostname
 * - zone from required_zone
 *
 * Only assigns if not already set (explicit config wins)
 *
 * @param manifest - Module manifest
 * @param selfConfig - Current module configuration
 * @param db - Database client for hostname conflict detection
 * @returns Object with assigned hostname and zone (if any)
 * @throws Error if hostname conflict or zone enforcement fails
 */
async function autoAssignFromWellKnown(
  manifest: ModuleManifest,
  selfConfig: Record<string, string>,
  _moduleId: string,
  _db: DbClient,
): Promise<{ hostname?: string; zone?: string }> {
  const providedCapabilities = manifest.provides?.capabilities ?? [];
  const result: { hostname?: string; zone?: string } = {};

  // Find first well-known capability (priority order)
  // Note: Capability uniqueness and zone enforcement are validated at import time
  for (const capability of providedCapabilities) {
    if (!isWellKnown(capability.name)) {
      continue;
    }

    const wellKnown = getWellKnownCapability(capability.name);

    // Determine current zone (from config or manifest)
    const currentZone = selfConfig.zone || manifest.requires?.machine?.zone;

    // Auto-assign hostname if not already set
    if (!selfConfig.hostname) {
      result.hostname = wellKnown.canonical_hostname;
    }

    // Auto-assign zone if not already set (in config or manifest)
    if (!currentZone) {
      result.zone = wellKnown.required_zone;
    }

    // Only process first well-known capability (deterministic)
    break;
  }

  return result;
}

/**
 * Determine if module needs IPAM auto-allocation
 * Policy function - checks manifest and config
 *
 * A module needs IPAM if:
 * 1. It declares vmid and target_ip variables (container-based), AND
 * 2. These values are not already set in module config
 *
 * @param manifest - Module manifest
 * @param selfConfig - Current module configuration
 * @returns true if IPAM allocation needed
 */
function needsIpamAllocation(
  manifest: ModuleManifest,
  selfConfig: Record<string, string>,
): boolean {
  const variables = manifest.variables?.owns ?? [];

  const hasVmid = variables.some((v) => v.name === 'vmid');
  const hasTargetIp = variables.some((v) => v.name === 'target_ip');

  // Module must declare both vmid and target_ip to be container-based
  if (!hasVmid || !hasTargetIp) {
    return false;
  }

  // Check if already allocated (both must be present)
  const vmidSet = selfConfig.vmid !== undefined && selfConfig.vmid !== '';
  const ipSet = selfConfig.target_ip !== undefined && selfConfig.target_ip !== '';

  // Need allocation if either is missing
  return !vmidSet || !ipSet;
}

/**
 * Determine network zone for module
 * Policy function - extracts zone from manifest or config
 *
 * Zone determination priority:
 * 1. Explicit zone in module config (user override)
 * 2. VM resources zone in manifest
 * 3. Default to 'dmz'
 *
 * @param manifest - Module manifest
 * @param selfConfig - Current module configuration
 * @returns Network zone ('dmz', 'app', 'secure', or 'internal')
 */
function determineModuleZone(
  manifest: ModuleManifest,
  selfConfig: Record<string, string>,
): 'dmz' | 'app' | 'secure' | 'internal' {
  // Priority 1: Explicit zone in config
  if (selfConfig.zone) {
    const zone = selfConfig.zone;
    if (zone === 'dmz' || zone === 'app' || zone === 'secure' || zone === 'internal') {
      return zone;
    }
  }

  // Priority 2: VM resources zone in manifest
  const vmZone = manifest.requires?.machine?.zone;
  if (vmZone === 'dmz' || vmZone === 'app' || vmZone === 'secure' || vmZone === 'internal') {
    return vmZone;
  }

  // Default: dmz (public-facing services)
  return 'dmz';
}

/**
 * Auto-derive inventory variables from module configuration
 * Policy function - derives values from existing config
 *
 * These variables are automatically available in Ansible templates:
 * - inventory.hostname: Derived from hostname variable
 * - inventory.ansible_host: Derived from target_ip (strips CIDR) or vps_ip
 * - inventory.ansible_user: Defaults to "root"
 * - inventory.groups: Derived from module ID
 *
 * @param moduleId - Module ID
 * @param selfConfig - Module configuration
 * @returns Additional derived variables to merge into selfConfig
 */
function autoDeriveInventoryVariables(
  moduleId: string,
  selfConfig: Record<string, string>,
): Record<string, string> {
  const derived: Record<string, string> = {};

  // Auto-derive hostname from hostname variable
  if (selfConfig.hostname) {
    derived['inventory.hostname'] = selfConfig.hostname;
  }

  // Auto-derive ansible_host from target_ip (strips CIDR) or vps_ip
  if (selfConfig.target_ip) {
    derived['inventory.ansible_host'] = stripCidr(selfConfig.target_ip);
  } else if (selfConfig.vps_ip) {
    // VPS-based modules use vps_ip directly (no CIDR to strip)
    derived['inventory.ansible_host'] = selfConfig.vps_ip;
  }

  // Auto-derive ansible_user (default: root)
  // Can be overridden by module config
  if (!selfConfig['inventory.ansible_user']) {
    derived['inventory.ansible_user'] = 'root';
  }

  // Auto-derive groups from module ID
  // Format: module ID becomes the primary group
  derived['inventory.groups'] = moduleId;

  return derived;
}

/**
 * Recursively resolve "$self:key" and "$infra:<name>.<field>" strings in a
 * capability data object using the provider module's actual config values and
 * its deployed systems. `$self:` supports the optional `[N]` array-index suffix
 * (e.g. `$self:domains[0]`). `$infra:` references a provider's deployed system
 * by name (the replacement for the old `$self:target_ip` — see
 * v2/MODULE_SYSTEMS_ADDRESSING.md). Non-string values and strings that don't
 * start with one of those prefixes are returned unchanged.
 */
function resolveSelfRefsInObject(
  obj: Record<string, unknown>,
  providerConfig: Record<string, unknown>,
  providerSystems: Record<string, import('./types').InfraSystemFields> = {},
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string' && value.startsWith('$self:')) {
      const { name, index } = parsePath(value.slice(6));
      const resolved = applyIndex(providerConfig[name], index);
      result[key] = resolved !== undefined ? resolved : value;
    } else if (typeof value === 'string' && value.startsWith('$infra:')) {
      const path = value.slice('$infra:'.length);
      const dot = path.indexOf('.');
      const sysName = dot === -1 ? path : path.slice(0, dot);
      const field = dot === -1 ? '' : path.slice(dot + 1);
      const sys = providerSystems[sysName] as unknown as Record<string, unknown> | undefined;
      const resolved = sys ? sys[field] : undefined;
      result[key] = resolved !== undefined && resolved !== '' ? resolved : value;
    } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = resolveSelfRefsInObject(
        value as Record<string, unknown>,
        providerConfig,
        providerSystems,
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Build resolution context for a module
 *
 * Execution function (Rule 10.1) - performs database queries
 *
 * @param moduleId - Module to build context for
 * @param db - Database client (optional, for testing)
 * @returns Resolution context with all data sources
 */
export async function buildResolutionContext(
  moduleId: string,
  db = getDb(),
): Promise<ResolutionContext> {
  // Fetch module manifest for VM resources
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();

  // Fetch module configuration (self)
  const configRows = db
    .select()
    .from(moduleConfigs)
    .where(eq(moduleConfigs.moduleId, moduleId))
    .all();

  const selfConfig: Record<string, string> = {};
  for (const row of configRows) {
    // Template variables substitute as strings (the YAML/HCL files
    // this map drives expect string replacements). `value` is already
    // the human-readable string form populated alongside valueJson;
    // safe to use directly here. The typed path (numbers, booleans
    // as their JS types) is parseStoredConfigValue, used by hook
    // contexts.
    selfConfig[row.key] = row.value;
  }

  // Well-known capability auto-assignment
  // Auto-assign hostname and zone if module provides well-known capability
  if (module?.manifestData) {
    const manifest = module.manifestData as ModuleManifest;
    const assigned = await autoAssignFromWellKnown(manifest, selfConfig, moduleId, db);

    // Store assigned values in module config
    if (assigned.hostname) {
      upsertModuleConfig(db, moduleId, 'hostname', assigned.hostname);
      selfConfig.hostname = assigned.hostname;
    }

    if (assigned.zone) {
      upsertModuleConfig(db, moduleId, 'zone', assigned.zone);
      selfConfig.zone = assigned.zone;
    }
  }

  // Variable defaults
  // Auto-apply default values from variable declarations if not already configured
  if (module?.manifestData) {
    const manifest = module.manifestData as ModuleManifest;
    const variables = manifest.variables?.owns ?? [];

    for (const variable of variables) {
      // Only apply if variable has a default and config doesn't already have it.
      // Pass the typed manifest default directly so valueJson preserves the
      // declared shape — e.g. `default: 2222` (YAML int) round-trips as
      // `number` not the string "2222". This is the root of Defect 1.
      if (variable.default !== undefined && !selfConfig[variable.name]) {
        upsertModuleConfig(
          db,
          moduleId,
          variable.name,
          variable.default as string | number | boolean | unknown[] | Record<string, unknown>,
        );
        selfConfig[variable.name] = String(variable.default);
      }
    }
  }

  // VM resource defaults
  // Auto-apply VM resource defaults from manifest if not already configured
  if (module?.manifestData) {
    const manifest = module.manifestData as ModuleManifest;
    const machineResources = manifest.requires?.machine;

    if (machineResources) {
      // Map manifest fields to module variable names and apply defaults
      const resourceMappings: Array<{
        manifestKey: keyof typeof machineResources;
        configKey: string;
      }> = [
        { manifestKey: 'cpu', configKey: 'cores' }, // manifest.requires.machine.cpu → cores variable
        { manifestKey: 'memory', configKey: 'memory' },
        { manifestKey: 'disk', configKey: 'disk' },
        { manifestKey: 'storage', configKey: 'storage' },
      ];

      for (const { manifestKey, configKey } of resourceMappings) {
        const value = machineResources[manifestKey];

        // Manifest fields are typed (cpu: number, storage: string, etc.).
        // Pass them through unstringified so valueJson preserves the
        // shape — see comment in the variable-defaults block above.
        if (value !== undefined && !selfConfig[configKey]) {
          upsertModuleConfig(
            db,
            moduleId,
            configKey,
            value as string | number | boolean | unknown[] | Record<string, unknown>,
          );
          selfConfig[configKey] = String(value);
        }
      }
    }
  }

  // target_ip / vmid resolution
  // A module that declares vmid+target_ip needs target_ip resolved before
  // templates generate (host_vars ansible_host derives from it). HOW it
  // resolves depends on the selected infrastructure:
  //   - machine pool      → target_ip IS the machine's own IP; NO IPAM, NO
  //                          vmid (there's no container to create). ISS-0008.
  //   - container_service → IPAM auto-allocates a zone IP + vmid.
  // The sibling __ipam path in templates/generator.ts gates the same way
  // (it only fires for proxmox container_service); this block is the IPAM
  // path for modules that declare vmid/target_ip as explicit variables.
  if (module?.manifestData) {
    const manifest = module.manifestData as ModuleManifest;

    if (needsIpamAllocation(manifest, selfConfig)) {
      // Resolve the infrastructure selection so machine deploys never get an
      // IPAM zone IP. If no selection exists yet (a read-path call before
      // generate), fall through to IPAM — generate always selects first.
      const infraSelection = db
        .select()
        .from(moduleInfrastructure)
        .where(eq(moduleInfrastructure.moduleId, moduleId))
        .get();

      if (infraSelection?.infrastructureType === 'machine') {
        if (!infraSelection.machineId) {
          throw new Error(
            `Module '${moduleId}' is assigned to a machine but module_infrastructure.machineId is null`,
          );
        }
        const machineRow = db
          .select()
          .from(machines)
          .where(eq(machines.id, infraSelection.machineId))
          .get();
        if (!machineRow?.ipAddress) {
          throw new Error(
            `Machine '${infraSelection.machineId}' for module '${moduleId}' has no ipAddress`,
          );
        }
        // The machine's own IP — never an IPAM allocation. vmid stays unset.
        upsertModuleConfig(db, moduleId, 'target_ip', machineRow.ipAddress);
        selfConfig.target_ip = machineRow.ipAddress;
      } else {
        const zone = determineModuleZone(manifest, selfConfig);

        // Use transaction to ensure atomicity
        await db.transaction(async (tx) => {
          // Check if allocation already exists in ipAllocations table
          const existing = await getAllocation(moduleId, tx);

          let vmid: number;
          let allocatedIp: string;

          if (existing) {
            // Use existing allocation
            vmid = existing.vmid;
            allocatedIp = existing.containerIp;
          } else {
            // Allocate new resources (persists to ipAllocations)
            const allocation = await allocateResources(moduleId, zone, tx);
            vmid = allocation.vmid;
            allocatedIp = allocation.containerIp;
          }

          // Persist IPAM allocation as typed module config — vmid stays a
          // number, target_ip stays a string. Routes through the shared
          // upsert helper so valueJson preserves the type for hook reads.
          // `tx` shares the BaseSQLiteDatabase interface with `db`, so
          // upsertModuleConfig accepts it (cast for the structural type).
          upsertModuleConfig(tx as unknown as DbClient, moduleId, 'vmid', vmid);
          upsertModuleConfig(tx as unknown as DbClient, moduleId, 'target_ip', allocatedIp);

          // Update selfConfig with allocated values
          selfConfig.vmid = String(vmid);
          selfConfig.target_ip = allocatedIp;
        });
      }
    }
  }

  // Add machine requirements from manifest to selfConfig so templates can
  // reference them via $self:requires.machine.<field>
  if (module?.manifestData) {
    const manifest = module.manifestData as Record<string, unknown>;
    const requires = manifest.requires as Record<string, unknown> | undefined;
    if (requires?.machine) {
      const machineRequires = requires.machine as Record<string, unknown>;
      for (const [key, value] of Object.entries(machineRequires)) {
        selfConfig[`requires.machine.${key}`] = String(value);
      }
    }
  }

  // Fetch secrets (encrypted values should be decrypted by caller)
  const secretRows = db.select().from(secrets).where(eq(secrets.moduleId, moduleId)).all();

  const secretsMap: Record<string, string> = {};
  for (const row of secretRows) {
    secretsMap[row.name] = row.encryptedValue;
  }

  // Fetch all capabilities (for capability variables)
  const capabilityRows = db.select().from(capabilities).all();

  const capabilitiesMap: Record<string, Record<string, unknown>> = {};
  for (const row of capabilityRows) {
    // Parse JSON data if it's a string
    let data: unknown;
    if (typeof row.data === 'string') {
      try {
        data = JSON.parse(row.data);
      } catch (error) {
        throw new Error(
          `Failed to parse capability data for ${row.capabilityName}: ${error instanceof Error ? error.message : 'Invalid JSON'}`,
        );
      }
    } else {
      data = row.data;
    }

    // Lazily resolve $self: references in capability data using the provider
    // module's actual config values. Capability data is stored with unresolved
    // $self: references (e.g. namecheap stores primary_domain: "$self:primary_domain")
    // because the real value isn't known at import time. We resolve them here so
    // consuming modules see the actual values (e.g. "iamtheinternet.org") rather
    // than the raw template strings.
    const providerConfigs = db
      .select()
      .from(moduleConfigs)
      .where(eq(moduleConfigs.moduleId, row.moduleId))
      .all();
    const providerConfigMap: Record<string, unknown> = {};
    for (const c of providerConfigs) {
      providerConfigMap[c.key] = c.valueJson ? JSON.parse(c.valueJson) : c.value;
    }
    // The provider's deployed systems, so capability data can reference
    // `$infra:<name>.ipv4_address` (replacing the old `$self:target_ip`).
    // CIDR uses the default prefix here (capability data reads bare ipv4/host,
    // not cidr); the full systemConfig isn't built yet at this point.
    const { buildInfraSystemsMap } = await import('../services/deployed-systems');
    const providerSystems = buildInfraSystemsMap(row.moduleId, db, {});
    let resolved = resolveSelfRefsInObject(
      data as Record<string, unknown>,
      providerConfigMap,
      providerSystems,
    );

    // Evaluate computed-field markers (v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md
    // D1) in the PROVIDER's context, so consumers — both `$capability:` template
    // refs AND `variables.imports` — see the real value (e.g. domain_list as an
    // array) rather than the raw marker. Only build the provider lookup when a
    // marker is actually present (the common case has none). Best-effort: a
    // single provider's eval failure must not break an unrelated module's
    // context build, so we log and leave the original data on error.
    if (containsComputedMarker(resolved)) {
      try {
        const lookup = await buildProviderLookup(row.moduleId, db);
        resolved = resolveComputedFields(resolved, lookup) as Record<string, unknown>;
      } catch (err) {
        console.error(
          `Failed to evaluate computed fields for capability '${row.capabilityName}' (provider '${row.moduleId}'):`,
          err,
        );
      }
    }

    capabilitiesMap[row.capabilityName] = resolved;
  }

  // Fetch system configuration (for $system: variables)
  const systemConfigRows = db.select().from(systemConfig).all();

  const systemConfigMap: Record<string, string> = {};
  for (const row of systemConfigRows) {
    systemConfigMap[row.key] = row.value;
  }

  // Fetch system secrets (for $system_secret: variables)
  const systemSecretsMap: Record<string, string> = {};
  try {
    const systemSecretRows = db.select().from(systemSecrets).all();

    if (systemSecretRows.length > 0) {
      // Get master key for decryption
      const masterKey = await getOrCreateMasterKey();

      for (const row of systemSecretRows) {
        try {
          const decrypted = decryptSecret(
            {
              encryptedValue: row.encryptedValue,
              iv: row.iv,
              authTag: row.authTag,
            },
            masterKey,
          );
          systemSecretsMap[row.key] = decrypted;
        } catch (err) {
          // Log error but continue with other secrets
          console.error(`Failed to decrypt system secret ${row.key}:`, err);
        }
      }
    }
  } catch (_err) {
    // Table might not exist in test/old databases - that's okay
    // System secrets are optional
  }

  // Record this module's deployed system(s) into module_systems and build the
  // `$infra:<name>.<field>` lookup. The IPAM/machine block above has resolved
  // target_ip/vmid into selfConfig by now, so recording captures the
  // generate-time address (proxmox/machine); DO refreshes its row post-apply.
  // This is what lets `$infra:` resolve in templates at generate time.
  // v2/MODULE_SYSTEMS_ADDRESSING.md.
  let infraSystemsMap: Record<string, import('./types').InfraSystemFields> = {};
  if (module?.manifestData) {
    const manifest = module.manifestData as ModuleManifest;
    const { recordDeployedSystemForModule, buildInfraSystemsMap } = await import(
      '../services/deployed-systems'
    );
    const infraSel = db
      .select()
      .from(moduleInfrastructure)
      .where(eq(moduleInfrastructure.moduleId, moduleId))
      .get();
    await recordDeployedSystemForModule(
      moduleId,
      manifest,
      infraSel
        ? {
            type: infraSel.infrastructureType,
            machineId: infraSel.machineId ?? undefined,
            serviceId: infraSel.serviceId ?? undefined,
          }
        : undefined,
      db,
    );
    infraSystemsMap = buildInfraSystemsMap(moduleId, db, systemConfigMap);
  }

  // Zone-based networking
  // Auto-derive network config from zone (gateway, vlan, subnet, bridge)
  if (module?.manifestData) {
    const manifest = module.manifestData as ModuleManifest;
    const zone = selfConfig.zone || manifest.requires?.machine?.zone;

    // If zone from manifest but not in selfConfig, store it as first-class config
    if (zone && !selfConfig.zone) {
      upsertModuleConfig(db, moduleId, 'zone', zone);
      selfConfig.zone = zone;
    }

    // Only apply for container-based zones (not external/VPS)
    if (zone && zone !== 'external') {
      const networkFields = ['gateway', 'vlan', 'subnet', 'bridge'];

      for (const field of networkFields) {
        // Only apply if not already configured by user
        if (!selfConfig[field]) {
          const systemConfigKey = `network.${zone}.${field}`;
          const value = systemConfigMap[systemConfigKey];

          if (value) {
            // system_config stores everything as strings (no
            // valueJson companion column there — that's a sister
            // type-fidelity gap, tracked separately). Use a
            // try-JSON-parse heuristic at the boundary to recover
            // primitive types: "20" → 20 (vlan tags are numbers),
            // "true" → true, IPs/hostnames fall through to string.
            // Once system_config gets the same treatment as
            // module_configs this coercion becomes redundant.
            const coerced = ((): string | number | boolean => {
              try {
                const parsed = JSON.parse(value);
                if (typeof parsed === 'number' || typeof parsed === 'boolean') return parsed;
              } catch {
                // not JSON — fall through
              }
              return value;
            })();
            upsertModuleConfig(db, moduleId, field, coerced);
            selfConfig[field] = String(coerced);
          }
        }
      }
    }
  }

  // Declarative variable derivation
  // Apply template-based derivations from manifest
  if (module?.manifestData) {
    const manifest = module.manifestData as ModuleManifest;
    const context: ResolutionContext = {
      moduleId,
      selfConfig,
      systemConfig: systemConfigMap,
      systemSecrets: systemSecretsMap,
      secrets: secretsMap,
      capabilities: capabilitiesMap,
      systems: infraSystemsMap,
    };

    // Snapshot values before derivation so we can detect changes
    const preDeriveValues: Record<string, string> = { ...selfConfig };

    // Apply declarative derivations from manifest
    applyDeclarativeDerivations(manifest, context);

    // Persist derived values to database
    // For capability/infrastructure-sourced variables, always update since
    // the upstream value may have changed.
    const rederivableSources = new Set(['capability', 'infrastructure']);
    const declaredVars = manifest.variables?.owns ?? [];

    for (const [key, value] of Object.entries(context.selfConfig)) {
      const decl = declaredVars.find((v) => v.name === key);
      const isNew = preDeriveValues[key] === undefined;
      const isChanged =
        decl?.source && rederivableSources.has(decl.source) && preDeriveValues[key] !== value;

      // Don't persist values that still contain unresolved template
      // variables ($self:, $system:, $capability:). This happens when
      // capability data contains template references that can't be
      // fully resolved in the consuming module's context — e.g.,
      // $capability:dns_registrar.primary_domain resolves to
      // namecheap's capability data "$self:primary_domain", but
      // $self: in that context refers to namecheap, not the consumer.
      // Persisting the raw template would poison the config with an
      // unresolvable string. Keep the user-set value (if any) instead.
      if (
        typeof value === 'string' &&
        (value.includes('$self:') ||
          value.includes('$system:') ||
          value.includes('$capability:') ||
          value.includes('$secret:'))
      ) {
        continue;
      }

      if (isNew || isChanged) {
        upsertModuleConfig(db, moduleId, key, value);
        selfConfig[key] = value;
      }
    }
  }

  // Auto-derive inventory variables
  const derivedVars = autoDeriveInventoryVariables(moduleId, selfConfig);

  // Merge derived variables into selfConfig
  // Explicit config takes precedence over derived values
  const finalSelfConfig = { ...derivedVars, ...selfConfig };

  return {
    moduleId,
    selfConfig: finalSelfConfig,
    systemConfig: systemConfigMap,
    systemSecrets: systemSecretsMap,
    secrets: secretsMap,
    capabilities: capabilitiesMap,
    systems: infraSystemsMap,
  };
}

/**
 * Build resolution context from explicit data (for testing)
 *
 * Policy function - no database access
 *
 * @param moduleId - Module ID
 * @param data - Explicit data sources
 * @returns Resolution context
 */
export function buildContextFromData(
  moduleId: string,
  data: {
    selfConfig?: Record<string, string>;
    systemConfig?: Record<string, string>;
    systemSecrets?: Record<string, string>;
    secrets?: Record<string, string>;
    capabilities?: Record<string, Record<string, unknown>>;
    systems?: Record<string, import('./types').InfraSystemFields>;
  } = {},
): ResolutionContext {
  const selfConfig = data.selfConfig ?? {};

  // Auto-derive inventory variables (same as buildResolutionContext)
  const derivedVars = autoDeriveInventoryVariables(moduleId, selfConfig);

  // Merge derived variables into selfConfig
  // Explicit config takes precedence over derived values
  const finalSelfConfig = { ...derivedVars, ...selfConfig };

  return {
    moduleId,
    selfConfig: finalSelfConfig,
    systemConfig: data.systemConfig ?? {},
    systemSecrets: data.systemSecrets ?? {},
    secrets: data.secrets ?? {},
    capabilities: data.capabilities ?? {},
    systems: data.systems ?? {},
  };
}
