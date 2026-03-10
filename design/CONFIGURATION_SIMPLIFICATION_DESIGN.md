# Configuration Simplification Design

**Status:** 📝 Planning
**Created:** 2026-03-07
**Updated:** 2026-03-07
**Goal:** Reduce user configuration burden to absolute minimum

---

## Problem Statement

Current plugin configuration requires too much manual input. Example: Caddy plugin requires **15 configuration values**, many of which are:

1. **Duplicated** - Same value specified multiple places
2. **Derivable** - Can be computed from other values or system state
3. **Defaultable** - Should use sensible defaults
4. **Allocatable** - Should be auto-assigned by system

**User experience today:**
```bash
# 15 commands to configure Caddy! 😱
conductor plugin config set caddy vmid 2120
conductor plugin config set caddy hostname web
conductor plugin config set caddy container_ip "10.0.20.10/24"
conductor plugin config set caddy gateway "10.0.20.254"
conductor plugin config set caddy vlan 20
conductor plugin config set caddy cores 2
conductor plugin config set caddy memory 2048
conductor plugin config set caddy storage "datacenter"
conductor plugin config set caddy rootfs_size "20G"
conductor plugin config set caddy admin_email "admin@example.com"
conductor plugin config set caddy primary_domain "example.com"
conductor plugin config set caddy inventory.hostname web
conductor plugin config set caddy inventory.ansible_host "10.0.20.10"
conductor plugin config set caddy inventory.ansible_user root
conductor plugin config set caddy inventory.groups '["caddy"]'
```

**Desired user experience:**
```bash
# Zero configuration! 🎉
conductor plugin install caddy
```

---

## Design Principles

### 1. Well-Known Capabilities Drive Configuration

When a plugin provides a well-known capability (like `public_web`), Conductor automatically knows:
- **Canonical hostname** - `www` for public web server
- **Required zone** - `dmz` (security requirement for internet-facing services)
- **Standard interface** - Data structure other plugins can consume

**The plugin doesn't define these - Conductor does.**

### 2. Zone-Based Network Configuration

Plugin declares which network zone it belongs to:
- **DMZ zone** - Public-facing services (VLAN 10)
- **App zone** - Internal application tier (VLAN 20)
- **Secure zone** - Authentication and secrets (VLAN 30)

System automatically provides:
- VLAN ID
- Gateway IP
- Subnet (for IP allocation)

### 3. Plugin-Specific Defaults

Each plugin declares its recommended VM resources:
- **Cores** - Based on workload (Caddy: 2, Homebridge: 1)
- **Memory** - Based on requirements (Caddy: 2GB, Homebridge: 1GB)
- **Rootfs size** - Based on software needs

User can override any default if needed.

### 4. Auto-Derivation

Derive values from other configuration:
- `inventory.ansible_host` = `container_ip` (without CIDR)
- `inventory.ansible_user` = System default (`"root"`)
- `inventory.groups` = `[plugin_id]`

Ansible inventory uses `hostname` directly (no separate `inventory.hostname` variable needed).

### 5. System-Wide Settings

Configure once for entire system:
- **Storage backend** - Proxmox storage (e.g., "datacenter")
- **Admin email** - For notifications and Let's Encrypt
- **Network zones** - VLAN/gateway/subnet per zone

---

## Well-Known Capabilities System

### Concept

Certain capabilities have **standardized contracts** that Conductor enforces:

| Capability | Hostname | Zone | Required | Data Schema |
|------------|----------|------|----------|-------------|
| `public_web` | `www` | `dmz` | Yes | `server.ip.primary` |
| `dns_external` | `dns-ext` | `dmz` | Yes | `server.ip.primary`, `tsig.*`, `zone.primary_domain` |
| `dns_internal` | `dns-int` | `app` | Yes | `server.ip.primary` |
| `auth` | `auth` | `secure` | Yes | `server.ip.primary`, `oidc.issuer_url` |
| `database` | - | `app` | No | `server.ip.primary`, `port`, `name` |

### How It Works

**Plugin manifest:**
```yaml
id: caddy
name: Caddy Web Server
version: 1.0.0

provides:
  capabilities:
    - name: public_web  # That's it! Conductor knows the rest
      version: 1.0.0

resources:
  vm:
    cores: 2
    memory: 2048
    rootfs_size: "20G"
```

