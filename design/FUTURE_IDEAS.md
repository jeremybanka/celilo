# Future Ideas & Enhancements

This document captures ideas for future development that are out of scope for the current phase but worth tracking.

## VPS Provisioning with Terraform

**Status:** Future enhancement
**Current State:** dns-external module assumes VPS already exists and is accessible
**Desired State:** Fully automated VPS provisioning using Terraform

### Motivation
Currently, the dns-external module configures an existing VPS (e.g., on Digital Ocean). For a complete end-to-end automation story, we should provision the VPS itself.

### Implementation Approach

1. **Add Terraform support to dns-external module:**
   - Use Digital Ocean Terraform provider
   - Provision droplet with public IP
   - Configure firewall rules (allow SSH, DNS ports 53/53)
   - Set up SSH keys for access

2. **Required secrets:**
   - Digital Ocean API token (user-provided secret)
   - SSH public key for VPS access

3. **Terraform outputs:**
   - VPS public IP address
   - VPS hostname/FQDN

4. **Variable resolution:**
   - Ansible playbook uses Terraform output for VPS IP
   - Dynamic inventory generated from Terraform state

### Example Structure

```
modules/dns-external/
├── manifest.yml
├── terraform/
│   ├── main.tf           # Provision DO droplet
│   ├── variables.tf      # DO API token, SSH key, etc.
│   └── outputs.tf        # Public IP, hostname
├── ansible/
│   └── playbook.yml      # Configure Knot DNS (uses TF output)
└── schema/
    ├── user_config.json  # Domain name, tunnel type
    └── secrets.json      # DO API token, SSH keys
```

### Benefits
- Zero manual setup required
- Reproducible infrastructure
- Easy to destroy and recreate
- Consistent with Conductor's IaC philosophy

### Challenges
- Requires cloud provider API credentials
- Cost implications (user pays for VPS)
- Different users may prefer different providers (DO, Linode, Vultr, AWS Lightsail)
- Need to handle existing VPS scenario (migration path)

### Multi-Provider Support (Future++)

Long-term, support multiple VPS providers:
- Digital Ocean (via terraform-provider-digitalocean)
- Linode (via terraform-provider-linode)
- Vultr (via terraform-provider-vultr)
- AWS Lightsail (via terraform-provider-aws)

User selects provider during configuration interview.

### Related Documents
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Section 7 (Terraform execution)
- [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md) - UC-2 (module dependencies)

---

## Interactive Config Editor

**Status:** Phase 1 enhancement (after complex types)
**Priority:** Nice to have (UX improvement)

### Problem
Editing complex JSON structures via CLI is tedious for large configurations. Users must:
1. Create a JSON file manually
2. Validate JSON syntax themselves
3. Run `conductor module config set <id> <key> @file.json`
4. If there's an error, edit the file and repeat

This workflow is functional but not optimal for iterative editing.

### Solution

Add an interactive edit mode similar to `kubectl edit`:

```bash
conductor module config edit dns-external zone_records
# Opens $EDITOR with current JSON
# Validates on save
# Shows diff before applying
# Prompts for confirmation
```

### User Experience

```bash
$ conductor module config edit dns-external zone_records

# Opens editor (e.g., vim, nano, vscode) with:
# [
#   {"name": "www", "type": "A", "value": "203.0.113.10"},
#   {"name": "mail", "type": "A", "value": "192.0.2.20"}
# ]

# User edits, saves, and quits editor

✓ JSON is valid
✓ Schema validation passed

Changes to apply:
  + Added: zone_records[2] = {"name": "@", "type": "MX", ...}
  ~ Modified: zone_records[0].value: "203.0.113.10" → "71.36.99.100"

Apply changes? [y/N]: y

✓ Configuration updated
```

### Implementation Details

1. **Detect editor:**
   ```typescript
   const editor = process.env.VISUAL || process.env.EDITOR || 'vi';
   ```

2. **Create temp file with current value:**
   ```typescript
   const tempFile = `/tmp/conductor-edit-${moduleId}-${key}-${Date.now()}.json`;
   const currentValue = await getModuleConfig(moduleId, key);
   await writeFile(tempFile, JSON.stringify(currentValue, null, 2));
   ```

