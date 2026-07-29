import { sql } from 'drizzle-orm';
import {
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/**
 * Module lifecycle states
 * IMPORTED, VALIDATED, CONFIGURED, GENERATING, ERROR, DEPLOYING, INSTALLED, VERIFIED, UNINSTALLING
 */
export type ModuleState =
  | 'IMPORTED'
  | 'VALIDATED'
  | 'CONFIGURED'
  | 'GENERATING'
  | 'DEPLOYING'
  | 'INSTALLED'
  | 'VERIFIED'
  | 'ERROR'
  | 'UNINSTALLING';

/**
 * Modules table - stores module metadata and manifest data
 */
export const modules = sqliteTable('modules', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  version: text('version').notNull(),
  description: text('description'),
  state: text('state').$type<ModuleState>().notNull().default('IMPORTED'),
  manifestData: text('manifest_data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  sourcePath: text('source_path').notNull(),
  importedAt: integer('imported_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  errorMessage: text('error_message'),
});

/**
 * Module configuration - user-provided key-value pairs.
 *
 * Two columns, with strictly different roles:
 *   - `valueJson`: JSON-encoded canonical value, ALWAYS populated by
 *     the write path. This is the source of truth — readers MUST
 *     consume `valueJson` and `JSON.parse` it. Type fidelity is
 *     preserved here: `number` round-trips as `number`, `boolean` as
 *     `boolean`, arrays/objects as their JSON shape.
 *   - `value`: human-readable string form, used only by the CLI for
 *     display (`module config get`). NEVER used as a source of typed
 *     data — that path leaked stringly-typed numbers through to
 *     capability calls (see commit history for the forgejo SSH:2222
 *     case, where ssh_external_port was read back as "2222" the
 *     string and silently broke firewall.exposeService).
 *
 * Historically `value` was the canonical storage for primitives and
 * `valueJson` only for arrays/objects. That was Defect 1 — TS types
 * generated from the manifest claimed `number` while the runtime
 * value was string. Now closed.
 */
export const moduleConfigs = sqliteTable(
  'module_configs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: text('value').notNull(),
    valueJson: text('value_json'), // JSON for complex types (arrays, objects)
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  },
  (table) => ({
    uniqueModuleKey: unique().on(table.moduleId, table.key),
  }),
);

/**
 * Capabilities table - stores registered capabilities provided by modules
 * Example: namecheap module provides dns_registrar capability
 */
export const capabilities = sqliteTable('capabilities', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id')
    .notNull()
    .references(() => modules.id, { onDelete: 'cascade' }),
  capabilityName: text('capability_name').notNull(),
  version: text('version').notNull(),
  data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  /** JSON array of zone names this capability applies to, or null for zone-agnostic */
  zones: text('zones', { mode: 'json' }).$type<string[] | null>(),
  registeredAt: integer('registered_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
});

/**
 * Capability secrets table - stores encrypted secrets owned by capabilities
 * Values are encrypted with AES-256-GCM using master key
 * Example: dns-external capability owns TSIG secret
 */
export const capabilitySecrets = sqliteTable(
  'capability_secrets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    capabilityId: integer('capability_id')
      .notNull()
      .references(() => capabilities.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'), // Added to store secret description
    encryptedValue: text('encrypted_value'), // Nullable - allows metadata-only storage during import
    iv: text('iv'), // Nullable - populated when secret value is set
    authTag: text('auth_tag'), // Nullable - populated when secret value is set
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  },
  (table) => ({
    uniqueCapabilitySecret: unique().on(table.capabilityId, table.name),
  }),
);

/**
 * Secrets table - stores encrypted secrets per module
 * Values are encrypted with AES-256-GCM using master key
 */
export const secrets = sqliteTable('secrets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id')
    .notNull()
    .references(() => modules.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  encryptedValue: text('encrypted_value').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * System configuration - system-wide settings
 * Used for $system: variables in templates
 * Examples: DNS servers, network settings, domain names
 */
export const systemConfig = sqliteTable('system_config', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull().unique(),
  value: text('value').notNull(),
  description: text('description'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * System secrets table - stores encrypted system-level secrets
 * Values are encrypted with AES-256-GCM using master key
 * Examples: Proxmox root password, API tokens, SSH keys
 */
export const systemSecrets = sqliteTable('system_secrets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  key: text('key').notNull().unique(),
  encryptedValue: text('encrypted_value').notNull(),
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  description: text('description'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * Module integrity table - stores checksums and signature for package verification
 * Used for runtime auditing to detect tampering, missing files, or extra files
 */
export const moduleIntegrity = sqliteTable('module_integrity', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id')
    .notNull()
    .unique()
    .references(() => modules.id, { onDelete: 'cascade' }),
  checksums: text('checksums', { mode: 'json' }).$type<Record<string, string>>().notNull(), // { "path/to/file": "xxhash", ... }
  signature: text('signature'), // Nullable - null for directory imports, populated for .netapp packages
  importedAt: integer('imported_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * IPAM (IP Address Management) allocations table
 * Tracks VMID and IP address assignments per module
 * Prevents conflicts and enables automatic allocation from zone subnets
 */
export const ipAllocations = sqliteTable('ip_allocations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id')
    .notNull()
    .references(() => modules.id, { onDelete: 'cascade' }),
  vmid: integer('vmid').notNull().unique(),
  containerIp: text('container_ip').notNull().unique(), // CIDR format (e.g., "10.0.10.10/24")
  zone: text('zone').$type<'dmz' | 'app' | 'secure' | 'secure-mgmt' | 'internal'>().notNull(),
  allocatedAt: integer('allocated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * IP reservations table
 * Allows users to reserve IPs for infrastructure or external services
 * IPAM allocator skips reserved IPs
 */
export const ipReservations = sqliteTable('ip_reservations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ipStart: text('ip_start').notNull(), // Single IP or range start
  ipEnd: text('ip_end'), // NULL for single IP, end IP for range
  zone: text('zone').$type<'dmz' | 'app' | 'secure' | 'secure-mgmt' | 'internal'>().notNull(),
  reason: text('reason').notNull(),
  reservedAt: integer('reserved_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * VMID reservations table
 * Allows users to reserve VMIDs for existing VMs or external systems
 * IPAM allocator skips reserved VMIDs
 */
export const vmidReservations = sqliteTable('vmid_reservations', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  vmid: integer('vmid').notNull().unique(),
  reason: text('reason').notNull(),
  reservedAt: integer('reserved_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * Module builds table
 * Tracks build metadata for modules with custom compilation requirements
 * Example: Caddy with RFC2136 DNS provider, custom Go binaries
 */
export type BuildStatus = 'success' | 'failed' | 'in_progress';

export const moduleBuilds = sqliteTable('module_builds', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  moduleId: text('module_id')
    .notNull()
    .references(() => modules.id, { onDelete: 'cascade' }),
  version: text('version').notNull(),
  builtAt: integer('built_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  artifacts: text('artifacts', { mode: 'json' }).$type<string[]>().notNull(), // Array of artifact paths
  environment: text('environment').$type<'nix' | 'system'>(),
  status: text('status').$type<BuildStatus>().notNull(),
  buildLog: text('build_log'), // Build output for debugging
});

/**
 * Network zones type
 * - internal: Home network (192.168.0.0/24)
 * - dmz: Public-facing services in home lab (10.0.10.0/24)
 * - app: Internal application services (10.0.20.0/24)
 * - secure: Authentication and database services (10.0.30.0/24)
 * - secure-mgmt: celilo's own control plane (management server + management-plane
 *   modules). Outside the data-plane tier chain; reaches every tier by trust.
 * - external: Internet-hosted services (outside home network)
 */
export const NETWORK_ZONES = [
  'internal',
  'dmz',
  'app',
  'secure',
  'secure-mgmt',
  'external',
] as const;

/**
 * Derived from NETWORK_ZONES on purpose: a hand-maintained runtime copy of this
 * list silently dropped `secure-mgmt`, so zone validation returned null for it
 * and callers fell back to a wrong-but-valid zone. Deriving the type from the
 * single array means a new zone cannot be added to one and missed by the other.
 */
export type NetworkZone = (typeof NETWORK_ZONES)[number];

/**
 * Container services table
 * Stores container service providers (Proxmox, Digital Ocean, etc.)
 * that can provision new containers/VMs on demand
 */
export const containerServices = sqliteTable('container_services', {
  id: text('id').primaryKey(), // UUID
  serviceId: text('service_id').notNull().unique(), // User-facing kebab-case ID
  name: text('name').notNull(),
  providerName: text('provider_name')
    .$type<'proxmox' | 'digitalocean' | 'aws' | 'gcp' | 'azure'>()
    .notNull(),
  zones: text('zones', { mode: 'json' }).$type<NetworkZone[]>().notNull(),
  apiCredentialsEncrypted: text('api_credentials_encrypted').notNull(),
  providerConfig: text('provider_config', { mode: 'json' })
    .$type<Record<string, unknown>>()
    .notNull(),
  verified: integer('verified', { mode: 'boolean' }).notNull().default(false),
  verifiedAt: integer('verified_at', { mode: 'timestamp' }),
  verificationError: text('verification_error'),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * Machines table
 * Stores pre-existing machines (Raspberry Pi, VPS, bare metal)
 * that users have added to the pool for hosting modules
 */
export const machines = sqliteTable('machines', {
  id: text('id').primaryKey(), // UUID
  hostname: text('hostname').notNull(),
  zone: text('zone').$type<NetworkZone>().notNull(),
  ipAddress: text('ip_address').notNull(),
  sshUser: text('ssh_user').notNull(),
  sshKeyEncrypted: text('ssh_key_encrypted').notNull(),
  hardware: text('hardware', { mode: 'json' })
    .$type<{
      cpu_cores: number;
      memory_mb: number;
      disk_gb: number;
      arch?: string;
    }>()
    .notNull(),
  /** Machine classification: 'host' (single interface) or 'router' (multi-interface) */
  role: text('role').$type<'host' | 'router'>().notNull().default('host'),
  /** Detected network interfaces with IPs and zones */
  interfaces: text('interfaces', { mode: 'json' })
    .$type<Array<{ name: string; ipAddress: string; zone: string }>>()
    .notNull()
    .default(sql`'[]'`),
  assignedModuleIds: text('assigned_module_ids', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  /** Module ID this machine is earmarked for. If set, only this module can use this machine. */
  earmarkedModule: text('earmarked_module'),
  /**
   * Appliance machines (e.g., greenwave = ISP modem) where celilo
   * has no shell-level access — only API calls. Base-module aspects
   * cannot Ansible to these systems, so the aspect runner skips
   * them. See openspec/specs/base-module-aspects/spec.md D8.
   */
  apiOnly: integer('api_only', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * Module infrastructure table
 * Tracks which infrastructure (machine or container service) is used for each module
 */
export const moduleInfrastructure = sqliteTable('module_infrastructure', {
  id: text('id').primaryKey(), // UUID
  moduleId: text('module_id')
    .notNull()
    .references(() => modules.id, { onDelete: 'cascade' }),
  infrastructureType: text('infrastructure_type')
    .$type<'machine' | 'container_service'>()
    .notNull(),
  machineId: text('machine_id').references(() => machines.id),
  serviceId: text('service_id').references(() => containerServices.id),
  containerMetadata: text('container_metadata', { mode: 'json' }).$type<Record<string, unknown>>(), // VMID, droplet ID, etc.
  /**
   * Mirrors machines.api_only — set when the container_service
   * driver registers an entry that has no SSH surface (rare today,
   * but exists for future API-only providers). Aspect runner reads
   * this to decide whether the system is reachable via Ansible.
   * See openspec/specs/base-module-aspects/spec.md D8.
   */
  apiOnly: integer('api_only', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * Module systems table
 *
 * A module deploys onto 0..N *systems*, each an addressed host. This is the
 * deployment-STATE counterpart to module_configs (declared inputs): it records,
 * per deployed system, the hostname + IPv4 + zone + where it lives. Replaces the
 * old scalar `target_ip`/`vmid` rows in module_configs, which baked in the
 * one-module-one-host assumption. See openspec/specs/module-systems-addressing/spec.md.
 *
 *   - 0 rows: API-only modules (e.g. namecheap — no host).
 *   - 1 row:  the common case (technitium, homebridge, …).
 *   - N rows: multi-system modules (e.g. app + db).
 *
 * Keyed by (module_id, name): `name` is the stable, authoring-time handle from
 * the manifest's `requires.systems[].name` — what templates reference via
 * `$infra:<name>.…`. `hostname` is the runtime DNS hostname (often == name, but
 * user/well-known-assignable), used by DNS and events. See
 * openspec/specs/module-systems-addressing/spec.md.
 */
export const moduleSystems = sqliteTable(
  'module_systems',
  {
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    /** Stable authoring-time handle (requires.systems[].name) — the per-system key. */
    name: text('name').notNull(),
    /** Runtime DNS hostname (often == name). */
    hostname: text('hostname').notNull(),
    /** CIDR-stripped IPv4 — the canonical address. */
    ipv4Address: text('ipv4_address').notNull(),
    /** Network zone the host sits in; CIDR is derived from this + ipv4Address. */
    zone: text('zone').$type<NetworkZone>().notNull(),
    /** Where the system lives: a pool machine or a celilo-provisioned container. */
    infraType: text('infra_type').$type<'machine' | 'container_service'>().notNull(),
    /** FK machines.id — set for machine-pool deploys (null otherwise). */
    machineId: text('machine_id').references(() => machines.id),
    /** FK container_services.id — set for container_service deploys (null otherwise). */
    serviceId: text('service_id').references(() => containerServices.id),
    /** Proxmox VMID — set only for proxmox containers. */
    vmid: integer('vmid'),
    // Canonical deployed SIZE of this system (ISS-0150). For celilo-provisioned
    // VM/LXC instances only (null for machine-pool systems celilo doesn't size).
    // Seeded from the module's `requires.system` at first provision, then owned
    // by `celilo proxmox … resize` — `requires.system` is only the minimum floor,
    // never the live size. See CLAUDE.md "requires.system is the MINIMUM".
    /** vCPU cores. */
    cpu: integer('cpu'),
    /** RAM in MB. */
    memory: integer('memory'),
    /** Root disk in GB. */
    disk: integer('disk'),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.moduleId, table.name] }),
  }),
);

/**
 * Web routes table
 * Tracks routes registered by modules via public_web capability functions.
 * Routes are registered during on_install hooks and removed during on_uninstall.
 * The public_web provider (Caddy) uses these to generate its configuration.
 */
export const webRoutes = sqliteTable(
  'web_routes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    slug: text('slug').notNull(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    type: text('type').$type<'static' | 'reverse_proxy'>().notNull(),
    path: text('path').notNull(),
    /** FQDN this route serves under — must be in caddy's hostnames list. */
    hostname: text('hostname').notNull(),
    targetHost: text('target_host'),
    targetPort: integer('target_port'),
    websocket: integer('websocket', { mode: 'boolean' }).notNull().default(false),
    contentHash: text('content_hash'),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  },
  (table) => ({
    // Path uniqueness is scoped to hostname — two modules can both own
    // "/" as long as they're on different hostnames.
    hostnamePathUnique: uniqueIndex('web_routes_hostname_path_idx').on(table.hostname, table.path),
  }),
);

/**
 * Port-forward registry — the desired-state store for the `firewall` capability
 * (openspec/changes/unified-management-no-ssh/proposal.md). One row per exposed forward. `exposeService`
 * upserts, `unexposeService` deletes, and the firewall provider's converge
 * renders the COMPLETE ruleset for a firewall from these rows and applies it
 * atomically via `iptables-restore` — replacing the old per-rule `iptables -A`
 * (non-idempotent) + the "read the box back with iptables -L" source of truth.
 *
 * Keyed by `firewall_ip` (the converge target) so multiple firewalls each render
 * their own set. Shared-core (not a per-module JSON file) so any firewall
 * provider reconciles against the one canonical store.
 */
export const portForwards = sqliteTable(
  'port_forwards',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The firewall host this forward is installed on (config.firewallIp). */
    firewallIp: text('firewall_ip').notNull(),
    /** Backend IP the forward targets. */
    internalIp: text('internal_ip').notNull(),
    /** Port — external == internal (no translation today). */
    port: integer('port').notNull(),
    protocol: text('protocol').$type<'TCP' | 'UDP'>().notNull(),
    /** Dedicated INTERNAL ingress IP (ISS-0156); NULL for the normal public path. */
    ingressIp: text('ingress_ip'),
    description: text('description').notNull().default(''),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  },
  (table) => ({
    // One row per (firewall, backend, port, protocol, ingress). The store also
    // delete-then-inserts on this tuple so a re-expose is an idempotent upsert
    // (NULL ingress_ip is compared with `is null` there, since SQLite treats
    // NULLs as distinct in a unique index).
    forwardUnique: uniqueIndex('port_forwards_unique_idx').on(
      table.firewallIp,
      table.internalIp,
      table.port,
      table.protocol,
      table.ingressIp,
    ),
  }),
);

/**
 * Trusted-source registry — the desired-state store for "this subnet may reach
 * every managed zone", the sibling of `port_forwards` and for the same reason: a
 * rule that lives only in the applied ruleset belongs to no module, so the next
 * converge correctly removes it. The admin VPN sat in exactly that position and
 * needed a shell script re-adding its rules every second.
 *
 * Distinct from a port forward: that publishes one backend on specific ports;
 * this is a whole origin subnet permitted to initiate into the segmented tiers.
 */
export const trustedSources = sqliteTable(
  'trusted_sources',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** The firewall host that renders this trust (config.firewallIp). */
    firewallIp: text('firewall_ip').notNull(),
    /** Subnet CIDR permitted to reach every managed zone. */
    subnet: text('subnet').notNull(),
    description: text('description').notNull().default(''),
    /** Module that registered it — reach into every tier must never be anonymous. */
    registeredBy: text('registered_by').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  },
  (table) => ({
    // One row per (firewall, subnet) — the store delete-then-inserts on this
    // tuple so re-registering the same subnet is an idempotent upsert.
    trustedSourceUnique: uniqueIndex('trusted_sources_unique_idx').on(
      table.firewallIp,
      table.subnet,
    ),
  }),
);

/**
 * DNS registration ledger — one row per (provider, fqdn) the framework
 * has successfully registered via dns_registrar.registerHost. Written
 * framework-side by the capability loader (the only layer that knows
 * both consumer and provider), read back to drive the provider's
 * periodic refresh_registrations hook and the `celilo dns
 * registrations` view. Rows die with either module via FK cascade; the
 * remote DNS record itself stays (Namecheap DDNS has no delete API).
 * See designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md (B2).
 */
export const dnsRegistrations = sqliteTable(
  'dns_registrations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    providerModuleId: text('provider_module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    consumerModuleId: text('consumer_module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    fqdn: text('fqdn').notNull(),
    /** null = provider auto-detected the request's source IP (Namecheap-style). */
    ip: text('ip'),
    registeredAt: integer('registered_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
    refreshedAt: integer('refreshed_at', { mode: 'timestamp' }),
  },
  (table) => ({
    providerFqdnUnique: uniqueIndex('dns_registrations_provider_fqdn_idx').on(
      table.providerModuleId,
      table.fqdn,
    ),
  }),
);

/**
 * Internal split-horizon DNS A-record ledger. Mirrors `dns_registrations`
 * but for the dns_internal capability (technitium/knot): the capability
 * loader records every `dns_internal.registerRecord({type:'A'})` here so
 * celilo has an offline, queryable record of what hostname → IP it asked
 * the internal resolver to serve. Without this, the only source of truth
 * is the resolver's own DB, requiring a live probe (ISS-0094 / ISS-0111).
 *
 * `celilo system doctor` reads this to assert service hostnames resolve to
 * the firewall natIp (LAN-reachable) and not a zone-side container IP that
 * a LAN device can't route to. Rows die with either module via FK cascade.
 */
export const dnsInternalRecords = sqliteTable(
  'dns_internal_records',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    providerModuleId: text('provider_module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    consumerModuleId: text('consumer_module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    /** The registered hostname (e.g. "git-ssh.git.celilo.computer"). */
    host: text('host').notNull(),
    /** The A-record value celilo asked the resolver to serve — the LAN/default
     *  answer (firewall natIp for a caddy-fronted host). */
    ip: text('ip').notNull(),
    /**
     * In-zone split-horizon answer (caddy's zone-routable IP), when this is a
     * caddy-fronted hostname that needs source-based views (ISS-0156,
     * openspec/specs/internal-dns-zone-views/spec.md). NULL for records with no zone override
     * (per-system identity, plain A records). This column is the durable
     * desired-state the resolver's view config is reconciled from.
     */
    zoneRoutableIp: text('zone_routable_ip'),
    registeredAt: integer('registered_at', { mode: 'timestamp' })
      .notNull()
      .default(sql`(unixepoch())`),
  },
  (table) => ({
    providerHostUnique: uniqueIndex('dns_internal_records_provider_host_idx').on(
      table.providerModuleId,
      table.host,
    ),
  }),
);

/**
 * Backup storage providers - destinations for backup archives
 * Supports local filesystem and S3-compatible storage (AWS S3, MinIO, Backblaze B2, Wasabi)
 */
export type BackupStorageProvider = 'local' | 's3';

export const backupStorages = sqliteTable('backup_storages', {
  id: text('id').primaryKey(), // UUID
  storageId: text('storage_id').notNull().unique(), // User-facing kebab-case ID
  name: text('name').notNull(),
  providerName: text('provider_name').$type<BackupStorageProvider>().notNull(),
  credentialsEncrypted: text('credentials_encrypted').notNull(), // Encrypted JSON blob
  providerConfig: text('provider_config', { mode: 'json' })
    .$type<Record<string, unknown>>()
    .notNull(),
  verified: integer('verified', { mode: 'boolean' }).notNull().default(false),
  verifiedAt: integer('verified_at', { mode: 'timestamp' }),
  verificationError: text('verification_error'),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * Backup records - metadata for each backup taken
 * Tracks both system state backups and module data backups
 */
export type BackupType = 'module_data' | 'system_state';
export type BackupStatus = 'in_progress' | 'completed' | 'failed';

export const backups = sqliteTable('backups', {
  id: text('id').primaryKey(), // UUID
  moduleId: text('module_id').references(() => modules.id, { onDelete: 'set null' }), // null = system state backup
  storageId: text('storage_id')
    .notNull()
    .references(() => backupStorages.id),
  storagePath: text('storage_path').notNull(), // path/key within storage
  backupType: text('backup_type').$type<BackupType>().notNull(),
  moduleVersion: text('module_version'), // module version at backup time
  schemaVersion: text('schema_version'), // optional data schema version from on_backup hook
  sizeBytes: integer('size_bytes'),
  metadata: text('metadata', { mode: 'json' })
    .$type<Record<string, unknown>>()
    .notNull()
    .default(sql`'{}'`),
  status: text('status').$type<BackupStatus>().notNull().default('in_progress'),
  errorMessage: text('error_message'),
  name: text('name'), // optional human-readable name/annotation
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
});

/**
 * Module operations - in-flight tracking for deploy/uninstall/backup/restore.
 *
 * Used by `checkInFlight()` to refuse a backup or restore while another
 * operation is active on any module. A row is created with status='in_progress'
 * when an operation starts and updated to 'completed' or 'failed' when it ends.
 *
 * The `pid` column carries the process that started the operation; a row whose
 * pid is no longer alive is treated as abandoned (the process crashed before
 * the completion update landed) and ignored by in-flight checks.
 */
export type ModuleOperationKind = 'deploy' | 'uninstall' | 'backup' | 'restore';
export type ModuleOperationStatus = 'in_progress' | 'completed' | 'failed';

export const moduleOperations = sqliteTable('module_operations', {
  id: text('id').primaryKey(), // UUID
  moduleId: text('module_id').notNull(), // not a FK — survives module deletion (uninstall flow)
  operation: text('operation').$type<ModuleOperationKind>().notNull(),
  status: text('status').$type<ModuleOperationStatus>().notNull().default('in_progress'),
  pid: integer('pid').notNull(),
  startedAt: integer('started_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  completedAt: integer('completed_at', { mode: 'timestamp' }),
  errorMessage: text('error_message'),
});

/**
 * Aspect approvals table
 *
 * Records operator consent for a module's base-module aspect. The
 * operator approves the aspect's scope (applicable_zones +
 * triggers) at `celilo module import` time; that consent is
 * captured here and consulted before any aspect fan-out.
 *
 * `scopeHash` is a stable digest of `applicable_zones` + `triggers`
 * — it lets the framework detect scope-changing upgrades (D7).
 * If a new module version has the same hash, the prior approval
 * still covers it; if the hash differs, the upgrade is blocked
 * until the operator re-approves.
 *
 * Unique on (moduleId, version) — there's at most one approval
 * per module version. Cascade delete on module removal so stale
 * approvals don't linger.
 *
 * See openspec/specs/base-module-aspects/spec.md D2 + D7.
 */
export const aspectApprovals = sqliteTable(
  'aspect_approvals',
  {
    id: text('id').primaryKey(), // UUID
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    /** Module version this approval covers (matches modules.version). */
    version: text('version').notNull(),
    /** Hash of `applicable_zones` + `triggers` — see table comment. */
    scopeHash: text('scope_hash').notNull(),
    /**
     * The operator's decision for this (module, version, scope): `true` =
     * approved (run the aspect), `false` = explicitly refused (skip and do NOT
     * re-prompt — ISS-0027). The ABSENCE of a row is the third state, "not yet
     * decided" → interview. Defaults to true so pre-existing rows (all of which
     * were approvals) keep running.
     */
    consented: integer('consented', { mode: 'boolean' }).notNull().default(true),
    approvedAt: integer('approved_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
    /** Operator identifier (e.g., $USER at approval/denial time). Null when consent was granted in a context with no USER. */
    approver: text('approver'),
  },
  (table) => ({
    uniqueModuleVersion: unique('aspect_approvals_module_version').on(
      table.moduleId,
      table.version,
    ),
  }),
);

/**
 * Remote API principals (see openspec/changes/replace-ssh-cli-api/proposal.md).
 *
 * Each row is one API identity: a name, one SSH public key, and the set of
 * operations it may run. celilo renders these into the API account's
 * `authorized_keys` (one forced-command line per row) and authz keys off the
 * principal → `grants`.
 *
 * ponytail: one key per principal (a person wanting a second device makes a
 * second principal, e.g. `alice-laptop`). If multiple keys per identity is ever
 * needed, split into an `api_keys` child table — not worth it yet.
 */
export const apiPrincipals = sqliteTable('api_principals', {
  id: text('id').primaryKey(), // UUID
  /** Human-readable principal name, kebab-case (e.g. "alice", "ci-deployer"). */
  name: text('name').notNull().unique(),
  /** SSH public key line: `<type> <base64> [comment]`. */
  publicKey: text('public_key').notNull(),
  /**
   * Operations this principal may run, as `command:subcommand` grants
   * (`module:deploy`), `command:*` wildcards (`service:*`), or `*` (all).
   * Deny-by-default: an operation not matched by any grant is refused.
   */
  grants: text('grants', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
  createdAt: integer('created_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull().default(sql`(unixepoch())`),
});

/**
 * Type exports for use in application code
 */
export type Module = typeof modules.$inferSelect;
export type NewModule = typeof modules.$inferInsert;
export type ModuleConfig = typeof moduleConfigs.$inferSelect;
export type NewModuleConfig = typeof moduleConfigs.$inferInsert;
export type Capability = typeof capabilities.$inferSelect;
export type NewCapability = typeof capabilities.$inferInsert;
export type Secret = typeof secrets.$inferSelect;
export type NewSecret = typeof secrets.$inferInsert;
export type SystemConfig = typeof systemConfig.$inferSelect;
export type NewSystemConfig = typeof systemConfig.$inferInsert;
export type SystemSecret = typeof systemSecrets.$inferSelect;
export type NewSystemSecret = typeof systemSecrets.$inferInsert;
export type ModuleIntegrity = typeof moduleIntegrity.$inferSelect;
export type NewModuleIntegrity = typeof moduleIntegrity.$inferInsert;
export type IpAllocation = typeof ipAllocations.$inferSelect;
export type NewIpAllocation = typeof ipAllocations.$inferInsert;
export type IpReservation = typeof ipReservations.$inferSelect;
export type NewIpReservation = typeof ipReservations.$inferInsert;
export type VmidReservation = typeof vmidReservations.$inferSelect;
export type NewVmidReservation = typeof vmidReservations.$inferInsert;
export type ModuleBuild = typeof moduleBuilds.$inferSelect;
export type NewModuleBuild = typeof moduleBuilds.$inferInsert;
export type ContainerService = typeof containerServices.$inferSelect;
export type NewContainerService = typeof containerServices.$inferInsert;
export type Machine = typeof machines.$inferSelect;
export type NewMachine = typeof machines.$inferInsert;
export type ModuleInfrastructure = typeof moduleInfrastructure.$inferSelect;
export type NewModuleInfrastructure = typeof moduleInfrastructure.$inferInsert;
export type WebRoute = typeof webRoutes.$inferSelect;
export type NewWebRoute = typeof webRoutes.$inferInsert;
export type BackupStorage = typeof backupStorages.$inferSelect;
export type NewBackupStorage = typeof backupStorages.$inferInsert;
export type Backup = typeof backups.$inferSelect;
export type NewBackup = typeof backups.$inferInsert;
export type ModuleOperation = typeof moduleOperations.$inferSelect;
export type NewModuleOperation = typeof moduleOperations.$inferInsert;
export type AspectApproval = typeof aspectApprovals.$inferSelect;
export type NewAspectApproval = typeof aspectApprovals.$inferInsert;
export type ApiPrincipal = typeof apiPrincipals.$inferSelect;
export type NewApiPrincipal = typeof apiPrincipals.$inferInsert;
