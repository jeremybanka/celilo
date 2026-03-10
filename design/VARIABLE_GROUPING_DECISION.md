# Variable Grouping: Flat vs Nested Structure

**Status:** 🤔 Decision Required
**Created:** 2026-03-07
**Context:** Phase 0 Part 4 planning raised question about flat variable structure

---

## Problem Statement

Current plugin manifests use **flat variable structure**:

```yaml
variables:
  declares:
    - name: vmid
    - name: hostname
    - name: container_ip
    - name: gateway
    - name: vlan
    - name: cores
    - name: memory
    - name: storage
    - name: rootfs_size
    - name: admin_email
    - name: primary_domain
```

**Issue:** VM infrastructure variables (vmid, cores, memory, vlan) are mixed with application-specific variables (admin_email, primary_domain). This creates a flat namespace that could become unwieldy as plugins grow more complex.

**Question:** Should we support **nested/grouped** variables?

```yaml
variables:
  declares:
    - name: vm.vmid
    - name: vm.hostname
    - name: vm.network.ip
    - name: vm.network.gateway
    - name: vm.network.vlan
    - name: vm.resources.cores
    - name: vm.resources.memory
    - name: app.admin_email
    - name: app.primary_domain
```

---

## Current State (Flat Structure)

### Manifest Declaration

```yaml
variables:
  declares:
    - name: container_ip
      type: string
      required: true
      source: user
```

### CLI Configuration

```bash
conductor plugin config set caddy container_ip "10.0.20.10/24"
conductor plugin config set caddy gateway "10.0.20.254"
conductor plugin config set caddy vlan 20
```

### Template Usage

```hcl
# Terraform
resource "proxmox_lxc" "caddy" {
  vmid     = $self:vmid
  hostname = "$self:hostname"

  network {
    ip = "$self:container_ip"
    gw = "$self:gateway"
    tag = $self:vlan
  }

  cores  = $self:cores
  memory = $self:memory
}
```

### Database Storage

```sql
-- plugin_configs table
plugin_id | key          | value
----------|--------------|----------------
caddy     | container_ip | 10.0.20.10/24
caddy     | gateway      | 10.0.20.254
caddy     | vlan         | 20
caddy     | cores        | 2
caddy     | memory       | 2048
```

**Pros:**
- ✅ Simple to implement (already working)
- ✅ Straightforward CLI syntax
- ✅ Easy template variable resolution
- ✅ No ambiguity about variable names

**Cons:**
- ❌ Flat namespace can become cluttered
- ❌ No semantic grouping of related variables
- ❌ Harder to apply bulk operations (e.g., "use default VM settings")
- ❌ No way to pass entire groups as units

---

## Option A: Nested Structure with Dot Notation

### Manifest Declaration

```yaml
variables:
  declares:
    - name: vm.vmid
      type: integer
      required: true
      source: user

    - name: vm.hostname
      type: string
      required: true
      source: user

    - name: vm.network.ip
      type: string
      required: true
      source: user

    - name: vm.network.gateway
      type: string
      required: true
      source: user

    - name: vm.network.vlan
      type: integer
      required: true
      source: user

    - name: vm.resources.cores
      type: integer
      required: false
      default: 1
      source: user

    - name: vm.resources.memory
      type: integer
      required: false
      default: 2048
      source: user

    - name: app.admin_email
      type: string
      required: true
      source: user

    - name: app.primary_domain
      type: string
      required: true
      source: user
```

### CLI Configuration

```bash
# Dot notation in CLI
conductor plugin config set caddy vm.vmid 2120
conductor plugin config set caddy vm.hostname web
conductor plugin config set caddy vm.network.ip "10.0.20.10/24"
conductor plugin config set caddy vm.network.gateway "10.0.20.254"
conductor plugin config set caddy vm.network.vlan 20

# Alternative: Bulk setting via JSON
conductor plugin config set caddy vm.network '{
  "ip": "10.0.20.10/24",
  "gateway": "10.0.20.254",
  "vlan": 20
}'
```

### Template Usage

```hcl
# Option A1: Dot notation in templates
resource "proxmox_lxc" "caddy" {
  vmid     = $self:vm.vmid
  hostname = "$self:vm.hostname"

  network {
    ip = "$self:vm.network.ip"
    gw = "$self:vm.network.gateway"
    tag = $self:vm.network.vlan
  }

  cores  = $self:vm.resources.cores
  memory = $self:vm.resources.memory
}

# Option A2: Flattened with underscores in templates
resource "proxmox_lxc" "caddy" {
  vmid     = $self:vm_vmid
  hostname = "$self:vm_hostname"

  network {
    ip = "$self:vm_network_ip"
    gw = "$self:vm_network_gateway"
    tag = $self:vm_network_vlan
  }
}
```