**Conductor's well-known registry:**

> **Note:** Conductor maintains standard schemas for all capabilities in `conductor/schemas/capabilities/`. See [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md § Capability Schema Design](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md#capability-schema-design) for the complete validation framework. This section adds **well-known capability metadata** (hostname, zone requirements) that extends the existing schema validation system.

```typescript
// src/capabilities/well-known.ts
export interface WellKnownCapability {
  canonical_hostname: string;
  required_zone: 'dmz' | 'app' | 'secure';
  zone_enforced: boolean;  // Always true for well-known capabilities
  data_schema: Record<string, unknown>;
}

export const WELL_KNOWN_CAPABILITIES: Record<string, WellKnownCapability> = {
  public_web: {
    canonical_hostname: 'www',
    required_zone: 'dmz',
    zone_enforced: true,  // MUST be DMZ (security requirement)
    data_schema: {
      server: {
        ip: {
          primary: '$self:container_ip'
        }
      }
    }
  },

  dns_external: {
    canonical_hostname: 'dns-ext',
    required_zone: 'dmz',
    zone_enforced: true,
    data_schema: {
      server: {
        ip: { primary: '$self:vps_ip' },
        port: 53
      },
      tsig: {
        key_name: 'ddns_lunacycle',
        algorithm: 'hmac-sha256'
      },
      zone: {
        primary_domain: '$self:primary_domain'
      }
    }
  },

  auth: {
    canonical_hostname: 'auth',
    required_zone: 'secure',
    zone_enforced: true,  // MUST be in secure zone
    data_schema: {
      server: {
        ip: { primary: '$self:container_ip' },
        port: 9000
      },
      oidc: {
        issuer_url: 'https://auth.$system:primary_domain'
      }
    }
  }
};
```

### Validation Flow

1. **Plugin declares capability**: `provides: capabilities: - name: public_web`
2. **Conductor checks registry**: Is `public_web` well-known?
3. **If well-known:**
   - Set `hostname = 'www'`
   - Enforce `zone = 'dmz'` (block import if user tries to override)
   - Generate capability data using standard schema
4. **If unknown capability:**
   - **ERROR: HALT import**
   - Only well-known capabilities are permitted in Phase 0
   - User sees: "Unknown capability 'custom_service'. Supported capabilities: public_web, dns_external, dns_internal, auth, database"

### Benefits

- **Zero boilerplate** - Just declare capability name
- **Security enforcement** - Public web MUST be DMZ, auth MUST be secure zone (not overridable)
- **Consistent naming** - Every deployment has `www` for web, `auth` for authentication (not overridable)
- **Standard interfaces** - Consumers know exact data structure
- **Better errors** - Clear rejection if capability is unknown or requirements violated

### Open Design Question: How Are Well-Known Capabilities Defined?

**Option A: Hardcoded in Conductor Core**
```typescript
// src/capabilities/well-known.ts
export const WELL_KNOWN_CAPABILITIES = { ... };
```

**Pros:**
- Type-safe and compile-time checked
- Fast (no file I/O)
- Clear what's "core" to Conductor

**Cons:**
- Requires Conductor update to add new well-known capabilities
- Not extensible without code changes

---

**Option B: Registry File**
```json
// conductor/schemas/well_known_capabilities.json
{
  "public_web": {
    "canonical_hostname": "www",
    "required_zone": "dmz",
    "zone_enforced": true,
    "data_schema": {
      "server": {
        "ip": {
          "primary": "$self:container_ip"
        }
      }
    }
  }
}
```

**Pros:**
- Can be updated without recompiling
- Easier to extend for advanced users
- JSON Schema can validate structure

**Cons:**
- Runtime parsing/validation
- No TypeScript type safety
- Less clear what's "official"

---

**Option C: Hybrid - Core + Extensions**
```typescript
// Core well-known (hardcoded)
const CORE_CAPABILITIES = {
  public_web: { ... },
  dns_external: { ... },
  auth: { ... }
};

// Load additional from file (optional)
const CUSTOM_CAPABILITIES = loadCapabilityRegistry('~/.conductor/capabilities.json');

export const WELL_KNOWN_CAPABILITIES = {
  ...CORE_CAPABILITIES,
  ...CUSTOM_CAPABILITIES
};
```

**Pros:**
- Core capabilities are type-safe
- Extensible for advanced use cases
- Best of both worlds

**Cons:**
- Most complex to implement
- Risk of custom capabilities conflicting with core

---

**Recommendation for Phase 0:**
- **Use Option A (hardcoded)** for simplicity
- Start with 3-5 core capabilities: `public_web`, `dns_external`, `dns_internal`, `auth`, `database`
- Plugin can provide unknown capabilities (just requires explicit manifest data)
- Phase 1 can add extensibility if needed

---

## Configuration Categories

### Category 1: Well-Known Capability Defaults

**Automatically set by Conductor when plugin provides well-known capability:**

| Variable | Set By | Example |
|----------|--------|---------|
| `hostname` | Capability registry | `public_web` → `www` |
| `zone` | Capability registry | `public_web` → `dmz` |
| `capability.data` | Capability schema | Auto-generated from template |

**Implementation:** Phase 0 (new system)

---

### Category 2: Zone-Based Network Configuration

**Automatically derived from zone declaration:**

| Variable | Derived From | Example |
|----------|--------------|---------|
| `vlan` | `network.{zone}.vlan` | `dmz` → `10` |
| `gateway` | `network.{zone}.gateway` | `dmz` → `10.0.10.254` |
| `subnet` | `network.{zone}.subnet` | `dmz` → `10.0.10.0/24` |

**System configuration (one-time setup):**
```bash
conductor system config set network.dmz.vlan 10
conductor system config set network.dmz.gateway "10.0.10.254"
conductor system config set network.dmz.subnet "10.0.10.0/24"

conductor system config set network.app.vlan 20
conductor system config set network.app.gateway "10.0.20.254"
conductor system config set network.app.subnet "10.0.20.0/24"

conductor system config set network.secure.vlan 30
conductor system config set network.secure.gateway "10.0.30.254"
conductor system config set network.secure.subnet "10.0.30.0/24"
```

**Implementation:** Phase 0 (extend system config schema)

**Note:** Capability-driven settings (hostname, zone) are NOT overridable by the user. Well-known capabilities enforce their requirements.

---

### Category 3: Plugin-Recommended Defaults

**Declared in plugin manifest, user can override:**

| Variable | Declared In | Example |
|----------|-------------|---------|
| `cores` | `resources.vm.cores` | Caddy: `2`, Homebridge: `1` |
| `memory` | `resources.vm.memory` | Caddy: `2048`, Homebridge: `1024` |
| `rootfs_size` | `resources.vm.rootfs_size` | Caddy: `"20G"`, DNS: `"10G"` |

**Manifest example:**
```yaml
resources:
  vm:
    cores: 2
    memory: 2048
    rootfs_size: "20G"
```

**User can override:**
```bash
conductor plugin config set caddy cores 4
conductor plugin config set caddy memory 4096
```

**Implementation:** Phase 0 (new manifest section)

<!-- COMMENT
yes.
-->

---

### Category 4: System-Wide Configuration

**Configured once for all plugins:**

| Variable | System Config Key | Purpose |
|----------|-------------------|---------|
| `storage` | `vm.defaults.storage` | Proxmox storage backend |
| `admin.email` | `admin.email` | System administrator email |

**System configuration:**
```bash
conductor system config set vm.defaults.storage "datacenter"
conductor system config set admin.email "admin@example.com"
```

**Implementation:** Phase 0 (extend system config schema)

<!-- COMMENT
yes.
-->

---

### Category 5: Auto-Allocated (IPAM)

**Automatically allocated by Conductor:**

| Variable | Allocation Strategy |
|----------|---------------------|
| `vmid` | Next available from pool |
| `container_ip` | Next available in zone subnet |

**IP Address Management (IPAM) System:**

```typescript
// src/ipam/allocator.ts
export interface IPAMAllocation {
  vmid: number;
  container_ip: string;  // CIDR format
}

export async function allocateResources(
  pluginId: string,
  zone: 'dmz' | 'app' | 'secure',
  db: Database
): Promise<IPAMAllocation> {
  // Allocate VMID
  const vmid = await allocateVMID(db);

  // Allocate IP from zone subnet
  const subnet = getSystemConfig(`network.${zone}.subnet`, db);
  const container_ip = await allocateIPFromSubnet(subnet, db);

  // Record allocations
  await recordAllocation(pluginId, vmid, container_ip, db);

  return { vmid, container_ip };
}

async function allocateIPFromSubnet(
  subnet: string,  // e.g., "10.0.10.0/24"
  db: Database
): Promise<string> {
  // Parse subnet
  const [network, maskBits] = subnet.split('/');
  const [a, b, c, d] = network.split('.').map(Number);

  // Get already allocated IPs in this subnet
  const allocatedIPs = await getAllocatedIPsInSubnet(subnet, db);

  // Find first available IP (starting from .10, reserving .1-.9 for infrastructure)
  for (let lastOctet = 10; lastOctet < 254; lastOctet++) {
    const candidateIP = `${a}.${b}.${c}.${lastOctet}/${maskBits}`;
    if (!allocatedIPs.includes(candidateIP)) {
      return candidateIP;
    }
  }

  throw new Error(`No available IPs in subnet ${subnet}`);
}
```

**Database table:**
```sql
CREATE TABLE ip_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL,
  vmid INTEGER NOT NULL UNIQUE,
  container_ip TEXT NOT NULL UNIQUE,  -- CIDR format
  zone TEXT NOT NULL,  -- dmz, app, secure
  allocated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
);
```

**Implementation:** Phase 0 (REQUIRED for Caddy - cannot defer)

**Why Phase 0:**
- Caddy requires zone-based IP allocation
- Manual IP assignment conflicts with zone-based architecture
- IPAM prevents IP conflicts and subnet management errors
- Foundation for zero-config installation

#### IP Reservations

Users can reserve IPs for infrastructure or external services:

```bash
# Reserve IP for external load balancer
conductor ipam reserve 10.0.10.5 --zone dmz --reason "External load balancer"

# Reserve IP range for manually-managed VMs
conductor ipam reserve 10.0.10.100-10.0.10.110 --zone dmz --reason "Manual VM range"

# List all reservations
conductor ipam list-reservations
# IP              Zone    Reason                       Reserved At
# 10.0.10.5       dmz     External load balancer       2026-03-07 10:00
# 10.0.10.100-110 dmz     Manual VM range              2026-03-07 10:15

# Remove reservation
conductor ipam unreserve 10.0.10.5
```

**Database table:**
```sql
CREATE TABLE ip_reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_start TEXT NOT NULL,         -- Single IP or range start
  ip_end TEXT,                     -- NULL for single IP, end of range otherwise
  zone TEXT NOT NULL,
  reason TEXT NOT NULL,
  reserved_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(ip_start, zone)
);
```

**Allocation logic must check reservations:**
```typescript
async function allocateIPFromSubnet(
  subnet: string,
  zone: string,
  db: Database
): Promise<string> {
  const allocatedIPs = await getAllocatedIPsInSubnet(subnet, db);
  const reservedIPs = await getReservedIPsInSubnet(subnet, zone, db);

  for (let lastOctet = 10; lastOctet < 254; lastOctet++) {
    const candidateIP = `${a}.${b}.${c}.${lastOctet}/${maskBits}`;
    if (!allocatedIPs.includes(candidateIP) && !reservedIPs.includes(candidateIP)) {
      return candidateIP;
    }
  }

  throw new Error(`No available IPs in subnet ${subnet}`);
}
```

---

### Category 6: Auto-Derived

**Computed from other values:**

| Variable | Derived From | Rule |
|----------|--------------|------|
| `inventory.ansible_host` | `container_ip` | Strip CIDR (e.g., `10.0.10.10/24` → `10.0.10.10`) |
| `inventory.ansible_user` | System default | `"root"` |
| `inventory.groups` | Plugin ID | `[plugin_id]` |

**Note:** Ansible inventory uses `hostname` directly (no separate `inventory.hostname` variable).

**Implementation:** Phase 0 (variable resolution enhancement)

---

### Category 7: Capability-Sourced

**Consumed from other plugins:**

| Variable | Source | How |
|----------|--------|-----|
| `primary_domain` | `dns_external` | `$capability:dns_external.zone.primary_domain` |
| `dns_server_ip` | `dns_external` | `$capability:dns_external.server.ip.primary` |

**Already implemented in Phase 0 Part 4 design**

---

## Proposed Caddy Manifest (Fully Simplified)

```yaml
id: caddy
name: Caddy Web Server
version: 1.0.0
description: Reverse proxy with automatic HTTPS via ACME DNS-01 challenges

# Capability declaration (drives hostname, zone, capability data)
provides:
  capabilities:
    - name: public_web  # Conductor knows: hostname=www, zone=dmz, enforced=true
      version: 1.0.0

# Capability dependencies
requires:
  capabilities:
    - name: dns_external  # For ACME DNS-01 challenges
      version: "^1.0.0"

# Plugin-specific resource recommendations (user can override)
resources:
  vm:
    cores: 2
    memory: 2048
    rootfs_size: "20G"

# Capability variables (auto-populated from dns_external)
variables:
  uses:
    - name: dns_server_ip
      source: capability
      from: dns_external.server.ip.primary

    - name: dns_server_port
      source: capability
      from: dns_external.server.port

    - name: tsig_key_name
      source: capability
      from: dns_external.tsig.key_name

    - name: tsig_algorithm
      source: capability
      from: dns_external.tsig.algorithm

    - name: primary_domain
      source: capability
      from: dns_external.zone.primary_domain

    - name: admin_email
      source: system
      from: admin.email

# Cross-plugin function calls (TSIG key from dns-external)
requires_function_calls:
  - capability: dns_external
    function: generate_tsig_key
    phase: configuration
    parameters:
      key_name: "ddns_$self:primary_domain"
      algorithm: "hmac-sha256"
    returns:
      tsig_secret:
        store_as: ddns_tsig_key
        type: secret  # Encrypted at rest

# No user secrets needed - TSIG key auto-generated by dns-external!

# Build requirements
build:
  script: build.sh
  artifacts:
    - caddy

# Generated resources
resources:
  terraform:
    - main.tf.tpl
    - variables.tf.tpl
    - outputs.tf.tpl
  ansible:
    - playbook.yml.tpl
```

### Cross-Plugin Secret Sharing: TSIG Keys

The TSIG key must be shared between dns-external and Caddy. Rather than requiring the user to manually generate and configure it in both places, Conductor uses **cross-plugin function calls** (see [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md § Cross-Plugin Function Calls](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md#6-cross-plugin-function-calls-deep-dive)).

**How it works:**

1. **Caddy manifest declares function call:**
   ```yaml
   requires_function_calls:
     - capability: dns_external
       function: generate_tsig_key
       phase: configuration
       parameters:
         key_name: "ddns_lunacycle"
         algorithm: "hmac-sha256"
       returns:
         tsig_secret:
           store_as: ddns_tsig_key
           type: secret
   ```

2. **During Caddy installation** (configuration phase):
   - CrossPluginDataManager sees function call request
   - Looks up which plugin provides `dns_external` capability (finds: dns-external)
   - Calls `dns-external` plugin's API: `POST /functions/generate_tsig_key`
   - dns-external generates TSIG key (or returns existing if already created)
   - Returns: `{ "tsig_secret": "base64-encoded-key" }`
   - Conductor stores as encrypted secret: `ddns_tsig_key`

3. **Both plugins use same key:**
   - **dns-external**: Uses key in Knot DNS configuration for DDNS authentication
   - **caddy**: Uses key in RFC2136 provider configuration for ACME DNS-01 challenges

**Benefits:**
- ✅ User never sees or manages TSIG key
- ✅ Single source of truth (dns-external generates and owns it)
- ✅ No risk of key mismatch between plugins
- ✅ Automatic key rotation possible (dns-external can regenerate)

**dns-external manifest must declare function:**
```yaml
provides:
  capabilities:
    - name: dns_external
      version: 1.0.0

    - name: capability_functions
      version: 1.0.0
      functions:
        - name: generate_tsig_key
          description: "Generate or retrieve TSIG key for DDNS updates"
          input_schema:
            type: object
            properties:
              key_name:
                type: string
              algorithm:
                type: string
                enum: ["hmac-sha256", "hmac-sha512"]
          output_schema:
            type: object
            properties:
              tsig_secret:
                type: secret  # Marks for encryption
```

**What's NOT in the manifest:**
- ❌ `hostname` (from capability: `public_web` → `www`)
- ❌ `zone` (from capability: `public_web` → `dmz`)
- ❌ `vlan` (from zone: `dmz` → `10`)
- ❌ `gateway` (from zone: `dmz` → `10.0.10.254`)
- ❌ `vmid` (auto-allocated by IPAM)
- ❌ `container_ip` (auto-allocated from `network.dmz.subnet`)
- ❌ `storage` (system default: `datacenter`)
- ❌ `inventory.*` (all auto-derived)
- ❌ Capability data schema (defined in well-known registry)

---

## User Experience

### One-Time System Setup

```bash
# Configure network zones
conductor system config set network.dmz.vlan 10
conductor system config set network.dmz.gateway "10.0.10.254"
conductor system config set network.dmz.subnet "10.0.10.0/24"

conductor system config set network.app.vlan 20
conductor system config set network.app.gateway "10.0.20.254"
conductor system config set network.app.subnet "10.0.20.0/24"

conductor system config set network.secure.vlan 30
conductor system config set network.secure.gateway "10.0.30.254"
conductor system config set network.secure.subnet "10.0.30.0/24"

# Configure VM defaults
conductor system config set vm.defaults.storage "datacenter"

# Configure admin settings
conductor system config set admin.email "admin@example.com"
```

**Or use bootstrap wizard (Phase 1):**
```bash
conductor bootstrap  # Interactive setup
```

### Install Caddy (Zero Configuration!)

```bash
# Install plugin
conductor plugin install caddy

# Output:
# ✓ Imported plugin: caddy (public_web capability)
# ✓ Assigned hostname: www (from public_web capability)
# ✓ Assigned zone: dmz (required by public_web capability)
# ✓ Allocated VMID: 2110
# ✓ Allocated IP: 10.0.10.10/24 (from network.dmz.subnet)
# ✓ Generated TSIG key via dns-external plugin (auto-shared)
# ✓ Ready to deploy

# Generate and deploy (no manual configuration!)
conductor plugin generate caddy
conductor plugin deploy caddy
```

**That's it! From 15 config values to 0, including automatic secret generation.**

---

## Implementation Plan

### Phase 0 Part 4 (Immediate)

#### Task 1: Well-Known Capabilities Registry

**File:** `src/capabilities/well-known.ts` (new)

**Implement:**
```typescript
export const WELL_KNOWN_CAPABILITIES = {
  public_web: { ... },
  dns_external: { ... },
  auth: { ... }
};

export function isWellKnown(capabilityName: string): boolean;
export function getWellKnownCapability(name: string): WellKnownCapability;
export function validateZoneRequirement(capability: string, zone: string): ValidationResult;
```

**Status:** NEW - must implement

---

#### Task 2: IPAM System

**Files:**
- `src/ipam/allocator.ts` (new)
- `src/ipam/subnet-parser.ts` (new)

**Database migration:**
```sql
CREATE TABLE ip_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL,
  vmid INTEGER NOT NULL UNIQUE,
  container_ip TEXT NOT NULL UNIQUE,
  zone TEXT NOT NULL,
  allocated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
);
```

**Functions:**
```typescript
export async function allocateResources(
  pluginId: string,
  zone: 'dmz' | 'app' | 'secure',
  db: Database
): Promise<{ vmid: number; container_ip: string }>;

export async function deallocateResources(pluginId: string, db: Database): Promise<void>;
export async function getAvailableIPs(zone: string, db: Database): Promise<string[]>;
```

**Status:** NEW - must implement (cannot defer)

---

#### Task 3: Extend System Config Schema

**File:** `conductor/schemas/system_config.json`

**Add:**
```json
{
  "properties": {
    "admin.email": {
      "type": "string",
      "format": "email"
    },
    "network.dmz.vlan": { "type": "integer" },
    "network.dmz.gateway": { "type": "string", "pattern": "^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$" },
    "network.dmz.subnet": { "type": "string", "pattern": "^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}/\\d{1,2}$" },
    "network.app.*": { ... },
    "network.secure.*": { ... },
    "vm.defaults.storage": { "type": "string", "default": "datacenter" }
  }
}
```

**Status:** Extend existing

---

#### Task 4: Update Manifest Schema

**File:** `src/manifest/schema.ts`

**Add:**
```typescript
export const VMResourcesSchema = z.object({
  cores: z.number().int().min(1).max(128).default(1),
  memory: z.number().int().min(512).max(524288).default(1024),
  rootfs_size: z.string().regex(/^\d+[GMK]$/).default('20G')
});

export const PluginManifestSchema = z.object({
  // ... existing fields
  resources: z.object({
    vm: VMResourcesSchema.optional()
  }).optional(),
  build: z.object({
    script: z.string(),
    artifacts: z.array(z.string()).default([])
  }).optional()
});
```

**Status:** Extend existing

---

#### Task 5: Update Variable Resolution

**File:** `src/variables/resolver.ts`

**Enhance `buildVariableContext` to:**
1. Check if plugin provides well-known capability
2. If yes, set hostname and zone from registry
3. Look up zone network config (vlan, gateway, subnet)
4. Auto-derive inventory values
5. Apply plugin resource defaults (or system defaults)
6. Apply IPAM-allocated values (vmid, container_ip)

**Status:** Major enhancement

---

#### Task 6: Update Plugin Import

**File:** `src/cli/commands/plugin-import.ts`

**Add validation:**
1. If plugin provides well-known capability, validate zone requirement
2. Allocate VMID and IP via IPAM
3. Store allocations in database
4. Generate capability data using well-known schema

**Status:** Enhance existing

---

#### Task 7: Create Caddy Plugin

**Structure:**
```
plugins/caddy/
├── manifest.yml (simplified as shown above)
├── build.sh (download Go, build Caddy with xcaddy)
├── terraform/
│   ├── main.tf.tpl
│   ├── variables.tf.tpl
│   └── outputs.tf.tpl
└── ansible/
    ├── playbook.yml.tpl
    └── roles/caddy/
        ├── tasks/main.yml.tpl
        ├── templates/Caddyfile.j2
        └── handlers/main.yml.tpl
```

**Status:** NEW plugin

---

#### Task 8: Integration Tests

**Test scenarios:**
1. Install Caddy with zero config (IPAM allocates vmid/IP)
2. Verify hostname = `www` (from public_web capability)
3. Verify zone = `dmz` (from public_web capability)
4. Verify capability data generated correctly
5. Try to install with wrong zone (should fail validation)
6. Verify IPAM prevents IP conflicts

**Status:** NEW tests

---

### Phase 1 (Future Enhancements)

#### Task 9: Bootstrap Wizard

Interactive first-time setup (see "User Experience" section above)

**Status:** Deferred

---

#### Task 10: IPAM Enhancements

- Proxmox query integration (detect existing VMs/IPs)
- IP reservation ranges
- Custom VMID ranges per zone
- IP conflict detection and resolution

**Status:** Deferred

---

#### Task 11: Capability Registry Extensions

Allow custom well-known capabilities via config file

**Status:** Deferred

---

## Configuration Comparison

### Before (Current - 15 config values)

```bash
conductor plugin config set caddy vmid 2120
conductor plugin config set caddy hostname web
conductor plugin config set caddy container_ip "10.0.20.10/24"
conductor plugin config set caddy gateway "10.0.20.254"
conductor plugin config set caddy vlan 20
conductor plugin config set caddy cores 2
conductor plugin config set caddy memory 2048
conductor plugin config set caddy storage "datacenter"
conductor plugin config set caddy rootfs_size "20G"
conductor plugin config set caddy admin_email "admin@example.com"
conductor plugin config set caddy primary_domain "example.com"
conductor plugin config set caddy inventory.hostname web
conductor plugin config set caddy inventory.ansible_host "10.0.20.10"
conductor plugin config set caddy inventory.ansible_user root
conductor plugin config set caddy inventory.groups '["caddy"]'
```

### After Phase 0 (0 config values!)

```bash
# One-time system setup (done once for all plugins)
conductor system config set network.dmz.vlan 10
conductor system config set network.dmz.gateway "10.0.10.254"
conductor system config set network.dmz.subnet "10.0.10.0/24"
conductor system config set vm.defaults.storage "datacenter"
conductor system config set admin.email "admin@example.com"

# Install Caddy (fully automatic - even secrets!)
conductor plugin install caddy
# ✓ TSIG key auto-generated via dns-external plugin function call
# ✓ VMID and IP auto-allocated via IPAM
# ✓ Hostname and zone set from well-known capability (www, dmz)
```

**Reduction: 15 → 0 config values per plugin (100% reduction!)**

---

## Benefits

### User Experience
- **Zero configuration** - Just install and go
- **No IP conflicts** - IPAM prevents overlaps
- **Consistent naming** - Always `www` for web, `auth` for authentication
- **Security enforced** - Public services must be in DMZ

### System Architecture
- **Centralized network config** - Change VLANs once, affects all plugins
- **Capability-driven design** - Well-known capabilities have standard contracts
- **Resource management** - IPAM tracks all allocations
- **Better validation** - Catch zone violations at import time

### Developer Experience
- **Minimal manifests** - Declare capability, get automatic configuration
- **Standard interfaces** - Well-known capabilities have predictable data
- **Less to document** - Plugin just says "I provide public_web"

---

## Risks & Mitigations

### Risk 1: IPAM Complexity

**Risk:** IP allocation system is complex, could have bugs

**Mitigation:**
- Start with simple sequential allocation
- Extensive testing with multiple plugins
- Add manual override: `conductor plugin config set caddy container_ip "10.0.10.50/24"`
- IPAM errors are clear: "No available IPs in network.dmz.subnet (10.0.10.0/24)"

### Risk 2: Well-Known Capability Rigidity

**Risk:** Hardcoded capabilities limit flexibility, unknown capabilities are rejected

**Mitigation:**
- Start with core capabilities that cover 80% of use cases (public_web, dns_external, auth, database)
- Phase 1 can add custom capability registry if demand exists
- Clear error messages guide users to supported capabilities

### Risk 3: Zone Enforcement Too Strict

**Risk:** User can't override zone requirements for well-known capabilities

**Mitigation:**
- Zone requirements exist for security reasons (public_web MUST be DMZ, auth MUST be secure)
- Users who need custom zones should use non-well-known capabilities (rejected in Phase 0, allowed in Phase 1)
- Clear error messages explain security rationale: "public_web requires zone=dmz (internet-facing services must be isolated)"

---

## Success Criteria

Phase 0 Part 4 is successful when:

1. ✅ Caddy plugin installs with ZERO manual configuration
2. ✅ IPAM automatically allocates VMID and IP from zone subnet
3. ✅ Well-known capabilities drive hostname and zone
4. ✅ Zone requirements are validated and enforced
5. ✅ All tests pass (unit + integration)
6. ✅ Documentation explains new configuration model
7. ✅ System config schema includes network zones

---

## Open Questions

### 1. How do we handle IP exhaustion?

**Scenario:** All IPs in network.dmz.subnet (10.0.10.0/24) are allocated

**Options:**
- A) Fail with clear error
- B) Prompt user to expand subnet
- C) Automatically expand to /23

**Recommendation:** Option A (fail with clear error), document subnet planning

---

### 2. Should storage be system-level or plugin-level?

**Current design:** System-level (`vm.defaults.storage`)

**Alternative:** Plugin can override in `resources.vm.storage`

**Recommendation:** System-level only (simplicity)

---

## Related Documents

- [PHASE0_PART4_IMPLEMENTATION_PLAN.md](./PHASE0_PART4_IMPLEMENTATION_PLAN.md) - Caddy implementation
- [FUTURE_IDEAS.md](./FUTURE_IDEAS.md) - VMID auto-allocation, bootstrap wizard
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Variable resolution
- [TECHNICAL_DESIGN_SECURITY_MODEL.md](./TECHNICAL_DESIGN_SECURITY_MODEL.md) - Zone security model

---

## Document History

- **2026-03-07:** Created - Initial configuration simplification design
- **2026-03-07:** Updated - Incorporated well-known capabilities, IPAM, zone-based config