3. **Open editor and wait:**
   ```typescript
   const child = spawn(editor, [tempFile], { stdio: 'inherit' });
   await new Promise((resolve) => child.on('exit', resolve));
   ```

4. **Validate and show diff:**
   ```typescript
   const newContent = await readFile(tempFile, 'utf-8');
   const newValue = JSON.parse(newContent);  // Validate JSON
   await validateAgainstSchema(moduleId, key, newValue);  // Schema validation

   const diff = generateDiff(currentValue, newValue);
   console.log(diff);
   ```

5. **Prompt for confirmation:**
   ```typescript
   const confirmed = await prompt('Apply changes? [y/N]: ');
   if (confirmed === 'y') {
     await setModuleConfig(moduleId, key, newValue);
   }
   ```

### Benefits
- **Natural workflow** - Developers are used to editor-based config
- **Syntax highlighting** - User's editor provides JSON highlighting
- **Multi-line editing** - Easy to add/remove multiple records
- **Immediate feedback** - Validation happens before applying
- **Safer** - Shows diff and prompts for confirmation

### Challenges
- **Cross-platform** - Must work on Linux, macOS, Windows
- **Headless environments** - Needs fallback for systems without GUI editor
- **Temp file cleanup** - Must clean up temp files on error/interrupt
- **Concurrent edits** - Lock mechanism to prevent simultaneous edits

### Alternative: Web-Based Editor

For users without terminal editor preference:

```bash
conductor module config edit-web dns-external zone_records
# Opens http://localhost:8080/edit/dns-external/zone_records in browser
# Monaco editor (VSCode editor) with JSON syntax highlighting
# Real-time validation
# Save button applies changes
```

This provides an even better UX but requires more implementation effort.

### Priority Rationale

This is a **nice-to-have** enhancement, not critical for Phase 0:
- File-based input (`@file`) is sufficient for initial implementation
- Most users will create zone record files once and rarely edit
- Can be added later without breaking changes
- Focus should be on core functionality first

### Related Documents
- [TECHNICAL_DESIGN_COMPLEX_VARIABLES.md](./TECHNICAL_DESIGN_COMPLEX_VARIABLES.md) - CLI syntax design

---

## Automatic VMID Allocation

**Status:** Future enhancement (Phase 1 or later)
**Priority:** High (reduces configuration burden)
**Current State:** Users must manually specify VMID for each module

### Problem

Every module that creates a Proxmox container requires the user to specify a unique VMID:

```bash
conductor module config set homebridge vmid 2110
conductor module config set caddy vmid 2120
conductor module config set dns-external vmid 2130
```

**Issues with current approach:**
- User must track VMID assignments manually
- Risk of VMID collisions (user accidentally uses same ID twice)
- No validation that VMID is available on Proxmox
- Extra cognitive load (users must remember/document VMID ranges)
- Makes module installation less seamless

### Desired State

**Automatic VMID allocation with sensible defaults:**

```bash
conductor module install homebridge
# Automatically allocates next available VMID (e.g., 2110)

conductor module install caddy
# Automatically allocates 2111

conductor system config get vmid.next
# Shows next available VMID
```

**Optional manual override:**
```bash
conductor module config set homebridge vmid 3000
# User can still specify if desired
```

### Implementation Approach

#### Option A: Simple Counter (Phase 0.5)

**Database table:**
```sql
CREATE TABLE vmid_allocations (
  vmid INTEGER PRIMARY KEY,
  module_id TEXT NOT NULL,
  allocated_at INTEGER NOT NULL,
  FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
);

-- System config stores next available VMID
INSERT INTO system_config (key, value) VALUES ('vmid.next', '2100');
```

**Allocation logic:**
```typescript
async function allocateVMID(moduleId: string, db: Database): Promise<number> {
  // Get next available VMID from system config
  const next = await getSystemConfig('vmid.next', db);
  const vmid = parseInt(next, 10);

  // Reserve VMID for module
  db.insert(vmid_allocations).values({
    vmid,
    module_id: moduleId,
    allocated_at: Date.now(),
  }).run();

  // Increment counter
  await setSystemConfig('vmid.next', String(vmid + 1), db);

  return vmid;
}
```

