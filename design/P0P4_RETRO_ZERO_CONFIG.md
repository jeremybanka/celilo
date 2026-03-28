# Zero-Configuration Systems Design

**Created**: 2026-03-09
**Status**: 📋 Design Draft
**Goal**: Reduce module configuration from 15+ commands to zero for standard modules

---

## Context

**Problem**: Module installation currently requires 15-17 manual configuration commands per module. This creates friction and increases the chance of configuration errors.

**Current State**:
- IPAM system implemented but not integrated into user workflow
- Well-known capabilities registry exists but doesn't auto-assign hostnames/zones
- Zone-based networking config exists but modules must manually specify VLAN/gateway
- Users manually set: vmid, hostname, container_ip, gateway, vlan, cores, memory, etc.

**Goal**: Design zero-configuration module installation where:
- `conductor module import caddy` → automatically gets hostname, zone, VMID, IP, network config
- System derives values from well-known capability patterns
- Users only configure app-specific settings (API keys, domain names, etc.)
- Infrastructure values (vmid, IPs, VLANs) are managed automatically

---

## Current State Analysis

### IPAM System (✅ Already Implemented)

**Location**: `src/ipam/allocator.ts`

**Functions**:
- `allocateResources(moduleId, zone, db)` → `{ vmid, containerIp }`
- `allocateVMID(db)` - Sequential from 2100
- `allocateIPFromSubnet(subnet, zone, db)` - Next available from zone subnet (skips .1-.9 reserved)
- `deallocateResources(moduleId, db)` - Cleanup on module removal

**Database**:
- `ipAllocations` table tracks moduleId → vmid + containerIp + zone
- `ipReservations` table for infrastructure IPs
- Unique constraints prevent double-allocation

**Status**: ✅ **Working but not integrated into user workflow**

---

### Well-Known Capabilities Registry (✅ Exists)

**Location**: `src/capabilities/well-known.ts`

**Registry**:
```typescript
WELL_KNOWN_CAPABILITIES = {
  public_web: {
    canonical_hostname: 'www',
    required_zone: 'dmz',
    zone_enforced: true
  },
  dns_external: {
    canonical_hostname: 'dns-ext',
    required_zone: 'external',
    zone_enforced: true
  },
  dns_internal: {
    canonical_hostname: 'dns-int',
    required_zone: 'app',
    zone_enforced: true
  },
  auth: {
    canonical_hostname: 'auth',
    required_zone: 'secure',
    zone_enforced: true
  },
  database: {
    canonical_hostname: 'db',
    required_zone: 'secure',
    zone_enforced: true
  }
}
```

**Status**: ✅ **Registry exists but doesn't auto-assign during import**

---

### Zone-Based Networking (✅ Config Schema Exists)

**System Config**: `network.{zone}.vlan`, `network.{zone}.gateway`, `network.{zone}.subnet`

**Zones**:
- `dmz` - Public-facing services (VLAN 10, 10.0.10.0/24)
- `app` - Internal services (VLAN 20, 10.0.20.0/24)
- `secure` - Auth/DB (VLAN 30, 10.0.30.0/24)
- `home` - Transit network between home-lab and external (VLAN 192, 192.168.0.0/24)
  - Default gateway: 192.168.0.1 (ISP firewall)
  - Homelab gateway: 192.168.0.254 (home-lab firewall)
  - Used for modules like homebridge that bridge home and lab networks
- `external` - Cloud/VPS (internet-hosted)

**Example System Config**:
```yaml
system:
  network:
    dmz:
      bridge: "vmbr0"
      vlan: 10
      gateway: "10.0.10.1"
      subnet: "10.0.10.0/24"
    home:
      bridge: "vmbr192"
      vlan: 192
      gateway: "192.168.0.254"  # To reach homelab
      default_gateway: "192.168.0.1"  # ISP firewall (internet)
      subnet: "192.168.0.0/24"
```

**Status**: ✅ **Schema exists but modules must manually copy values**

---

### Current Manual Configuration Example