### Database Storage

**Option A1: Store as dot notation (flat)**
```sql
plugin_id | key                | value
----------|--------------------|-----------------
caddy     | vm.vmid            | 2120
caddy     | vm.hostname        | web
caddy     | vm.network.ip      | 10.0.20.10/24
caddy     | vm.network.gateway | 10.0.20.254
caddy     | vm.network.vlan    | 20
```

**Option A2: Store as nested JSON**
```sql
plugin_id | key | value_json
----------|-----|----------------------------------
caddy     | vm  | {"vmid": 2120, "hostname": "web", "network": {...}}
caddy     | app | {"admin_email": "...", "primary_domain": "..."}
```

**Pros:**
- ✅ Semantic grouping (clear what variables are related)
- ✅ Namespace organization (vm.*, app.*, etc.)
- ✅ Enables bulk operations (set entire vm.network at once)
- ✅ Easier to add system-level defaults (e.g., default vm.resources)
- ✅ More intuitive for users ("VM settings go under vm.*")

**Cons:**
- ❌ More complex to implement (path parsing, nested resolution)
- ❌ Database query complexity (resolve vm.network.ip from nested structure)
- ❌ Template syntax verbosity (longer variable names)
- ❌ Breaking change from current flat structure
- ❌ Ambiguity: is `vm` a variable or a namespace?

---

## Option B: Hybrid Approach (Recommended)

**Use flat variables but with naming conventions:**

```yaml
variables:
  declares:
    # VM infrastructure (grouped by prefix)
    - name: vm_vmid
    - name: vm_hostname
    - name: vm_ip
    - name: vm_gateway
    - name: vm_vlan
    - name: vm_cores
    - name: vm_memory
    - name: vm_storage
    - name: vm_rootfs_size

    # Application-specific
    - name: admin_email
    - name: primary_domain

    # Ansible inventory (special namespace)
    - name: inventory.hostname
    - name: inventory.ansible_host
    - name: inventory.ansible_user
    - name: inventory.groups
```

### CLI Configuration

```bash
# Underscore prefix indicates grouping
conductor plugin config set caddy vm_vmid 2120
conductor plugin config set caddy vm_hostname web
conductor plugin config set caddy vm_ip "10.0.20.10/24"
conductor plugin config set caddy vm_gateway "10.0.20.254"
conductor plugin config set caddy vm_vlan 20

# Dot notation reserved for special namespaces (inventory, system)
conductor plugin config set caddy inventory.hostname web
```

### Template Usage

```hcl
resource "proxmox_lxc" "caddy" {
  vmid     = $self:vm_vmid
  hostname = "$self:vm_hostname"

  network {
    ip = "$self:vm_ip"
    gw = "$self:vm_gateway"
    tag = $self:vm_vlan
  }

  cores  = $self:vm_cores
  memory = $self:vm_memory
}
```

### Database Storage

```sql
-- Flat storage with naming convention
plugin_id | key                 | value
----------|---------------------|-----------------
caddy     | vm_vmid             | 2120
caddy     | vm_hostname         | web
caddy     | vm_ip               | 10.0.20.10/24
caddy     | vm_gateway          | 10.0.20.254
caddy     | vm_vlan             | 20
caddy     | inventory.hostname  | web
```

**Pros:**
- ✅ Visual grouping via naming convention (vm_*, app_*, etc.)
- ✅ Simple implementation (no nested path resolution)
- ✅ Flat database storage (easy queries)
- ✅ Backwards compatible with current structure
- ✅ Dot notation reserved for special use (inventory.*, system.*)
- ✅ Clear distinction: underscores = user variables, dots = namespaces

**Cons:**
- ❌ Naming convention not enforced (relies on discipline)
- ❌ Can't do bulk operations on groups (set all vm_* at once)
- ❌ Longer variable names (vm_ip vs ip)

---

## Decision Matrix

| Feature                     | Flat (Current) | Nested (Option A) | Hybrid (Option B) |
|-----------------------------|----------------|-------------------|-------------------|
| **Implementation Complexity** | Simple ✅      | Complex ❌        | Simple ✅         |
| **CLI Clarity**              | Good ✅        | Verbose ❌        | Good ✅           |
| **Template Clarity**         | Good ✅        | Verbose ❌        | Good ✅           |
| **Semantic Grouping**        | None ❌        | Excellent ✅      | Good ✅           |
| **Bulk Operations**          | No ❌          | Yes ✅            | No ❌             |
| **Database Efficiency**      | Excellent ✅   | Poor ❌           | Excellent ✅      |
| **Backwards Compatibility**  | N/A            | Breaking ❌       | Compatible ✅     |
| **System Defaults**          | Hard ❌        | Easy ✅           | Medium 🟡         |
| **Learning Curve**           | Easy ✅        | Medium 🟡         | Easy ✅           |