**Pros:**
- Simple to implement
- Fast (no network calls)
- Predictable (sequential allocation)

**Cons:**
- Doesn't check if VMID actually available on Proxmox
- Can't detect manually-created VMs
- No handling of VMID deletion/reuse

#### Option B: Proxmox Query (Phase 1)

**Query Proxmox API for available VMIDs:**
```typescript
async function allocateVMID(moduleId: string, proxmoxClient: ProxmoxClient): Promise<number> {
  // Query all existing VMIDs
  const existingVMIDs = await proxmoxClient.listVMIDs();

  // Find first available VMID in configured range
  const range = await getSystemConfig('vmid.range', db);  // e.g., "2100-2999"
  const [min, max] = range.split('-').map(Number);

  for (let vmid = min; vmid <= max; vmid++) {
    if (!existingVMIDs.includes(vmid)) {
      // Reserve VMID
      db.insert(vmid_allocations).values({
        vmid,
        module_id: moduleId,
        allocated_at: Date.now(),
      }).run();

      return vmid;
    }
  }

  throw new Error(`No available VMIDs in range ${range}`);
}
```

**Pros:**
- Accounts for manually-created VMs
- Can detect and skip used VMIDs
- More robust for mixed manual/automated workflows

**Cons:**
- Requires Proxmox connection
- Slower (network call on every allocation)
- More complex error handling

#### Option C: Hybrid Approach (Recommended for Phase 1)

**Combine counter with periodic Proxmox sync:**

1. **Fast path:** Use counter for allocation (like Option A)
2. **Background sync:** Periodically query Proxmox to detect conflicts
3. **Conflict resolution:** If conflict detected, jump counter to safe range
4. **User override:** Always check Proxmox when user specifies manual VMID

```typescript
// Fast allocation using counter
async function allocateVMID(moduleId: string): Promise<number> {
  const vmid = await getNextVMIDFromCounter();
  await reserveVMID(vmid, moduleId);
  return vmid;
}

// Background job (runs every 5 minutes)
async function syncVMIDsWithProxmox() {
  const allocatedVMIDs = await getAllocatedVMIDs();
  const proxmoxVMIDs = await proxmoxClient.listVMIDs();

  // Detect conflicts
  for (const vmid of allocatedVMIDs) {
    if (proxmoxVMIDs.includes(vmid)) {
      console.warn(`VMID conflict detected: ${vmid}`);
      // Mark for investigation
    }
  }

  // Update counter to skip used range
  const maxUsed = Math.max(...proxmoxVMIDs);
  const currentNext = await getSystemConfig('vmid.next');
  if (maxUsed >= currentNext) {
    await setSystemConfig('vmid.next', String(maxUsed + 1));
  }
}
```

**Pros:**
- Fast allocation (no blocking on Proxmox query)
- Eventually consistent with Proxmox state
- Detects conflicts without slowing down workflow
- Gracefully handles mixed manual/automated usage

**Cons:**
- More complex implementation
- Small window for race conditions (mitigated by background sync)

### Configuration

**System-level settings:**
```bash
# Set VMID allocation range
conductor system config set vmid.range "2100-2999"

# Set starting VMID
conductor system config set vmid.next "2100"

# Enable/disable auto-allocation
conductor system config set vmid.auto_allocate "true"
```

**Per-module override:**
```bash
# Use auto-allocation (default)
conductor module install homebridge
# → Gets VMID 2110

# Manual override
conductor module config set homebridge vmid 3000
# → Uses 3000 instead
```

### User Experience

**Before (current):**
```bash
# User must track VMIDs manually
conductor module config set homebridge vmid 2110
conductor module config set caddy vmid 2120
conductor module config set dns-external vmid 2130
```

**After (with auto-allocation):**
```bash
# Conductor manages VMIDs automatically
conductor module install homebridge    # → VMID 2110
conductor module install caddy         # → VMID 2111
conductor module install dns-external  # → VMID 2112

# Optional: View allocations
conductor system vmid list
# VMID  Module         Allocated
# 2110  homebridge     2026-03-07 10:00
# 2111  caddy          2026-03-07 10:15
# 2112  dns-external   2026-03-07 10:30
```

### Benefits