**Caddy Module Today** (15+ commands):
```bash
conductor module import caddy
conductor module config set caddy vmid 2120
conductor module config set caddy hostname www
conductor module config set caddy container_ip "10.0.10.10/24"
conductor module config set caddy gateway "10.0.10.254"
conductor module config set caddy vlan 10
conductor module config set caddy cores 2
conductor module config set caddy memory 2048
conductor module config set caddy storage "datacenter"
conductor module config set caddy rootfs_size "8G"
conductor module config set caddy target_node "pve"
conductor module config set caddy bridge "vmbr0"
conductor module config set caddy subnet "10.0.10.0/24"
# ... plus app-specific config
conductor module generate caddy
```

---

## Zero-Configuration Design

### Architecture Overview

User Action:
  conductor module import caddy
  conductor module generate caddy

Detection Layer:
  1. Check if module provides well-known capability (public_web)
  2. Determine if module needs IPAM allocation (variable has `source: $system.ipam.*`)
  3. Check for VM resource defaults in manifest (resources.vm)

Auto-Assignment (Generate):
  1. Well-Known → hostname="www", zone="dmz"
  2. VM Defaults → cores=2, memory=2048, storage="datacenter"
  3. IPAM → vmid=2120, container_ip="10.0.10.10/24"
  4. Zone Network → gateway="10.0.10.254", vlan=10, subnet="10.0.10.0/24"

Result:
  Module fully configured and templates generated
  User only sets app-specific values (if any)

---

## System 1: IPAM Auto-Allocation (Integration)

### Current Implementation

**Status**: Already implemented, needs workflow integration

**Location**: `src/ipam/allocator.ts`

**Capabilities**:
- VMID: Sequential allocation starting at 2100
  - Respects reserved VMIDs (manual registration for existing VMs)
- IP: Next available from zone subnet
  - Respects reserved IPs (.1-.9 infrastructure)
- Reservation: Reserve infrastructure IPs and VMIDs
- Deallocation: Cleanup on module removal

### Integration Design

**Option A: Allocate During Import**
- **Trigger**: When module manifest has `source: $system.ipam.*` variables
- **Timing**: After module registered, before config validation
- **Benefit**: Module immediately configured, no separate command needed
- **Risks**:
  - Allocations persist even if module never generated/deployed
  - IPAM table grows with unused entries
  - Requires manual cleanup if user abandons module after import
  - IP/VMID exhaustion from abandoned experiments

**Option B: Allocate During Generation** (✅ Recommended)
- **Trigger**: When `module generate` runs and variables have `source: $system.ipam.*`
- **Timing**: During variable resolution, before template generation
- **Benefit**: Only allocates when module actually used
- **Implementation**: Transactional allocation
  1. Scan all variables for IPAM allocation requests
  2. Attempt to allocate all required resources (VMIDs, IPs)
  3. If ANY allocation fails, deallocate all and fail generation
  4. If all allocations succeed, proceed with template generation
  5. Store allocations only after successful generation
- **Risk Mitigation**: Single-phase transaction - either all resources allocated or none

**Recommendation**: **Option B** - Allocation only when committed to deployment, cleaner failure semantics, no wasted resources

### Implementation

**Integration Point**: `src/variables/context.ts` during `buildResolutionContext()`

```typescript
// Scan variables for IPAM allocation requests
const ipamRequests = manifest.variables.declares.filter(v =>
  v.source?.startsWith('$system.ipam')
);

if (ipamRequests.length > 0) {
  const allocations: Map<string, any> = new Map();

  try {
    // Attempt to allocate all resources
    for (const variable of ipamRequests) {
      if (variable.source === '$system.ipam.vmid') {
        const vmid = await allocateVMID(db);
        allocations.set(variable.name, vmid);
      } else if (variable.source?.match(/\$system\.ipam\.(\w+)\.ip/)) {
        const zone = RegExp.$1;
        const subnet = await getSystemConfig(`network.${zone}.subnet`);
        const ip = await allocateIPFromSubnet(subnet, zone, db);
        allocations.set(variable.name, ip);
      }
    }

    // All allocations succeeded - store them
    for (const [name, value] of allocations) {
      context.self[name] = value;
      await setModuleConfigValue(moduleId, name, value);
    }
  } catch (error) {
    // Any allocation failed - rollback all
    for (const [name, value] of allocations) {
      if (variable.source === '$system.ipam.vmid') {
        await deallocateVMID(value, db);
      } else {
        await deallocateIP(value, zone, db);
      }
    }
    throw new Error(`IPAM allocation failed: ${error.message}`);
  }
}
```

