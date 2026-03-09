# Phase 1: Zero-Configuration Features

**Status:** 📋 Planning
**Prerequisites:** Phase 0 Complete (5 working plugins with manual configuration)
**Goal:** Implement zero-configuration plugin installation through intelligent automation

---

## Overview

Phase 1 adds automation features that eliminate manual configuration for plugins. These features were originally planned for Phase 0 Part 4 but deferred after discovering they required mature foundational infrastructure.

**See:** [POST_PHASE0_P4_RETROSPECTIVE.md](POST_PHASE0_P4_RETROSPECTIVE.md) for rationale.

---

## Features from Phase 0 Part 4 (Deferred)

The following features were originally specified in [PHASE0_PART4_IMPLEMENTATION_PLAN.md](PHASE0_PART4_IMPLEMENTATION_PLAN.md) but moved to Phase 1:

### 1. Well-Known Capabilities Registry

**Feature:** Conductor maintains registry of standardized capabilities with predefined hostnames, zones, and schemas.

**Example:**
```typescript
export const WELL_KNOWN_CAPABILITIES = {
  public_web: {
    canonical_hostname: 'www',
    required_zone: 'dmz',
    zone_enforced: true,
    data_schema: { /* ... */ }
  },
  dns_external: {
    canonical_hostname: 'dns-ext',
    required_zone: 'dmz',
    zone_enforced: true,
    data_schema: { /* ... */ }
  }
};
```

**Benefit:** Plugins providing well-known capabilities automatically get hostname and zone assignment.

**File:** `src/capabilities/well-known.ts` (new)

---

### 2. IPAM System (IP Address Management)

**Feature:** Automatically allocate VMID and container IP from zone subnet.

**Database Schema:**
```sql
CREATE TABLE ip_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  plugin_id TEXT NOT NULL,
  vmid INTEGER NOT NULL UNIQUE,
  container_ip TEXT NOT NULL UNIQUE,
  zone TEXT NOT NULL,
  allocated_at INTEGER NOT NULL
);

CREATE TABLE ip_reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_start TEXT NOT NULL,
  ip_end TEXT,
  zone TEXT NOT NULL,
  reason TEXT NOT NULL
);
```

**CLI Commands:**
```bash
conductor ipam reserve 10.0.10.5 --zone dmz --reason "External load balancer"
conductor ipam list-reservations
conductor ipam unreserve 10.0.10.5
```

**Benefit:** Eliminates manual VMID/IP management, prevents conflicts.

**Files:**
- `src/ipam/allocator.ts` (new)
- `src/ipam/subnet-parser.ts` (new)
- `src/ipam/reservations.ts` (new)

---

### 3. Zone-Based Network Configuration

**Feature:** Extend system config schema to support zone-based network settings.

**System Config Schema:**
```json
{
  "network.dmz.vlan": { "type": "integer" },
  "network.dmz.gateway": { "type": "string" },
  "network.dmz.subnet": { "type": "string" },
  "network.app.vlan": { "type": "integer" },
  "network.app.gateway": { "type": "string" },
  "network.app.subnet": { "type": "string" }
}
```

**Benefit:** Plugins automatically get VLAN/gateway/subnet from zone configuration.

**File:** `conductor/schemas/system_config.json` (extend)

---

### 4. Cross-Plugin Function Calls

**Feature:** Plugins can call functions on other plugins to get configuration data.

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
        type: secret
```

**Manifest Example (dns-external):**
```yaml
provides:
  capabilities:
    - name: capability_functions
      version: 1.0.0
      functions:
        - name: generate_tsig_key
          input_schema: { /* ... */ }
          output_schema: { /* ... */ }
```

**Benefit:** Plugins can request secrets from other plugins (TSIG keys, OIDC credentials, etc.).

**Files:**
- `src/services/cross-plugin-data-manager.ts` (new)
- `src/api/plugin-functions.ts` (new tRPC router)

---

### 5. Plugin-Recommended Defaults

**Feature:** Plugins declare recommended VM resources in manifest, user can override if needed.

**Manifest Schema:**
```yaml
resources:
  vm:
    cores: 2
    memory: 2048
    rootfs_size: "20G"
