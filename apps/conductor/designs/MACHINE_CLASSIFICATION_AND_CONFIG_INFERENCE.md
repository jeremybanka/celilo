# Machine Classification & Config Inference from Earmarked Machines

## Context

When a machine is earmarked for a module, we already know a lot about that machine - its IP, hostname, zone, hardware specs. For multi-interface machines (routers/firewalls), we could also know all their interfaces, IPs, and zones. Currently, `module config` asks the user to manually provide information we already have.

## User's Vision

Skip redundant configuration questions entirely when a module is earmarked to a machine. If we know the machine's DMZ IP is 10.0.10.254, don't ask "What is the firewall IP on DMZ?". For iptables with an earmarked router, the interview drops to a single question: the NAT IP address (which is a virtual/secondary IP not discoverable from interfaces).

## Design Decisions

### 1. Machine Classification: `host` vs `router`

Machines get classified based on their network interfaces:

- **host** - Single interface, single zone. Used as targets for normal modules (caddy, homebridge, dns-external, etc.)
- **router** - Multiple interfaces across multiple zones. Used for firewall/routing modules (iptables). It would be insecure to deploy a web server on a machine that bridges security zones.

**Detection:** During `machine add`, after SSH connectivity is established, run `ip -j addr show` (or `ip addr show` and parse) to enumerate all interfaces. If >1 non-loopback interface with IPs in different configured zones is found, classify as `router`.

**User override:** The auto-detected classification can be overridden, but the default should be correct in nearly all cases.

### 2. Network Interface Discovery

During `machine add`, detect all network interfaces via SSH:

```bash
# Get all interfaces with their IPs (JSON output for reliable parsing)
ip -j addr show
```

For each non-loopback interface with an IPv4 address:
- Record: interface name (e.g., `eth0`), IP address, subnet
- Match IP against configured zone subnets (reuse `detectZoneFromIp` logic)
- Store the full interface map on the machine record

**Example result for a firewall machine:**
```json
{
  "interfaces": [
    { "name": "eth0", "ipAddress": "192.168.0.254", "zone": "internal" },
    { "name": "eth1", "ipAddress": "10.0.10.254", "zone": "dmz" },
    { "name": "eth2", "ipAddress": "10.0.20.254", "zone": "app" },
    { "name": "eth3", "ipAddress": "10.0.30.254", "zone": "secure" }
  ]
}
```

For a single-interface host, this would just be:
```json
{
  "interfaces": [
    { "name": "eth0", "ipAddress": "192.168.1.50", "zone": "internal" }
  ]
}
```

### 3. Schema Changes

**`machines` table additions:**

| Field | Type | Description |
|-------|------|-------------|
| `role` | `'host' \| 'router'` | Machine classification |
| `interfaces` | JSON array | All detected network interfaces |

**`NetworkInterface` type:**
```typescript
interface NetworkInterface {
  name: string;        // e.g., "eth0"
  ipAddress: string;   // e.g., "10.0.10.254"
  zone: NetworkZone;   // Matched zone, or "unknown" if no subnet match
}
```

**Migration from existing `zone` field:**
- Keep `zone` as the "primary zone" (the zone of the IP the user provided during `machine add`)
- `interfaces` provides the complete picture
- For existing machines without interfaces data, `interfaces` defaults to `[{ name: "unknown", ipAddress: machine.ipAddress, zone: machine.zone }]`

### 4. Config Interview: Skip Known Variables

During the config interview (`config-interview.ts`), when a module is earmarked to a machine, check if a variable can be inferred from the machine before prompting the user.

**Inference rules for earmarked machines:**

| Module Variable | Machine Source | Condition |
|----------------|---------------|-----------|
| `firewall_ip` | `machine.ipAddress` | Machine is earmarked |
| `zones` (multi-select) | `machine.interfaces[*].zone` | Machine is router with interfaces |
| `zone_ip_{zone}` (per-selection) | `machine.interfaces.find(i => i.zone === zone).ipAddress` | Interface exists for that zone |
| Any `source: infrastructure` var | Already handled by infrastructure-variable-resolver | - |

**Implementation approach - new variable source: `machine`:**

Rather than special-casing iptables logic, add a general mechanism in the manifest:

```yaml
variables:
  declares:
    - name: firewall_ip
      type: string
      required: true
      source: user
      derive_from: "$machine:ipAddress"
      description: "Firewall SSH management IP"

    - name: zones
      type: string
      required: true
      source: user
      derive_from: "$machine:zones"       # Special: extracts zone list from interfaces
      options: [...]
      per_selection:
        key_pattern: "zone_ip_{value}"
        prompt: "Firewall IP on {label}:"
        derive_from: "$machine:zone_ip"   # Special: looks up interface IP by zone
```