### CLI Commands (New)

```bash
# IP allocation management
conductor ipam list-allocations              # Show all IP/VMID allocations
conductor ipam ip reserve <ip-range> --zone <zone> --reason <reason>
conductor ipam ip unreserve <ip-or-range> --zone <zone>
conductor ipam ip list-reservations

# VMID allocation management
conductor ipam vmid reserve <vmid-or-range> --reason <reason>
conductor ipam vmid unreserve <vmid-or-range>
conductor ipam vmid list-reservations
```

---

## System 2: Zone-Based Networking (Auto-Derivation)

### Goal

Automatically populate gateway, vlan, subnet from system config based on module's zone.

### Auto-Derivation Logic

**Trigger**: When module config is built for generation

**Process**:
1. Determine module's zone (from well-known capability or allocation)
2. Fetch system config `network.{zone}.*`
3. Auto-populate if not manually set:
   - `gateway` ← `network.{zone}.gateway`
   - `default_gateway` ← `network.{zone}.default_gateway` (if exists, e.g., home zone)
   - `vlan` ← `network.{zone}.vlan`
   - `subnet` ← `network.{zone}.subnet`
   - `bridge` ← `network.{zone}.bridge`

### Implementation

**Location**: `src/variables/context.ts` in `buildResolutionContext()`

```typescript
// After loading module config
const zone = context.self.zone || deriveZoneFromCapability(manifest);

if (zone && zone !== 'external') {
  const zoneConfig = await getSystemConfig(`network.${zone}`);

  // Auto-populate if not explicitly set by user
  if (!context.self.gateway) {
    context.self.gateway = zoneConfig.gateway;
  }
  if (!context.self.vlan) {
    context.self.vlan = zoneConfig.vlan;
  }
  if (!context.self.subnet) {
    context.self.subnet = zoneConfig.subnet;
  }
  if (!context.self.bridge) {
    context.self.bridge = zoneConfig.bridge;
  }
}
```

### User Experience

- User configures system zones once (one-time setup)
- All modules in that zone automatically get correct network config
- Manual override still possible if needed

---

## System 3: Well-Known Capabilities (Auto-Assignment)

### Goal

Automatically assign hostname and zone when module provides well-known capability.

### Auto-Assignment Logic

**Trigger**: During module generate if manifest has `provides.capabilities`

**Process**:
1. Check if any provided capability is well-known
2. If yes, auto-assign (if not already set):
   - `hostname` ← canonical_hostname
   - `zone` ← required_zone
3. Store as module config
4. Validate zone enforcement (fail generation if wrong zone)

### Implementation

**Location**: `src/variables/context.ts` during `buildResolutionContext()`

```typescript
const providedCapabilities = manifest.provides?.capabilities || [];

for (const capability of providedCapabilities) {
  if (isWellKnown(capability.name)) {
    const wellKnown = getWellKnownCapability(capability.name);

    // Auto-assign hostname and zone
    await setModuleConfigValue(moduleId, 'hostname', wellKnown.canonical_hostname);
    await setModuleConfigValue(moduleId, 'zone', wellKnown.required_zone);

    // Validate zone enforcement
    if (wellKnown.zone_enforced) {
      const moduleZone = manifest.zone || wellKnown.required_zone;
      if (moduleZone !== wellKnown.required_zone) {
        throw new Error(
          `Capability ${capability.name} requires zone ${wellKnown.required_zone}, ` +
          `but module declares zone ${moduleZone}`
        );
      }
    }
  }
}
```