- **Reduced friction:** One less thing for users to configure
- **Prevents conflicts:** System ensures VMID uniqueness
- **Better UX:** Module installation becomes simpler
- **Scalability:** Users can install many modules without manual tracking
- **Validation:** Can check against Proxmox to ensure VMID available

### Challenges

- **Migration:** Existing modules with manual VMIDs need handling
- **Multi-node:** More complex with multiple Proxmox nodes
- **Backup/restore:** VMID mapping must be preserved
- **Documentation:** Need to explain both auto and manual modes

### Recommendation

**Phase 0:** Manual VMID required (current state)
**Phase 0.5:** Simple counter-based auto-allocation (Option A)
**Phase 1:** Hybrid approach with Proxmox sync (Option C)

This progressive enhancement allows us to ship Phase 0 without auto-allocation, then add it as a quality-of-life improvement.

### Related Documents

- [PHASE0_PART4_IMPLEMENTATION_PLAN.md](./PHASE0_PART4_IMPLEMENTATION_PLAN.md) - Current manual VMID configuration
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md) - Module installation workflow

---

## Variable Grouping and Naming Conventions

**Status:** Deferred (Configuration simplification eliminated most manual variables)
**Priority:** Low (revisit only if manual configuration returns)
**Original Context:** Phase 0 Part 4 planning

### Problem Statement

Should module variables use flat structure (`vmid`, `hostname`, `container_ip`) or grouped structure with naming conventions (`vm_vmid`, `vm_hostname`, `vm_ip`) or true nested structure (`vm.vmid`, `vm.network.ip`)?

**Original concern:** VM infrastructure variables (vmid, cores, memory, vlan) mixed with application-specific variables (admin_email, primary_domain) creates flat namespace that could become unwieldy.

### Why Deferred

**Configuration simplification (Phase 0 Part 4) eliminated this problem:**
- VM infrastructure variables → automated (IPAM, well-known capabilities, zone config)
- Inventory variables → auto-derived
- Application variables → minimal (most from system config or capabilities)

**Result:** Modules now have 0-5 manual variables instead of 15+, making grouping less critical.

### Three Options Analyzed

**Option A: True Nested Structure (Dot Notation)**
```yaml
variables:
  - name: vm.vmid
  - name: vm.network.ip
  - name: vm.resources.cores
```

**Pros:** Semantic grouping, bulk operations possible
**Cons:** Complex path resolution, database query complexity, verbose templates

---

**Option B: Hybrid (Underscore Prefix + Dot for Special)**
```yaml
variables:
  - name: vm_vmid          # Underscore = grouping convention
  - name: vm_ip
  - name: inventory.hostname  # Dot = special namespace
```

**Pros:** Simple implementation, visual grouping, backwards compatible
**Cons:** Convention not enforced, no bulk operations

---

**Option C: Flat (Current)**
```yaml
variables:
  - name: vmid
  - name: container_ip
  - name: cores
```

**Pros:** Simplest, no ambiguity
**Cons:** No semantic grouping

### Original Recommendation

**Hybrid approach (Option B)** with naming conventions:
- `vm_*` for infrastructure (vm_vmid, vm_cores)
- No prefix for application variables (admin_email)
- Dot notation for special namespaces (inventory.*, system.*)

### When to Revisit

Only revisit if:
1. Modules start requiring 10+ manual variables again
2. Variable namespace collisions become frequent
3. Users request semantic grouping for clarity

For Phase 0, the reduced variable count makes this optimization unnecessary.

### Related Documents

- [CONFIGURATION_SIMPLIFICATION_DESIGN.md](./CONFIGURATION_SIMPLIFICATION_DESIGN.md) - Why we have 0 manual variables now
- [VARIABLE_GROUPING_DECISION.md](./VARIABLE_GROUPING_DECISION.md) - Full analysis (archived)

---

---

## Dynamic Capability Secret Permissions

**Status:** Deferred to Phase 1+
**Current Approach:** Manifest-declared allowlists (Phase 0 Part 5)
**Related:** [ACCESSING_SECURE_DATA_FROM_CAPABILITIES.md](./ACCESSING_SECURE_DATA_FROM_CAPABILITIES.md)

### Problem

Phase 0 uses manifest-declared capability-to-capability allowlists for secret access:

