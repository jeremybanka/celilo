# Phase 0 Part 4: Caddy Web Server Module - Implementation Plan

**Status:** ⚠️ **DEFERRED TO PHASE 1** (see [Retrospective](POST_PHASE0_P4_RETROSPECTIVE.md))
**Created:** 2026-03-07
**Updated:** 2026-03-09
**Original Goal:** Implement zero-configuration module installation with Caddy as first capability consumer
**Actual Implementation:** Foundational improvements (template syntax, command clarity, testing strategy, build system)

---

## ⚠️ IMPORTANT: This Plan Was Not Implemented As Written

**What was actually built in Phase 0 Part 4:**
- ✅ Template variable concatenation with braced syntax (`${self:disk}G`)
- ✅ Command semantic clarity (`conductor package` vs `conductor module build`)
- ✅ Kebab-case naming standardization across all identifiers
- ✅ Two-tier testing strategy (fast/slow integration tests)
- ✅ Working Caddy module with Nix + Ansible build system
- ✅ Path handling improvements for directories with spaces

**What was deferred to Phase 1:**
- ⏳ Well-known capabilities registry
- ⏳ IPAM system (automatic VMID/IP allocation)
- ⏳ Zone-based networking configuration
- ⏳ Cross-module function calls
- ⏳ Module-recommended defaults
- ⏳ Auto-derivation of inventory variables
- ⏳ Zero-configuration module installation

**Why the change:**
During Part 4, we discovered that foundational infrastructure needed significant improvements before tackling zero-configuration features. The templating system had bugs, commands were ambiguous, testing was incomplete, and the build system had path handling issues. Addressing these foundational concerns consumed the sprint and proved to be the right engineering decision.

**See:** [POST_PHASE0_P4_RETROSPECTIVE.md](POST_PHASE0_P4_RETROSPECTIVE.md) for full analysis.

---

## Original Plan (For Reference)

> **Note**: Everything below this line describes the original ambitious plan that was deferred to Phase 1.

---

## Overview

Phase 0 Part 4 implements the **Caddy Web Server module** as the first module to leverage the complete configuration simplification system. This validates:

- **Well-known capabilities** - Automatic hostname/zone assignment
- **Zone-based networking** - Automatic VLAN/gateway/subnet configuration
- **IPAM system** - Automatic VMID and IP allocation
- **Cross-module function calls** - TSIG key generation from dns-external
- **Module-recommended defaults** - VM resources in manifest
- **Capability consumption** - Requires dns_external capability
- **Build system** - Custom Caddy binary compilation

**Result:** Zero manual configuration values. User runs `conductor module install caddy` and it's ready to deploy.