### Conflict Resolution

- If module manifest explicitly sets hostname → use manifest value (override)
- If multiple well-known capabilities → use first one (deterministic order)
- If hostname conflicts with existing module → fail import with helpful error

---

## System 4: VM Resource Defaults

### Goal

Auto-populate VM resources (cores, memory, storage) from manifest defaults.

### Manifest Pattern

**Example** (Caddy):
```yaml
resources:
  vm:
    cores: 2
    memory: 2048
    storage: "datacenter"
    rootfs_size: "8G"
```

### Auto-Population Logic

**Trigger**: During module generate, before IPAM allocation

**Process**:
1. Check if manifest has `resources.vm` section
2. For each resource field, if not explicitly set by user:
   - Copy default value to module config
3. User can override with `module config set` before running generate

### Implementation

**Location**: `src/variables/context.ts` during `buildResolutionContext()`

```typescript
const vmDefaults = manifest.resources?.vm;

if (vmDefaults) {
  for (const [key, value] of Object.entries(vmDefaults)) {
    const currentValue = await getModuleConfigValue(moduleId, key);

    if (!currentValue) {
      await setModuleConfigValue(moduleId, key, value);
    }
  }
}
```

---

## Migration Path

### Existing Modules

**Homebridge** (Manual → Keep Manual):
- Status: Already configured manually, working fine
- Action: No changes needed
- Reason: Pre-dates zero-config system, manual config is stable

<!-- COMMENT
okay
-->

**Caddy** (Manual → Migrate to Zero-Config):
- Status: Currently requires manual config
- Action: Add well-known capability support
- Migration:
  1. Update manifest: add `provides.capabilities: [{ name: public_web }]`
  2. Add IPAM variables to manifest:
     - `vmid` with `source: $system.ipam.vmid`
     - `container_ip` with `source: $system.ipam.dmz.ip`
  3. Remove manual config requirements
- User experience:
  ```bash
  conductor module import caddy     # Just registers module
  conductor module generate caddy   # All zero-config happens here
  # → Auto-assigns: hostname=www, zone=dmz, cores=2, memory=2048
  # → Auto-allocates: vmid=2120, container_ip=10.0.10.10/24
  # → Auto-derives: gateway, vlan, subnet
  ```

**DNS-External** (VPS → No Change):
- Status: VPS-based, no Proxmox IPAM needed
- Action: No changes needed
- Reason: Uses `vps_ip` instead of `container_ip`, different model

### New Modules

**Standard Pattern**:
```yaml
provides:
  capabilities:
    - name: <well-known-capability>  # e.g., public_web

variables:
  declares:
    # Infrastructure variables (auto-allocated by IPAM)
    - name: vmid
      source: $system.ipam.vmid
      description: "Proxmox VMID (auto-allocated)"

    - name: container_ip
      source: $system.ipam.dmz.ip
      description: "Container IP address in DMZ zone (auto-allocated)"

    # Network config (auto-derived from zone)
    - name: gateway
      source: $system.network.dmz.gateway
      description: "Network gateway (auto-derived from zone)"

    - name: vlan
      source: $system.network.dmz.vlan
      description: "VLAN tag (auto-derived from zone)"

    # App-specific variables (user must configure)
    - name: api_key
      type: string
      required: true
      description: "API key for service X"
```