```yaml
# dns-external declares which capabilities can access its secrets
provides:
  capabilities:
    - name: dns_external
      secrets:
        - name: tsig
          readable_by: ["public_web"]
```

This works well when:
- Capability author anticipates all consumers
- Access requirements are static
- Users trust capability authors to set correct allowlists

But breaks down when:
- User wants to grant ad-hoc access to custom module
- Debugging requires temporary secret access
- Security audit requires revoking access without modifying manifests

### Proposed Solution: Runtime Permission Grants

Allow users to grant/revoke secret access during module import or via CLI:

#### User Experience

**During Import (Interactive Prompt):**
```bash
$ conductor module import ../modules/caddy

Importing module: caddy

┌─────────────────────────────────────────────────────────────┐
│ Permission Request                                          │
├─────────────────────────────────────────────────────────────┤
│ Consumer: caddy (Caddy Web Server)                         │
│ Provider: dns_external capability (from dns-external)       │
│                                                             │
│ Requested Access:                                           │
│   • READ secret 'tsig' from dns_external capability        │
│                                                             │
│ Reason:                                                     │
│   • Required for RFC2136 DNS-01 ACME challenges            │
│                                                             │
│ Security Note:                                              │
│   This allows caddy to decrypt and read the TSIG secret    │
│   owned by dns_external.                                   │
└─────────────────────────────────────────────────────────────┘

Grant permission? [y/N]: y

✓ Permission granted
✓ Module imported successfully
```

**With Auto-Grant Flag:**
```bash
conductor module import ../modules/caddy --auto-grant-permissions
```

**Via CLI (Post-Import):**
```bash
# Grant access
conductor capability grant-permission caddy dns_external tsig

# Revoke access
conductor capability revoke-permission caddy dns_external tsig

# List grants
conductor capability list-permissions
# Consumer    Provider       Secret    Granted At           Granted By
# caddy       dns_external   tsig      2026-03-08 10:00     user
```

#### Implementation Approach

**Database Schema:**
```sql
CREATE TABLE `capability_permissions` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `consumer_module_id` text NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  `provider_capability_name` text NOT NULL,
  `secret_name` text NOT NULL,
  `granted_at` integer DEFAULT (unixepoch()) NOT NULL,
  `granted_by` text DEFAULT 'user' NOT NULL,
  UNIQUE(consumer_module_id, provider_capability_name, secret_name)
);
```

**Resolution Logic:**
```typescript
// During variable resolution:
// 1. Check manifest allowlist (capability-to-capability)
// 2. If not in allowlist, check runtime permissions table
// 3. If neither, deny access
```