---

## Recommendation

**Use Option B (Hybrid Approach) for Phase 0:**

### Naming Conventions

1. **VM infrastructure variables:** `vm_*` prefix
   - Examples: `vm_vmid`, `vm_hostname`, `vm_ip`, `vm_cores`, `vm_memory`

2. **Application variables:** No prefix (or optional `app_*`)
   - Examples: `admin_email`, `primary_domain`, `bridge_name`

3. **Special namespaces:** Dot notation (`.`)
   - `inventory.*` - Ansible inventory metadata
   - `system.*` - System-level configuration (reserved)
   - `terraform.*` - Terraform outputs (reserved)

4. **Capability variables:** Resolved via `$capability:`
   - Examples: `$capability:dns_external.server.ip.primary`

### Rationale

1. **Simple implementation** - No nested path resolution needed
2. **Clear intent** - Prefix indicates purpose (vm_*, app_*)
3. **Backwards compatible** - Works with current flat structure
4. **Reserved namespaces** - Dot notation for special use cases
5. **Future-proof** - Can add nested support later if needed

### Example: Caddy Plugin with Hybrid Approach

```yaml
variables:
  declares:
    # VM infrastructure
    - name: vm_vmid
      type: integer
      required: true
      source: user

    - name: vm_hostname
      type: string
      required: true
      source: user

    - name: vm_ip
      type: string
      required: true
      source: user

    - name: vm_gateway
      type: string
      required: true
      source: user

    - name: vm_vlan
      type: integer
      required: true
      source: user

    - name: vm_cores
      type: integer
      required: false
      default: 2
      source: user

    - name: vm_memory
      type: integer
      required: false
      default: 2048
      source: user

    - name: vm_storage
      type: string
      required: false
      default: "datacenter"
      source: user

    - name: vm_rootfs_size
      type: string
      required: false
      default: "20G"
      source: user

    # Application configuration
    - name: admin_email
      type: string
      required: true
      source: user

    # Special namespace: Ansible inventory
    - name: inventory.hostname
      type: string
      required: true
      source: user

    - name: inventory.ansible_host
      type: string
      required: true
      source: user

    - name: inventory.ansible_user
      type: string
      required: false
      default: "root"
      source: user

    - name: inventory.groups
      type: array
      required: false
      default: ["caddy"]
      source: user
```

### CLI Usage

```bash
# VM settings (vm_* prefix)
conductor plugin config set caddy vm_vmid 2120
conductor plugin config set caddy vm_hostname web
conductor plugin config set caddy vm_ip "10.0.20.10/24"
conductor plugin config set caddy vm_gateway "10.0.20.254"
conductor plugin config set caddy vm_vlan 20

# Application settings (no prefix)
conductor plugin config set caddy admin_email "admin@example.com"

# Inventory settings (dot notation)
conductor plugin config set caddy inventory.hostname web
conductor plugin config set caddy inventory.ansible_host "10.0.20.10"
```

---

## Future Enhancement: True Nested Support

If we later need true nested structures, we can add them **without breaking existing plugins**:

```yaml
variables:
  declares:
    # Legacy flat style (still supported)
    - name: vm_vmid
      type: integer

    # New nested style (opt-in)
    - name: database
      type: object
      schema: database_config  # References schema/user_config.json
      source: user
      properties:
        host:
          type: string
        port:
          type: integer
        name:
          type: string
```

This allows plugins to evolve to nested structure when complexity warrants it, while keeping simple plugins flat.

---

## Action Items

### Phase 0 Part 4 (Immediate)

1. **Update Caddy manifest** - Use `vm_*` prefix for infrastructure variables
2. **Update documentation** - Document naming conventions in PLUGIN_DEVELOPMENT_GUIDE.md
3. **Update existing plugins** - Refactor homebridge and dns-external to use `vm_*` prefix
4. **Keep inventory.* as-is** - Already using dot notation (special namespace)

### Phase 1 (Future)

5. **System defaults** - Enable `conductor system config set vm.defaults '{"cores": 2, "memory": 2048}'`
6. **Bulk operations** - Support `conductor plugin config set caddy vm @defaults.json`
7. **True nested support** - Add object type with schema validation (if needed)

---

## Related Documents

- [PHASE0_PART4_IMPLEMENTATION_PLAN.md](./PHASE0_PART4_IMPLEMENTATION_PLAN.md) - Caddy plugin manifest
- [PLUGIN_DEVELOPMENT_GUIDE.md](./PLUGIN_DEVELOPMENT_GUIDE.md) - Plugin authoring guide (needs update)
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Variable resolution system

---

## Document History

- **2026-03-07:** Created - Decision analysis for variable grouping
