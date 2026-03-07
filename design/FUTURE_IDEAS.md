# Future Ideas & Enhancements

This document captures ideas for future development that are out of scope for the current phase but worth tracking.

## VPS Provisioning with Terraform

**Status:** Future enhancement
**Current State:** dns-external plugin assumes VPS already exists and is accessible
**Desired State:** Fully automated VPS provisioning using Terraform

### Motivation
Currently, the dns-external plugin configures an existing VPS (e.g., on Digital Ocean). For a complete end-to-end automation story, we should provision the VPS itself.

### Implementation Approach

1. **Add Terraform support to dns-external plugin:**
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
plugins/dns-external/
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
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Section 7 (Terraform execution)
- [PRODUCT_REQUIREMENTS.md](./PRODUCT_REQUIREMENTS.md) - UC-2 (plugin dependencies)

---

## Interactive Config Editor

**Status:** Phase 1 enhancement (after complex types)
**Priority:** Nice to have (UX improvement)

### Problem
Editing complex JSON structures via CLI is tedious for large configurations. Users must:
1. Create a JSON file manually
2. Validate JSON syntax themselves
3. Run `conductor plugin config set <id> <key> @file.json`
4. If there's an error, edit the file and repeat

This workflow is functional but not optimal for iterative editing.

### Solution

Add an interactive edit mode similar to `kubectl edit`:

```bash
conductor plugin config edit dns-external zone_records
# Opens $EDITOR with current JSON
# Validates on save
# Shows diff before applying
# Prompts for confirmation
```

### User Experience

```bash
$ conductor plugin config edit dns-external zone_records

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
   const tempFile = `/tmp/conductor-edit-${pluginId}-${key}-${Date.now()}.json`;
   const currentValue = await getPluginConfig(pluginId, key);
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
   await validateAgainstSchema(pluginId, key, newValue);  // Schema validation

   const diff = generateDiff(currentValue, newValue);
   console.log(diff);
   ```

5. **Prompt for confirmation:**
   ```typescript
   const confirmed = await prompt('Apply changes? [y/N]: ');
   if (confirmed === 'y') {
     await setPluginConfig(pluginId, key, newValue);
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
conductor plugin config edit-web dns-external zone_records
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
**Current State:** Users must manually specify VMID for each plugin

### Problem

Every plugin that creates a Proxmox container requires the user to specify a unique VMID:

```bash
conductor plugin config set homebridge vmid 2110
conductor plugin config set caddy vmid 2120
conductor plugin config set dns-external vmid 2130
```

**Issues with current approach:**
- User must track VMID assignments manually
- Risk of VMID collisions (user accidentally uses same ID twice)
- No validation that VMID is available on Proxmox
- Extra cognitive load (users must remember/document VMID ranges)
- Makes plugin installation less seamless

### Desired State

**Automatic VMID allocation with sensible defaults:**

```bash
conductor plugin install homebridge
# Automatically allocates next available VMID (e.g., 2110)

conductor plugin install caddy
# Automatically allocates 2111

conductor system config get vmid.next
# Shows next available VMID
```

**Optional manual override:**
```bash
conductor plugin config set homebridge vmid 3000
# User can still specify if desired
```

### Implementation Approach

#### Option A: Simple Counter (Phase 0.5)

**Database table:**
```sql
CREATE TABLE vmid_allocations (
  vmid INTEGER PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  allocated_at INTEGER NOT NULL,
  FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
);