**Precedence:**
- Manifest allowlist always grants access (can't be revoked via CLI)
- Runtime permissions supplement manifest allowlist
- Users can grant broader access than manifest allows

### Benefits

- **Flexibility:** Grant ad-hoc access without modifying manifests
- **Security Auditing:** Track who granted which permissions and when
- **Debugging:** Temporary access for troubleshooting
- **User Control:** Users have final say over secret access

### Challenges

- **State Management:** Need to track permissions in database
- **UI Complexity:** More prompts during import (can use auto-grant flag)
- **Security:** Users might grant access without understanding implications
- **Documentation:** Need to explain both allowlist and runtime permission models

### Why Deferred

Phase 0 manifest-declared allowlists are simpler and sufficient for:
- Well-known capability relationships (dns_external → public_web)
- Module authors controlling their own ecosystems
- Deterministic, reproducible setups

Runtime permissions add complexity and user decisions that can be deferred until needed.

---

## Capability Functions API

**Status:** Deferred to Phase 1+
**Complexity:** High (requires module API framework)
**Related:** [CONFIGURATION_SIMPLIFICATION_DESIGN.md](./CONFIGURATION_SIMPLIFICATION_DESIGN.md)

### Problem

Currently, modules share secrets to enable cross-module operations. For example, caddy needs the TSIG secret to update DNS records.

**Security concern:** Sharing secrets gives broad access. Caddy can perform any DNS operation, not just what's needed for ACME.

### Proposed Solution: Function Calls Instead of Secret Sharing

Instead of sharing the TSIG secret, dns-external exposes a function that caddy can call:

```yaml
# dns-external provides function
provides:
  capabilities:
    - name: dns_external
      functions:
        - name: update_record
          description: "Update DNS record dynamically"
          parameters:
            - name: record_name
            - name: record_type
            - name: record_value

# caddy calls function
requires:
  capabilities:
    - dns_external

variables:
  uses:
    - name: dns_update_result
      source: capability_function
      from: dns_external.update_record
      args:
        record_name: "_acme-challenge.{{ domain }}"
        record_type: "TXT"
        record_value: "{{ acme_challenge }}"
```

### Why This Is Hard

**Problem 1: Caddy doesn't know about Conductor**

Caddy is a standalone binary that expects to make RFC2136 DNS updates directly. It doesn't have a module system or API to call Conductor functions.

**Potential Solution:**
- Wrap Caddy in a Conductor shim that intercepts DNS update requests
- Extremely complex, fragile, and hard to maintain
- Breaks whenever Caddy updates

**Problem 2: Runtime vs. Generation-Time**

Conductor generates static configuration files. Function calls would need to happen at runtime (when Caddy requests a certificate), not during generation.

**Potential Solution:**
- Run Conductor daemon alongside modules
- Modules make API calls to daemon
- Daemon routes calls to capability providers
- Requires complete module lifecycle management system

### Why Deferred

This is a Phase 1+ feature that requires:
- Module API framework
- Runtime daemon/agent architecture
- Module lifecycle management (start, stop, health checks)
- API authentication and authorization
- Error handling and retries

For Phase 0, secret sharing via manifest allowlists is sufficient and much simpler.

---

## Capability Secret Rotation

**Status:** Future enhancement
**Priority:** Medium (nice to have for security best practices)

### Problem

Long-lived secrets (like TSIG keys) should be rotated periodically for security. Currently, rotating a capability secret requires:
1. Generate new secret value
2. Update capability secret in database
3. Regenerate all consumer modules
4. Deploy updated configurations

No tracking of when secret was last rotated or what the previous value was.

### Proposed Solution

Add rotation tracking to capability secrets:

```sql
ALTER TABLE capability_secrets ADD COLUMN previous_value text;
ALTER TABLE capability_secrets ADD COLUMN previous_iv text;
ALTER TABLE capability_secrets ADD COLUMN previous_auth_tag text;
ALTER TABLE capability_secrets ADD COLUMN rotated_at integer;
```

**CLI Command:**
```bash
# Rotate secret (auto-generate new value)
conductor capability rotate-secret dns_external tsig

# Rotate with specific value
conductor capability rotate-secret dns_external tsig --value "new-base64-encoded-secret"
```

**Rotation Flow:**
1. Store current value in `previous_*` columns
2. Generate new value and store in primary columns
3. Record `rotated_at` timestamp
4. Regenerate all modules that access this secret
5. Optionally deploy updated configurations

**Grace Period:**
Keep previous value for configurable time (e.g., 24 hours) to allow gradual rollout without breaking existing deployments.

### Benefits

- **Security Best Practice:** Regular secret rotation reduces breach impact
- **Audit Trail:** Track when secrets were rotated
- **Graceful Transition:** Previous value allows zero-downtime rotation
- **Automation:** Can be integrated into scheduled rotation policies

### Implementation Notes

This requires:
- Tracking which modules depend on each capability secret
- Automatic regeneration of dependent modules
- Deployment coordination (or at least clear warnings)
- User notifications about required redeployments

---

## Other Future Ideas

### Module Marketplace
- Public module registry with search/discovery
- Module ratings and reviews
- Digital signatures from trusted authors
- Automated security scanning

### Advanced Capability System
- Capability versioning with compatibility checks
- Multiple providers for same capability (user selects at runtime)
- Capability health monitoring and automatic failover

### Module Updates & Rollback
- In-place module updates
- Automatic rollback on failure
- Blue/green deployment for modules
- Canary deployments with gradual rollout

### Enhanced UI
- Visual module dependency graph
- Real-time deployment logs with syntax highlighting
- Interactive troubleshooting wizard
- Module configuration import/export

### Multi-Node Support
- Distribute modules across multiple Proxmox nodes
- Load balancing and high availability
- Automatic failover for critical services
- Geographic distribution for low latency