**Behavior:**
- If `derive_from` starts with `$machine:` AND the module is earmarked to a machine, attempt to resolve from machine data
- If resolved successfully: **skip the question entirely**, store the derived value
- If resolution fails (no earmark, no matching data): fall back to normal user prompt
- This is transparent - no special handling needed per-module

### 5. What This Does NOT Apply To

- **Container services**: No machine exists yet, so nothing to infer from. Interview proceeds normally.
- **Non-earmarked machines**: No pre-association, so we can't infer. Interview proceeds normally.
- **Variables without `derive_from: "$machine:..."`**: Always prompted as usual.

## Implementation Plan

### Phase 1: Interface Discovery & Machine Classification

**Files to modify:**
- `src/services/machine-detector.ts` - Add `detectNetworkInterfaces()` function
- `src/types/infrastructure.ts` - Add `NetworkInterface` type, `MachineRole` type, update `Machine` interface
- `src/db/schema.ts` - Add `role` and `interfaces` columns to machines table
- `src/db/migrations/` - Migration for new columns
- `src/cli/commands/machine-add.ts` - Call interface detection, auto-classify, display results
- `src/cli/commands/machine-list.ts` - Show role and interface count in output
- `src/services/zone-detector.ts` - Extract `ipInSubnet` and zone-matching logic into reusable function for matching multiple IPs

**Interface detection command:**
```bash
ip -j addr show 2>/dev/null || ip addr show
```
Parse JSON output (preferred) or fall back to text parsing. Filter to:
- Non-loopback interfaces (`lo` excluded)
- Interfaces with at least one IPv4 address
- Match each IP against configured zone subnets

**Classification logic:**
```
interfaces = detectNetworkInterfaces(...)
uniqueZones = new Set(interfaces.map(i => i.zone))
role = uniqueZones.size > 1 ? 'router' : 'host'
```

### Phase 2: Config Interview Inference

**Files to modify:**
- `src/services/config-interview.ts` - Check `derive_from: "$machine:..."` before prompting
- `src/services/machine-pool.ts` - Add `getMachineForEarmarkedModule(moduleId)` helper
- `src/manifest/schema.ts` - Allow `derive_from` on user-source variables (already supported in schema, just not used for `$machine:`)

**Resolution logic in interview:**
```
For each variable to prompt:
  1. If variable has derive_from starting with "$machine:"
  2. AND module has an earmarked machine
  3. Attempt to resolve from machine data
  4. If resolved: store value, skip prompt, log "Inferred {name} from earmarked machine {hostname}"
  5. If not resolved: prompt as normal
```

**Special derivation keys:**
- `$machine:ipAddress` → machine's primary IP
- `$machine:hostname` → machine's hostname
- `$machine:zone` → machine's primary zone
- `$machine:zones` → comma-separated list of zones from interfaces (for multi-select)
- `$machine:zone_ip` → used in `per_selection.derive_from`, looks up interface IP by zone name

### Phase 3: Update iptables Module Manifest

**Files to modify:**
- `conductor/modules/iptables/manifest.yml` - Add `derive_from: "$machine:..."` to applicable variables

### Phase 4: Infrastructure Selection Guards

**Files to modify:**
- `src/services/infrastructure-selector.ts` - Validate machine role matches module requirements

**Guard logic (hard errors, not warnings):**
- If module is a firewall type (declares `provides.capabilities` with name `firewall`) and earmarked machine is `host` → **error**: "Machine {hostname} is a single-interface host, but firewall modules require a router with multiple interfaces"
- If module is NOT a firewall type and earmarked machine is `router` → **error**: "Machine {hostname} is a multi-interface router. Non-firewall modules cannot be deployed on routers for security reasons."

These are hard blocks. The user must either re-classify the machine or choose different infrastructure.

## Testing Strategy

**Unit tests:**
- `detectNetworkInterfaces()` - mock SSH output, verify parsing of `ip -j addr show` output
- Classification logic - single interface → host, multiple zones → router
- Derivation resolution - `$machine:zones` with various interface configs
- Interview skip logic - verify variables are skipped when derivable, prompted when not

**Integration tests:**
- Machine add with mocked SSH that returns multi-interface output → verify role=router and interfaces stored
- Module config with earmarked router → verify zone variables auto-populated
- Module config without earmark → verify normal prompting
- Module config with earmarked host (single interface) → verify only applicable variables inferred

## Critical Files

**New:**
- None (all changes are to existing files)

**Modified:**
- `src/services/machine-detector.ts`
- `src/types/infrastructure.ts`
- `src/db/schema.ts`
- `src/cli/commands/machine-add.ts`
- `src/cli/commands/machine-list.ts`
- `src/services/config-interview.ts`
- `src/services/zone-detector.ts`
- `src/services/infrastructure-selector.ts`
- `conductor/modules/iptables/manifest.yml`

**Reference:**
- `src/services/machine-pool.ts`
- `src/manifest/schema.ts`