```

**Benefit:** Eliminates need for users to specify cores/memory/disk for every plugin.

**File:** `src/manifest/schema.ts` (extend)

---

### 6. Auto-Derivation

**Feature:** Automatically derive inventory variables from other configuration.

**Implementation:**
```typescript
// Auto-derive inventory variables
context.inventory = {
  ansible_host: stripCIDR(context.self.container_ip),
  ansible_user: 'root',
  groups: [pluginId]
};
```

**Benefit:** Eliminates manual inventory configuration.

**File:** `src/variables/resolver.ts` (extend)

---

## Zero-Configuration Vision

With all Phase 1 features implemented, plugin installation becomes:

**Before (Phase 0 - Manual Configuration):**
```bash
conductor plugin import ./plugins/caddy
conductor plugin config set caddy vmid 2120
conductor plugin config set caddy hostname www
conductor plugin config set caddy container_ip "10.0.10.10/24"
conductor plugin config set caddy gateway "10.0.10.254"
conductor plugin config set caddy vlan 10
conductor plugin config set caddy cores 2
conductor plugin config set caddy memory 2048
conductor plugin config set caddy storage "datacenter"
conductor plugin config set caddy rootfs_size "20G"
conductor secret set caddy ddns_tsig_key "base64-key"
conductor plugin generate caddy
```

**After (Phase 1 - Zero Configuration):**
```bash
# One-time system setup (applies to ALL plugins)
conductor system config set network.dmz.vlan 10
conductor system config set network.dmz.gateway "10.0.10.254"
conductor system config set network.dmz.subnet "10.0.10.0/24"
conductor system config set vm.defaults.storage "datacenter"

# Install Caddy - everything automatic!
conductor plugin install caddy

# Build and deploy
conductor plugin build caddy
conductor plugin deploy caddy
```

**What happens automatically:**
- ✅ Hostname assigned from well-known capability (`public_web` → `www`)
- ✅ Zone assigned from well-known capability (`public_web` → `dmz`)
- ✅ VMID allocated by IPAM (next available, starting from 2100)
- ✅ IP allocated from zone subnet (next available in 10.0.10.0/24)
- ✅ VLAN/gateway from zone config (network.dmz.*)
- ✅ VM resources from plugin defaults (2 cores, 2048 MB, 20G disk)
- ✅ Storage from system config (vm.defaults.storage)
- ✅ TSIG key generated via cross-plugin function call (dns-external)
- ✅ Inventory variables auto-derived (ansible_host, ansible_user, groups)

---

## Implementation Order

**Phase 1.1: Infrastructure (Week 1)**
- Well-known capabilities registry
- IPAM system (allocation, reservation)
- Zone-based network configuration

**Phase 1.2: Automation (Week 2)**
- Plugin-recommended defaults
- Auto-derivation
- Cross-plugin function calls

**Phase 1.3: Integration (Week 3)**
- Update existing plugins to use new features
- Comprehensive testing
- Documentation

**Phase 1.4: Polish (Week 4)**
- CLI improvements (interactive mode?)
- Error messages and help text
- Migration guide from manual to zero-config

---

## Success Criteria

Phase 1 is complete when:

1. ✅ User can install Caddy plugin with zero manual configuration
2. ✅ IPAM automatically allocates VMID and IP from zone subnet
3. ✅ Well-known capabilities drive hostname and zone
4. ✅ Zone requirements validated and enforced
5. ✅ TSIG key auto-generated via cross-plugin function call
6. ✅ All 5 Phase 0 plugins work with zero-config
7. ✅ Manual configuration still works (override capability)
8. ✅ Documentation complete (user guide, plugin dev guide)

---

## Related Documents

- [PHASE0_PART4_IMPLEMENTATION_PLAN.md](PHASE0_PART4_IMPLEMENTATION_PLAN.md) - Original plan (now archived for reference)
- [POST_PHASE0_P4_RETROSPECTIVE.md](POST_PHASE0_P4_RETROSPECTIVE.md) - Why features were deferred
- [CONFIGURATION_SIMPLIFICATION_DESIGN.md](CONFIGURATION_SIMPLIFICATION_DESIGN.md) - Original zero-config design
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Plugin lifecycle management

---

**Created:** 2026-03-09
**Status:** Planning (Phase 0 completion required first)