-- System config stores next available VMID
INSERT INTO system_config (key, value) VALUES ('vmid.next', '2100');
```

**Allocation logic:**
```typescript
async function allocateVMID(pluginId: string, db: Database): Promise<number> {
  // Get next available VMID from system config
  const next = await getSystemConfig('vmid.next', db);
  const vmid = parseInt(next, 10);

  // Reserve VMID for plugin
  db.insert(vmid_allocations).values({
    vmid,
    plugin_id: pluginId,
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
async function allocateVMID(pluginId: string, proxmoxClient: ProxmoxClient): Promise<number> {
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
        plugin_id: pluginId,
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
async function allocateVMID(pluginId: string): Promise<number> {
  const vmid = await getNextVMIDFromCounter();
  await reserveVMID(vmid, pluginId);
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

**Per-plugin override:**
```bash
# Use auto-allocation (default)
conductor plugin install homebridge
# → Gets VMID 2110

# Manual override
conductor plugin config set homebridge vmid 3000
# → Uses 3000 instead
```

### User Experience

**Before (current):**
```bash
# User must track VMIDs manually
conductor plugin config set homebridge vmid 2110
conductor plugin config set caddy vmid 2120
conductor plugin config set dns-external vmid 2130
```

**After (with auto-allocation):**
```bash
# Conductor manages VMIDs automatically
conductor plugin install homebridge    # → VMID 2110
conductor plugin install caddy         # → VMID 2111
conductor plugin install dns-external  # → VMID 2112

# Optional: View allocations
conductor system vmid list
# VMID  Plugin         Allocated
# 2110  homebridge     2026-03-07 10:00
# 2111  caddy          2026-03-07 10:15
# 2112  dns-external   2026-03-07 10:30
```

### Benefits

- **Reduced friction:** One less thing for users to configure
- **Prevents conflicts:** System ensures VMID uniqueness
- **Better UX:** Plugin installation becomes simpler
- **Scalability:** Users can install many plugins without manual tracking
- **Validation:** Can check against Proxmox to ensure VMID available

### Challenges

- **Migration:** Existing plugins with manual VMIDs need handling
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
- [TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md](./TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md) - Plugin installation workflow

---

## Variable Grouping and Naming Conventions

**Status:** Deferred (Configuration simplification eliminated most manual variables)
**Priority:** Low (revisit only if manual configuration returns)
**Original Context:** Phase 0 Part 4 planning

### Problem Statement

Should plugin variables use flat structure (`vmid`, `hostname`, `container_ip`) or grouped structure with naming conventions (`vm_vmid`, `vm_hostname`, `vm_ip`) or true nested structure (`vm.vmid`, `vm.network.ip`)?

**Original concern:** VM infrastructure variables (vmid, cores, memory, vlan) mixed with application-specific variables (admin_email, primary_domain) creates flat namespace that could become unwieldy.

### Why Deferred

**Configuration simplification (Phase 0 Part 4) eliminated this problem:**
- VM infrastructure variables → automated (IPAM, well-known capabilities, zone config)
- Inventory variables → auto-derived
- Application variables → minimal (most from system config or capabilities)

**Result:** Plugins now have 0-5 manual variables instead of 15+, making grouping less critical.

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
1. Plugins start requiring 10+ manual variables again
2. Variable namespace collisions become frequent
3. Users request semantic grouping for clarity

For Phase 0, the reduced variable count makes this optimization unnecessary.

### Related Documents

- [CONFIGURATION_SIMPLIFICATION_DESIGN.md](./CONFIGURATION_SIMPLIFICATION_DESIGN.md) - Why we have 0 manual variables now
- [VARIABLE_GROUPING_DECISION.md](./VARIABLE_GROUPING_DECISION.md) - Full analysis (archived)

---

## Other Future Ideas

### Plugin Marketplace
- Public plugin registry with search/discovery
- Plugin ratings and reviews
- Digital signatures from trusted authors
- Automated security scanning

### Advanced Capability System
- Capability versioning with compatibility checks
- Multiple providers for same capability (user selects at runtime)
- Capability health monitoring and automatic failover

### Plugin Updates & Rollback
- In-place plugin updates
- Automatic rollback on failure
- Blue/green deployment for plugins
- Canary deployments with gradual rollout

### Enhanced UI
- Visual plugin dependency graph
- Real-time deployment logs with syntax highlighting
- Interactive troubleshooting wizard
- Plugin configuration import/export

### Multi-Node Support
- Distribute plugins across multiple Proxmox nodes
- Load balancing and high availability
- Automatic failover for critical services
- Geographic distribution for low latency