**Key Points**:
- Module names variables as needed (`vmid`, `container_ip`, `address`, etc.)
- `source: $system.ipam.<zone>.ip` triggers IPAM IP allocation
- `source: $system.ipam.vmid` triggers IPAM VMID allocation
- `source: $system.network.<zone>.<field>` auto-derives from system config
- `type` only needed for user-configured variables (validation)
- IPAM variables omit `type` (system knows it's a number or string)

**Zero-Config Experience**:
```bash
conductor module import my-new-app
# → Module registered, no auto-config yet

conductor module config set my-new-app api_key "abc123"
# → User only configures app-specific values

conductor module generate my-new-app
# → Auto-assigns (well-known): hostname, zone
# → Auto-applies (manifest): cores, memory, storage
# → Auto-allocates (IPAM): vmid, container_ip
# → Auto-derives (zone config): gateway, vlan, subnet
# → Ready to deploy
```

---

## Database Schema

### New Tables Required

**VMID Reservations** (`vmidReservations`):
```sql
CREATE TABLE vmidReservations (
  vmid INTEGER PRIMARY KEY,
  reason TEXT NOT NULL,
  reservedAt DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

**Existing Tables** (no changes):
- `ipAllocations` - Tracks moduleId → vmid + containerIp + zone
- `ipReservations` - Infrastructure IP reservations
- `capabilities` - Capability registry
- `capability_secrets` - Capability secret keys
- `moduleConfigs` - Module configuration values

---

## CLI Enhancements

### New Commands

```bash
# IPAM IP management
conductor ipam ip list-allocations              # Show IP allocations by module
conductor ipam ip reserve <ip-range> --zone <zone> --reason <reason>
conductor ipam ip unreserve <ip-or-range> --zone <zone>
conductor ipam ip list-reservations



# IPAM VMID management
conductor ipam vmid list-allocations            # Show VMID allocations by module
conductor ipam vmid reserve <vmid-or-range> --reason <reason>
conductor ipam vmid unreserve <vmid-or-range>
conductor ipam vmid list-reservations

# Module generate with flags
conductor module generate <module-id> --no-auto-config  # Skip IPAM auto-allocation
conductor module generate <module-id> --zone <zone>     # Override zone detection

# Debugging
conductor module show-config <module-id>  # Show all config including auto-derived
conductor module show-zone <module-id>    # Show which zone module is in
```


---

## Implementation Sequence

### Step 1: VMID Reservation System (1-2 hours)
- Create `vmidReservations` table migration
- Add VMID reservation functions to `src/ipam/allocator.ts`
- Implement CLI commands for VMID management
- Test manual VMID reservation and allocation

### Step 2: IPAM Integration in Generation (3-4 hours)
- Update `src/variables/context.ts` to detect `source: $system.ipam.*` variables
- Implement transactional allocation during variable resolution
- Add error handling and rollback for allocation failures
- Store allocation results as module config
- Test with Caddy module

### Step 3: Well-Known Auto-Assignment (2 hours)
- Update `src/variables/context.ts` to auto-assign hostname/zone for well-known capabilities
- Add conflict detection (hostname already used)
- Add zone enforcement validation
- Test with Caddy (public_web → www + dmz)

### Step 4: VM Resource Defaults (1 hour)
- Update `src/variables/context.ts` to copy manifest defaults to module config
- Test with Caddy manifest defaults

### Step 5: Zone-Based Networking (2-3 hours)
- Update `src/variables/context.ts` to auto-derive network config from zone
- Add zone determination logic (from well-known capability or allocation)
- Test that gateway/vlan/subnet auto-populate correctly

### Step 6: CLI Commands (2 hours)
- Add IPAM management commands (reserve, unreserve, list)
- Add debugging commands (show-config, show-zone)
- Update help text

### Step 7: Documentation (2 hours)
- Update MODULE_DEVELOPMENT_GUIDE.md with zero-config patterns
- Update README.md with new workflow
- Create migration guide for existing modules

### Step 8: Testing (3-4 hours)
- Add integration tests for zero-config generate
- Test well-known capability auto-assignment (generate stage)
- Test VM resource defaults (generate stage)
- Test IPAM allocation and deallocation (generate stage)
- Test zone auto-derivation (generate stage)
- Test conflict detection
- Update golden files

**Total Effort**: 15-19 hours

---

## Success Criteria

### Zero-Config Caddy Module

**Before** (15 commands):
```bash
conductor module import caddy
conductor module config set caddy vmid 2120
conductor module config set caddy hostname www
conductor module config set caddy container_ip "10.0.10.10/24"
conductor module config set caddy gateway "10.0.10.254"
conductor module config set caddy vlan 10
conductor module config set caddy cores 2
conductor module config set caddy memory 2048
conductor module config set caddy storage "datacenter"
conductor module config set caddy rootfs_size "8G"
conductor module config set caddy target_node "pve"
conductor module config set caddy bridge "vmbr0"
conductor module config set caddy subnet "10.0.10.0/24"
# ... plus app-specific config
conductor module generate caddy
```

**After** (0 infrastructure commands):
```bash
conductor module import caddy
# → Module registered

conductor module generate caddy
# → Auto-assigns (well-known): hostname=www, zone=dmz
# → Auto-applies (manifest): cores=2, memory=2048, storage=datacenter, rootfs_size=8G
# → Auto-allocates (IPAM): vmid=2120, container_ip=10.0.10.10/24
# → Auto-derives (zone config): gateway=10.0.10.254, vlan=10, subnet=10.0.10.0/24
# → Ready to deploy (no intermediate config needed)
```

### Verification Tests

- [ ] Caddy generate auto-assigns hostname "www" and zone "dmz" (from well-known capability)
- [ ] Caddy generate auto-applies VM defaults from manifest (cores, memory, storage)
- [ ] IPAM allocates vmid >= 2100 and container_ip from dmz subnet (during generate)
- [ ] Zone networking auto-populates gateway, vlan, subnet from system config (during generate)
- [ ] Manual override still works (user can set different hostname before generate)
- [ ] Conflict detection prevents duplicate hostnames
- [ ] Zone enforcement prevents wrong zone assignment
- [ ] IPAM deallocation works on module removal
- [ ] Second module gets next sequential vmid and IP

---

## Critical Files

### Implementation
- `src/variables/context.ts` - All zero-config logic during generate:
  - Well-known capability auto-assignment (hostname, zone)
  - VM resource defaults from manifest
  - IPAM allocation (vmid, IP)
  - Zone-based networking auto-derivation (gateway, vlan, subnet)
- `src/ipam/allocator.ts` - IPAM allocation functions (already exists)
- `src/capabilities/well-known.ts` - Well-known registry (already exists)
- `src/cli/commands/ipam.ts` - New IPAM management commands

### Documentation
- `design/P0P4_RETRO_ZERO_CONFIG.md` - This design document
- `MODULE_DEVELOPMENT_GUIDE.md` - Update with zero-config patterns
- `conductor/backend/README.md` - Update CLI examples

### Testing
- `test-integration/module/zero-config.test.ts` - New integration tests
- `test-fixtures/modules/caddy/manifest.yml` - Update with well-known capability

---

## Deferred to Future

### Phase 1+ Features
- Dynamic IPAM subnet expansion (allocate from /23 when /24 exhausted)
- User-defined zones (beyond dmz/app/secure)
- Cross-module function calls (generate TSIG keys, etc.)
- Automatic DNS record creation
- Automatic firewall rule generation

### Out of Scope
- Multi-node IPAM (allocating across multiple Proxmox nodes)
- IPv6 support
- Dynamic zone reassignment (moving modules between zones)
- IPAM garbage collection (reclaim unused allocations)

---

## Open Questions

1. **Zone Detection Priority**: If module manifest specifies zone AND provides well-known capability with different required zone, which wins?
   - **Recommendation**: Well-known capability zone requirement is authoritative (enforced)

2. **Hostname Conflicts**: If "www" already assigned, should we auto-increment (www2, www3) or fail import?
   - **Recommendation**: Fail with helpful error (user must choose different capability or manually override)

3. **IPAM Allocation Timing**: Allocate on import or on first generation?
   - **Resolved**: On generation (Option B) - transactional allocation with rollback

4. **Manual Override**: Should zero-config be opt-out or opt-in?
   - **Recommendation**: Opt-out (auto by default, --no-auto-config flag to disable)

---

**Status**: 📋 Design Draft → ✅ Ready for Implementation

**Next Steps**:
1. Begin implementation (Step 1: VMID Reservation System)
2. Follow implementation sequence (Steps 1-8)
3. Test with Caddy module as reference
4. Update documentation and migration guides