**Source:** [docs/PHASE0_IMPLEMENTATION_PLAN.md](../docs/PHASE0_IMPLEMENTATION_PLAN.md#part-4-third-module---public-web-caddy-weeks-4-5)

---

## Prerequisites

**Completed:**
- ✅ Phase 0 Part 2: Homebridge module
- ✅ Phase 0 Part 2.5: Module packaging (`.netapp` format)
- ✅ Phase 0 Part 3: DNS External module (capability provider)
- ✅ Post-Part 3 validation fixes

**Required for Part 4:**
- DNS External module providing `dns_external` capability
- System configuration for network zones
- Database schema for IPAM allocations

---

## Configuration Simplification Summary

### Before (Manual Configuration - 15 values)

```bash
conductor module config set caddy vmid 2120
conductor module config set caddy hostname web
conductor module config set caddy container_ip "10.0.20.10/24"
conductor module config set caddy gateway "10.0.20.254"
conductor module config set caddy vlan 20
conductor module config set caddy cores 2
conductor module config set caddy memory 2048
conductor module config set caddy storage "datacenter"
conductor module config set caddy rootfs_size "20G"
conductor module config set caddy admin_email "admin@example.com"
conductor module config set caddy primary_domain "example.com"
conductor module config set caddy inventory.hostname web
conductor module config set caddy inventory.ansible_host "10.0.20.10"
conductor module config set caddy inventory.ansible_user root
conductor module config set caddy inventory.groups '["caddy"]'
conductor secret set caddy ddns_tsig_key "base64-key"
```

### After (Zero Configuration!)

```bash
# One-time system setup (applies to ALL modules)
conductor system config set network.dmz.vlan 10
conductor system config set network.dmz.gateway "10.0.10.254"
conductor system config set network.dmz.subnet "10.0.10.0/24"
conductor system config set vm.defaults.storage "datacenter"
conductor system config set admin.email "admin@example.com"

# Install Caddy - everything automatic!
conductor module install caddy

# Build and deploy
conductor module build caddy
conductor module generate caddy
conductor module deploy caddy
```

### Configuration Breakdown

| Variable | Old Approach | New Approach |
|----------|--------------|--------------|
| `hostname` | User input | **Well-known capability** (`public_web` → `www`) |
| `zone` | Implicit | **Well-known capability** (`public_web` → `dmz`) |
| `vmid` | User input | **IPAM auto-allocation** |
| `container_ip` | User input | **IPAM auto-allocation** from zone subnet |
| `vlan` | User input | **Zone-based config** (from `network.dmz.vlan`) |
| `gateway` | User input | **Zone-based config** (from `network.dmz.gateway`) |
| `cores`, `memory`, `rootfs_size` | User input | **Module-recommended defaults** (in manifest) |
| `storage` | User input | **System config** (`vm.defaults.storage`) |
| `admin_email` | User input | **System config** (`admin.email`) |
| `primary_domain` | User input | **Capability-sourced** (from `dns_external`) |
| `inventory.ansible_host` | User input | **Auto-derived** (strip CIDR from `container_ip`) |
| `inventory.ansible_user` | User input | **Auto-derived** (default: `"root"`) |
| `inventory.groups` | User input | **Auto-derived** (`[module_id]`) |
| `ddns_tsig_key` | User input (secret) | **Cross-module function call** (generated by dns-external) |

---

## New Conductor Features Required

### 1. Well-Known Capabilities Registry

**Feature:** Conductor maintains registry of standardized capabilities with predefined hostnames, zones, and schemas.

**File:** `src/capabilities/well-known.ts` (new)

**Implementation:**
```typescript
export interface WellKnownCapability {
  canonical_hostname: string;
  required_zone: 'dmz' | 'app' | 'secure';
  zone_enforced: boolean;  // Always true
  data_schema: Record<string, unknown>;
}

export const WELL_KNOWN_CAPABILITIES: Record<string, WellKnownCapability> = {
  public_web: {
    canonical_hostname: 'www',
    required_zone: 'dmz',
    zone_enforced: true,  // Cannot be overridden
    data_schema: {
      server: {
        ip: { primary: '$self:container_ip' },
        port: 443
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
  }
};

export function isWellKnown(capabilityName: string): boolean;
export function getWellKnownCapability(name: string): WellKnownCapability;
export function validateZoneRequirement(capability: string, zone: string): ValidationResult;
```

**Validation:**
- Module declares `provides: capabilities: - name: public_web`
- Conductor checks if `public_web` is well-known
- If yes: auto-set hostname=`www`, zone=`dmz`, enforce zone requirement
- If no: **ERROR - halt import** (only well-known capabilities permitted in Phase 0)

---

### 2. IPAM System (IP Address Management)

**Feature:** Automatically allocate VMID and container IP from zone subnet.

**Files:**
- `src/ipam/allocator.ts` (new)
- `src/ipam/subnet-parser.ts` (new)

**Database Migration:**
```sql
CREATE TABLE ip_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module_id TEXT NOT NULL,
  vmid INTEGER NOT NULL UNIQUE,
  container_ip TEXT NOT NULL UNIQUE,  -- CIDR format
  zone TEXT NOT NULL,  -- dmz, app, secure
  allocated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
);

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

**Functions:**
```typescript
export interface IPAMAllocation {
  vmid: number;
  container_ip: string;  // CIDR format
}

export async function allocateResources(
  moduleId: string,
  zone: 'dmz' | 'app' | 'secure',
  db: Database
): Promise<IPAMAllocation> {
  // Allocate VMID
  const vmid = await allocateVMID(db);

  // Allocate IP from zone subnet
  const subnet = await getSystemConfig(`network.${zone}.subnet`, db);
  const container_ip = await allocateIPFromSubnet(subnet, zone, db);

  // Record allocations
  await recordAllocation(moduleId, vmid, container_ip, zone, db);

  return { vmid, container_ip };
}

async function allocateIPFromSubnet(
  subnet: string,  // e.g., "10.0.10.0/24"
  zone: string,
  db: Database
): Promise<string> {
  const [network, maskBits] = subnet.split('/');
  const [a, b, c, d] = network.split('.').map(Number);

  // Get allocated and reserved IPs
  const allocatedIPs = await getAllocatedIPsInSubnet(subnet, db);
  const reservedIPs = await getReservedIPsInSubnet(subnet, zone, db);

  // Find first available IP (start from .10, reserve .1-.9 for infrastructure)
  for (let lastOctet = 10; lastOctet < 254; lastOctet++) {
    const candidateIP = `${a}.${b}.${c}.${lastOctet}/${maskBits}`;
    if (!allocatedIPs.includes(candidateIP) && !reservedIPs.includes(candidateIP)) {
      return candidateIP;
    }
  }

  throw new Error(`No available IPs in subnet ${subnet}`);
}

// IP Reservation CLI commands
export async function reserveIP(
  ip: string,
  zone: string,
  reason: string,
  db: Database
): Promise<void>;

export async function unreserveIP(ip: string, zone: string, db: Database): Promise<void>;
export async function listReservations(db: Database): Promise<IPReservation[]>;
```

**CLI Commands:**
```bash
conductor ipam reserve 10.0.10.5 --zone dmz --reason "External load balancer"
conductor ipam list-reservations
conductor ipam unreserve 10.0.10.5
```

**Why Phase 0 (Cannot Defer):**
- Caddy requires zone-based IP allocation
- Manual IP assignment conflicts with zone-based architecture
- IPAM prevents IP conflicts and subnet management errors
- Foundation for zero-config installation

---

### 3. Zone-Based Network Configuration

**Feature:** Extend system config schema to support zone-based network settings.

**File:** `conductor/schemas/system_config.json`

**Add:**
```json
{
  "properties": {
    "network.dmz.vlan": { "type": "integer", "minimum": 1, "maximum": 4094 },
    "network.dmz.gateway": {
      "type": "string",
      "pattern": "^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$"
    },
    "network.dmz.subnet": {
      "type": "string",
      "pattern": "^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}/\\d{1,2}$"
    },
    "network.app.vlan": { "type": "integer", "minimum": 1, "maximum": 4094 },
    "network.app.gateway": { "type": "string" },
    "network.app.subnet": { "type": "string" },
    "network.secure.vlan": { "type": "integer", "minimum": 1, "maximum": 4094 },
    "network.secure.gateway": { "type": "string" },
    "network.secure.subnet": { "type": "string" },
    "vm.defaults.storage": { "type": "string", "default": "datacenter" },
    "admin.email": { "type": "string", "format": "email" }
  }
}
```

**Variable Resolution:**
When module provides `public_web` capability:
1. Conductor sets `zone = 'dmz'` (from well-known registry)
2. Variable resolver loads `network.dmz.vlan`, `network.dmz.gateway` from system config
3. IPAM allocates `container_ip` from `network.dmz.subnet`

---

### 4. Cross-Module Function Calls

**Feature:** Modules can call functions on other modules to get configuration data (e.g., TSIG key generation).

**Files:**
- `src/services/cross-module-data-manager.ts` (new)
- `src/api/module-functions.ts` (new tRPC router)

**Manifest Example (Caddy):**
```yaml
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
```

**Manifest Example (dns-external):**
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
              key_name: { type: string }
              algorithm: { type: string, enum: ["hmac-sha256", "hmac-sha512"] }
          output_schema:
            type: object
            properties:
              tsig_secret: { type: secret }
```

**Workflow:**
1. During Caddy installation (configuration phase)
2. CrossModuleDataManager sees `requires_function_calls`
3. Looks up which module provides `dns_external` capability (finds: dns-external)
4. Extracts function API endpoint from capability data
5. Calls dns-external's tRPC endpoint: `POST /functions/generate_tsig_key`
6. dns-external generates TSIG key (or returns existing if already created)
7. Returns `{ "tsig_secret": "base64-encoded-key" }`
8. Conductor stores as encrypted secret: `ddns_tsig_key`
9. Both Caddy and dns-external use same key

**dns-external Module Updates:**
- Add `capability_functions` capability to manifest
- Implement `generate_tsig_key` function in tRPC API
- Function generates base64-encoded TSIG key or retrieves existing from secrets

**CrossModuleDataManager Implementation:**
```typescript
export interface FunctionCallRequest {
  capability: string;
  function: string;
  phase: 'configuration' | 'pre_deploy' | 'post_deploy';
  parameters: Record<string, unknown>;
  returns: Record<string, FunctionCallReturn>;
}

export interface FunctionCallReturn {
  store_as: string;
  type: 'string' | 'secret';
}

export async function executeFunctionCalls(
  moduleId: string,
  functionCalls: FunctionCallRequest[],
  phase: string,
  db: Database
): Promise<void> {
  for (const call of functionCalls.filter(c => c.phase === phase)) {
    // Find provider module
    const provider = await getCapabilityProvider(call.capability, db);

    // Resolve parameters
    const resolvedParams = await resolveVariables(call.parameters, moduleId, db);

    // Call provider's function via tRPC
    const result = await callModuleFunction(provider.id, call.function, resolvedParams);

    // Store returned values
    for (const [key, value] of Object.entries(result)) {
      const returnSpec = call.returns[key];
      if (returnSpec.type === 'secret') {
        await setModuleSecret(moduleId, returnSpec.store_as, value as string, db);
      } else {
        await setModuleConfig(moduleId, returnSpec.store_as, value, db);
      }
    }
  }
}
```

---

### 5. Module-Recommended Defaults

**Feature:** Modules declare recommended VM resources in manifest, user can override if needed.

**File:** `src/manifest/schema.ts`

**Extend:**
```typescript
export const VMResourcesSchema = z.object({
  cores: z.number().int().min(1).max(128).default(1),
  memory: z.number().int().min(512).max(524288).default(1024),
  rootfs_size: z.string().regex(/^\d+[GMK]$/).default('20G')
});

export const ModuleManifestSchema = z.object({
  // ... existing fields
  resources: z.object({
    vm: VMResourcesSchema.optional()
  }).optional()
});
```

**Variable Resolution:**
When generating templates, if user hasn't set `cores`, use `manifest.resources.vm.cores` value.

---

### 6. Auto-Derivation

**Feature:** Automatically derive inventory variables from other configuration.

**Implementation in `buildVariableContext()`:**
```typescript
// Auto-derive inventory variables
context.inventory = {
  ansible_host: stripCIDR(context.self.container_ip),
  ansible_user: 'root',
  groups: [moduleId]
};

// hostname used directly in inventory (no separate inventory.hostname)
```

---

### 7. Build System

**Feature:** Module can provide `flake.nix` and build playbook for custom software compilation.

**Design Document:** [TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md](./TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md)

**Manifest:**
```yaml
build:
  required: true
  environment: nix
  playbook: build/playbook.yml
  artifacts:
    - path: ~/caddy-build/caddy-linux-amd64
      arch: amd64
      os: linux
```

**CLI:**
```bash
conductor module build caddy  # Compiles Caddy with RFC2136 provider
```

**Implementation:** See TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md for complete specification.

---

## Caddy Module Structure

```
modules/caddy/
├── manifest.yml              # Simplified manifest (0 user config!)
├── README.md
├── flake.nix                 # Nix environment for build
├── build/
│   └── playbook.yml          # Build Caddy with xcaddy
├── terraform/
│   ├── main.tf.tpl
│   ├── variables.tf.tpl
│   └── outputs.tf.tpl
└── ansible/
    ├── playbook.yml
    └── roles/caddy/
        ├── tasks/main.yml
        ├── templates/
        │   ├── Caddyfile.j2       # RFC2136 ACME config
        │   └── hello.html.j2      # Hello world page
        └── handlers/main.yml
```

---

## Caddy Manifest (Simplified)

```yaml
id: caddy
name: Caddy Web Server
version: 1.0.0
description: Reverse proxy with automatic HTTPS via ACME DNS-01 challenges

# Well-known capability (drives hostname, zone, data schema)
provides:
  capabilities:
    - name: public_web  # Conductor knows: hostname=www, zone=dmz
      version: 1.0.0

# Capability dependencies
requires:
  capabilities:
    - name: dns_external  # For ACME DNS-01 challenges
      version: "^1.0.0"

# Module-recommended VM resources (user can override)
resources:
  vm:
    cores: 2
    memory: 2048
    rootfs_size: "20G"

# Build system
build:
  required: true
  environment: nix
  playbook: build/playbook.yml
  artifacts:
    - path: ~/caddy-build/caddy-linux-amd64
      arch: amd64
      os: linux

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

# Cross-module function calls (TSIG key from dns-external)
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
        type: secret

# Generated resources
resources:
  terraform:
    - main.tf.tpl
    - variables.tf.tpl
    - outputs.tf.tpl
  ansible:
    - playbook.yml

ansible:
  collections:
    - name: community.general
      version: ">=8.0.0"
      modules_used:
        - timezone
        - capabilities
      reason: "System timezone and binary capabilities configuration"
```

**What's NOT in manifest (all automatic):**
- ❌ `hostname` - from well-known capability (`public_web` → `www`)
- ❌ `zone` - from well-known capability (`public_web` → `dmz`)
- ❌ `vlan` - from zone config (`network.dmz.vlan`)
- ❌ `gateway` - from zone config (`network.dmz.gateway`)
- ❌ `vmid` - IPAM auto-allocation
- ❌ `container_ip` - IPAM auto-allocation from zone subnet
- ❌ `storage` - system config (`vm.defaults.storage`)
- ❌ `inventory.*` - all auto-derived
- ❌ User secrets - TSIG key auto-generated via function call

---

## Caddyfile Template (with Hello World)

**ansible/roles/caddy/templates/Caddyfile.j2:**

```caddyfile
# Automatic HTTPS for all domains via ACME DNS-01
*.{{ primary_domain }}, {{ primary_domain }} {
    tls {
        issuer acme {
            dns rfc2136 {
                server {{ dns_server_ip }}:{{ dns_server_port }}
                key_name {{ tsig_key_name }}
                key_alg {{ tsig_algorithm }}
                key {env.DDNS_TSIG_KEY}
            }
            resolvers 1.1.1.1 8.8.8.8
        }
    }
}

# Hello world page (proves Caddy works standalone)
hello.{{ primary_domain }} {
    root * /var/www/hello
    file_server
}

# Reverse proxy configuration for other services
# (Other modules will add their own proxy rules via Conductor)
```

**ansible/roles/caddy/templates/hello.html.j2:**

```html
<!DOCTYPE html>
<html>
<head>
    <title>Conductor - Caddy Ready</title>
    <style>
        body {
            font-family: system-ui, sans-serif;
            max-width: 600px;
            margin: 100px auto;
            padding: 20px;
            text-align: center;
        }
        h1 { color: #1e88e5; }
        .status { color: #4caf50; font-size: 1.2em; }
    </style>
</head>
<body>
    <h1>Hello from Conductor!</h1>
    <p class="status">✓ Caddy Web Server is running</p>
    <p>Domain: <strong>hello.{{ primary_domain }}</strong></p>
    <p>HTTPS: <strong>{{ "Enabled via ACME DNS-01" }}</strong></p>
    <p>Deployed by: <strong>Conductor</strong></p>
</body>
</html>
```

**Deployment task:**
```yaml
- name: Ensure /var/www/hello directory exists
  ansible.builtin.file:
    path: /var/www/hello
    state: directory
    mode: "0755"
    owner: caddy
    group: caddy

- name: Deploy hello world page
  ansible.builtin.template:
    src: hello.html.j2
    dest: /var/www/hello/index.html
    owner: caddy
    group: caddy
    mode: "0644"
```

---

## Implementation Tasks

### Task 1: Well-Known Capabilities Registry

**File:** `src/capabilities/well-known.ts` (new)

**Implement:**
- `WELL_KNOWN_CAPABILITIES` object with `public_web`, `dns_external`
- `isWellKnown()` - check if capability is well-known
- `getWellKnownCapability()` - get capability metadata
- `validateZoneRequirement()` - ensure zone matches requirement

**Tests:** `src/capabilities/well-known.test.ts`
- Validate `public_web` requires zone=dmz
- Validate unknown capabilities are rejected
- Validate zone enforcement

---

### Task 2: IPAM System

**Files:**
- `src/ipam/allocator.ts` (new)
- `src/ipam/subnet-parser.ts` (new)
- `src/ipam/reservations.ts` (new)

**Database Migration:** `src/db/migrations/NNNN_add_ipam.ts`

**Functions:**
- `allocateResources()` - allocate VMID and IP
- `allocateVMID()` - get next available VMID
- `allocateIPFromSubnet()` - get next available IP in zone subnet
- `reserveIP()`, `unreserveIP()`, `listReservations()` - IP reservation management

**Tests:** `src/ipam/allocator.test.ts`
- Allocate sequential IPs
- Skip reserved IPs
- Handle subnet exhaustion
- VMID allocation
- IP reservation CRUD

---

### Task 3: Zone-Based Network Configuration

**File:** `conductor/schemas/system_config.json`

**Changes:**
- Add `network.{zone}.*` properties
- Add `vm.defaults.*` properties
- Add `admin.email` property

**Tests:** `src/config/system-config.test.ts`
- Validate zone config schema
- Load zone settings
- Handle missing zone config

---

### Task 4: Cross-Module Function Calls

**Files:**
- `src/services/cross-module-data-manager.ts` (new)
- `src/api/module-functions.ts` (new tRPC router)

**Functions:**
- `executeFunctionCalls()` - execute function calls during module lifecycle
- `getCapabilityProvider()` - find module providing capability
- `callModuleFunction()` - invoke function via tRPC

**dns-external Updates:**
- Add `capability_functions` to manifest
- Implement `generate_tsig_key` function
- Create tRPC endpoint for function calls

**Tests:**
- Function call workflow
- TSIG key generation
- Secret encryption
- Error handling (provider not found)

---

### Task 5: Module-Recommended Defaults

**File:** `src/manifest/schema.ts`

**Changes:**
- Add `VMResourcesSchema`
- Add `resources.vm` to `ModuleManifestSchema`

**Variable Resolution:**
- Update `buildVariableContext()` to apply module defaults

**Tests:**
- Module defaults applied
- User overrides work
- Fallback to system defaults

---

### Task 6: Auto-Derivation

**File:** `src/variables/resolver.ts`

**Changes:**
- Auto-derive `inventory.ansible_host` from `container_ip`
- Auto-derive `inventory.ansible_user` (default: "root")
- Auto-derive `inventory.groups` from module ID
- Use `hostname` directly in inventory (no separate `inventory.hostname`)

**Tests:**
- CIDR stripping for ansible_host
- Default ansible_user
- Groups from module ID

---

### Task 7: Build System

**Files:**
- `src/services/module-build.ts` (new)
- `src/cli/commands/module-build.ts` (new)
- Database migration for `module_builds` table

**Functions:**
- `buildModule()` - execute build with Nix + Ansible
- `verifyBuildArtifacts()` - check artifacts exist
- `getModuleBuildStatus()` - query build status

**Tests:**
- Build workflow
- Artifact verification
- Nix environment detection

**See:** [TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md](./TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md)

---

### Task 8: Create Caddy Module

**Files:**
- `modules/caddy/manifest.yml` (simplified as shown above)
- `modules/caddy/flake.nix` (Nix environment)
- `modules/caddy/build/playbook.yml` (Caddy build)
- `modules/caddy/terraform/*.tpl`
- `modules/caddy/ansible/playbook.yml`
- `modules/caddy/ansible/roles/caddy/tasks/main.yml`
- `modules/caddy/ansible/roles/caddy/templates/Caddyfile.j2`
- `modules/caddy/ansible/roles/caddy/templates/hello.html.j2`
- `modules/caddy/README.md`

**Reference Implementation:**
- Convert from `reference_implementation/ansible/roles/web_server/`
- Match Ansible structure and task sequence
- Use ACME DNS-01 configuration from reference

---

### Task 9: Integration Tests

**File:** `test-integration.ts` (extend)

**Test Cases:**
1. Import Caddy module (verify well-known capability validated)
2. Verify IPAM allocations (VMID, IP)
3. Verify zone-based config (VLAN, gateway from system config)
4. Verify TSIG key generation via function call
5. Build Caddy module
6. Generate Caddy templates
7. Verify capability variable resolution in host_vars
8. Verify hello world page template
9. Compare against golden files

**Test Workflow:**
```typescript
// System setup
runCommand(`${CLI} system config set network.dmz.vlan 10`);
runCommand(`${CLI} system config set network.dmz.gateway "10.0.10.254"`);
runCommand(`${CLI} system config set network.dmz.subnet "10.0.10.0/24"`);
runCommand(`${CLI} system config set vm.defaults.storage "datacenter"`);
runCommand(`${CLI} system config set admin.email "admin@example.com"`);

// Import Caddy (automatic configuration)
runCommand(`${CLI} module import /path/to/modules/caddy`);

// Verify allocations
const module = await getModule('caddy', db);
assert(module.config.vmid === 2110, 'VMID auto-allocated');
assert(module.config.container_ip === '10.0.10.10/24', 'IP auto-allocated');
assert(module.config.hostname === 'www', 'Hostname from capability');
assert(module.config.zone === 'dmz', 'Zone from capability');

// Verify TSIG key generated
const tsigKey = await getModuleSecret('caddy', 'ddns_tsig_key', db);
assert(tsigKey, 'TSIG key generated via function call');

// Build
runCommand(`${CLI} module build caddy`);
assert(fs.existsSync('~/caddy-build/caddy-linux-amd64'), 'Caddy binary built');

// Generate
runCommand(`${CLI} module generate caddy --output ${OUTPUT_PATH}`);

// Verify generated files
const hostVars = await readFile(`${OUTPUT_PATH}/ansible/inventory/host_vars/www.yml`);
assertContains(hostVars, 'dns_server_ip: 192.0.2.20', 'DNS server IP resolved');
assertContains(hostVars, 'primary_domain: example.net', 'Domain from capability');

const caddyfile = await readFile(`${OUTPUT_PATH}/ansible/roles/caddy/templates/Caddyfile.j2`);
assertContains(caddyfile, 'hello.{{ primary_domain }}', 'Hello world page configured');
assertContains(caddyfile, 'dns rfc2136', 'RFC2136 DNS provider configured');
```

---

### Task 10: Update Test Fixtures

**File:** `test-fixtures/test-values.yml` (extend)

**Add:**
```yaml
system_config:
  network.dmz.vlan: 10
  network.dmz.gateway: "10.0.10.254"
  network.dmz.subnet: "10.0.10.0/24"
  vm.defaults.storage: "datacenter"
  admin.email: "admin@example.net"

modules:
  caddy:
    # No manual configuration - all automatic!
    # VMID and IP allocated by IPAM
    # Hostname and zone from well-known capability
    # TSIG key generated by dns-external function call
```

---

### Task 11: Generate Golden Files

**Command:**
```bash
bun run generate-golden-files.ts
```

**Output:**
- `test-fixtures/golden/caddy/terraform/main.tf`
- `test-fixtures/golden/caddy/ansible/playbook.yml`
- `test-fixtures/golden/caddy/ansible/inventory/hosts.ini`
- `test-fixtures/golden/caddy/ansible/inventory/host_vars/www.yml`
- `test-fixtures/golden/caddy/ansible/roles/caddy/tasks/main.yml`
- `test-fixtures/golden/caddy/ansible/roles/caddy/templates/Caddyfile.j2`
- `test-fixtures/golden/caddy/ansible/roles/caddy/templates/hello.html.j2`

---

### Task 12: Documentation Updates

**Files to Update:**

1. **design/TECHNICAL_DESIGN_MODULE_LIFECYCLE.md**
   - Add section: "Well-Known Capabilities"
   - Add section: "IPAM System"
   - Add section: "Zone-Based Network Configuration"
   - Add section: "Cross-Module Function Calls" (already exists, verify completeness)
   - Update variable resolution examples

2. **design/MODULE_DEVELOPMENT_GUIDE.md**
   - Add section: "Using Well-Known Capabilities"
   - Add section: "Requesting Function Calls from Other Modules"
   - Add section: "Module Build System"
   - Document zero-config module pattern

3. **conductor/modules/caddy/README.md**
   - Document zero-config installation
   - Explain dependency on dns-external
   - Document ACME DNS-01 challenge setup
   - Provide example deployment workflow
   - Document hello world page

4. **design/CONFIGURATION_SIMPLIFICATION_DESIGN.md**
   - Mark as implemented (reference PHASE0_PART4)

---

## Validation Checklist

Before marking Part 4 complete:

**Core Features:**
- [ ] Well-known capabilities registry implemented
- [ ] IPAM system operational (VMID and IP allocation)
- [ ] Zone-based network configuration works
- [ ] Cross-module function calls work (TSIG key generation)
- [ ] Module-recommended defaults applied
- [ ] Auto-derivation works (inventory.*)
- [ ] Build system operational (Caddy compiles)

**Module Implementation:**
- [ ] Caddy module manifest valid (0 user config values)
- [ ] Caddy module imports successfully
- [ ] Caddy module builds successfully (binary created)
- [ ] Caddy module generates successfully
- [ ] Generated code matches reference implementation structure
- [ ] Hello world page template included
- [ ] Capability variables resolve in generated templates

**Testing:**
- [ ] Unit tests pass (308+ tests)
- [ ] Integration tests pass (all existing + new Caddy tests)
- [ ] Golden file comparison passes
- [ ] Ansible-lint validation passes
- [ ] Terraform syntax validation passes

**Documentation:**
- [ ] TECHNICAL_DESIGN_MODULE_LIFECYCLE.md updated
- [ ] MODULE_DEVELOPMENT_GUIDE.md updated
- [ ] TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md complete
- [ ] Caddy module README.md complete
- [ ] Integration test workflow documented

**Data Validation:**
- [ ] DNS External capability data available in DB
- [ ] Caddy resolves correct DNS server IP from capability
- [ ] Caddy resolves correct primary domain from capability
- [ ] TSIG key generated and shared between modules
- [ ] Generated host_vars contains capability-sourced values
- [ ] IPAM allocations recorded in database

---

## Success Criteria

Phase 0 Part 4 is complete when:

1. ✅ Caddy module installs with **ZERO manual configuration**
2. ✅ IPAM automatically allocates VMID and IP from zone subnet
3. ✅ Well-known capabilities drive hostname and zone
4. ✅ Zone requirements validated and enforced
5. ✅ TSIG key auto-generated via cross-module function call
6. ✅ Caddy builds successfully with custom DNS provider
7. ✅ Hello world page accessible at `hello.${primary_domain}`
8. ✅ All tests pass (unit + integration)
9. ✅ Generated code matches reference implementation semantically
10. ✅ Documentation updated and complete

**Goal:** Validate zero-configuration module installation pattern and complete configuration simplification system.

---

## Open Questions

### 1. Capability Version Conflicts

**Question:** What if multiple modules require different versions of the same capability?

**Options:**
- **Option A:** Fail validation, require user to resolve manually
- **Option B:** Use semver intersection (install version that satisfies both)

**Recommendation:** Option A for Phase 0

---

### 2. Capability Data Mutation

**Question:** What if capability provider updates its data? Does consumer need to regenerate?

**Options:**
- **Option A:** Manual regeneration required (`conductor module generate caddy`)
- **Option B:** Track capability dependencies, auto-mark consumers as stale

**Recommendation:** Option A for Phase 0, Option B for Phase 1

---

### 3. Circular Dependency Detection

**Question:** How do we detect and prevent circular dependencies?

**Solution:** Implement dependency graph validation during import

---

## Risks & Mitigations

### Risk 1: IPAM Complexity

**Risk:** IP allocation system could have bugs, IP conflicts

**Mitigation:**
- Start with simple sequential allocation
- Extensive testing with multiple modules
- Manual override available: `conductor module config set caddy container_ip "10.0.10.50/24"`
- IP reservation system for infrastructure

### Risk 2: Build System Reliability

**Risk:** Nix environment or build scripts could fail on different platforms

**Mitigation:**
- Test on Linux and macOS
- Comprehensive error messages
- Fallback to system environment if Nix unavailable
- Document build requirements

### Risk 3: Well-Known Capability Rigidity

**Risk:** Hardcoded capabilities limit flexibility

**Mitigation:**
- Start with core capabilities covering 80% of use cases
- Phase 1 can add custom capability registry
- Clear error messages for unknown capabilities

---

## Timeline Estimate

**Total:** 2-3 weeks

**Week 1:**
- Days 1-2: Well-known capabilities registry + IPAM system
- Days 3-4: Zone-based network config + cross-module function calls
- Day 5: Module-recommended defaults + auto-derivation

**Week 2:**
- Days 1-2: Build system implementation
- Days 3-4: Create Caddy module (manifest, build, Ansible, Terraform)
- Day 5: Integration tests

**Week 3:**
- Days 1-2: Golden files + test fixture updates
- Days 3-4: Documentation updates
- Day 5: Validation and final testing

---

## Next Steps (Phase 0 Part 5)

After Part 4 is complete:

**Phase 0 Part 5: Additional Capability Consumers**
- DNS Internal (Unbound) module
- Demonstrates multiple modules consuming same capability
- Validates capability pattern scales beyond one consumer

---

## Related Documents

- [CONFIGURATION_SIMPLIFICATION_DESIGN.md](./CONFIGURATION_SIMPLIFICATION_DESIGN.md) - Configuration simplification design
- [TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md](./TECHNICAL_DESIGN_MODULE_BUILD_SYSTEM.md) - Module build system design
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Module lifecycle management
- [FUTURE_IDEAS.md](./FUTURE_IDEAS.md) - Deferred features (variable grouping, etc.)

---

## Document History

- **2026-03-07:** Created - Based on docs/PHASE0_IMPLEMENTATION_PLAN.md Part 4 section
- **2026-03-07:** Updated - Incorporated configuration simplification, well-known capabilities, IPAM, build system
