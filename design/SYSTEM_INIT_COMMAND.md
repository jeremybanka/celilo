# System Init Command Design

## Status
🚧 **DRAFT** - Requires detailed system config derivation design

## Related Documents
- [TEMPLATE_VARIABLE_HOOKS.md](./TEMPLATE_VARIABLE_HOOKS.md) - Declarative derivation for plugin variables
- `conductor/schemas/system_config.json` - System configuration schema

## Problem

First-time users encounter a wall of missing variable errors when trying to use Conductor. No guidance on what system configuration is required or how to set it up.

```
Error: Failed to resolve variables in templates:
  $system:proxmox.api_url: System variable 'proxmox.api_url' not found
  $self:target_node: Self variable 'target_node' not found
  ...
```

## Solution Overview

Add `conductor system init` command with:
- **Interactive prompts** for base configuration values only
- **Declarative derivation** for computed values (parallel to plugin system)
- **Reasonable defaults** for all fields
- **`--accept-defaults` flag** for testing/automation
- **Validation** using existing schema
- **Progress feedback** showing what's being configured

## Key Design Decision: System Config Derivation

**Critical insight:** System configuration has the same derivation needs as plugin variables.

### Example: Network Zone Derivation

**User enters (base value):**
```yaml
networks.dmz: "10.0.10.0/24"
```

**System automatically derives:**
```yaml
network.dmz.subnet: "10.0.10.0/24"      # Copy base value
network.dmz.gateway: "10.0.10.1"        # First usable IP
network.dmz.broadcast: "10.0.10.255"    # Last IP
network.dmz.vlan: 10                    # Default or derived from zone ID
network.dmz.bridge: "vmbr0"             # System-wide default
```

**User only enters ONE value, gets FIVE configuration keys.**

### Parallel to Plugin Derivation

Plugin variables already support declarative derivation (see `TEMPLATE_VARIABLE_HOOKS.md`):

```yaml
# Plugin manifest
variables:
  declares:
    - name: vps_hostname
      type: string
      derive_from: "{hostname}.{primary_domain}"
```

We need the SAME system for system configuration:

```json
// system_config.json (proposed)
{
  "properties": {
    "networks.dmz": {
      "type": "string",
      "pattern": "^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}/\\d{1,2}$",
      "default": "10.0.10.0/24",
      "description": "DMZ network CIDR (base value for zone configuration)"
    },
    "network.dmz.subnet": {
      "type": "string",
      "derive_from": "$system:networks.dmz",
      "description": "DMZ subnet CIDR (derived from networks.dmz)"
    },
    "network.dmz.gateway": {
      "type": "string",
      "derive_from": "first_ip($system:networks.dmz)",
      "description": "DMZ gateway IP (first IP in subnet)"
    }
  }
}
```

**⚠️ Complexity:** This requires extending the derivation system to support:
1. Copying values: `derive_from: "$system:networks.dmz"`
2. Functions: `first_ip(cidr)`, `last_ip(cidr)`, `network_address(cidr)`
3. Applying derivations during `system init` and `system config set`

**⚠️ Scope:** This may require a separate design document: `SYSTEM_CONFIG_DERIVATION.md`

## Required System Configuration

All configuration defined in `conductor/schemas/system_config.json` (~30 properties).

### Base Values (User Enters These)

**Core Infrastructure (Proxmox):**
- `proxmox.api_url` - API endpoint (e.g., `https://proxmox.local:8006/api2/json`)
- `proxmox.default_target_node` - Default node name (e.g., `pve`)
- `proxmox.lxc_template` - LXC template path
- `proxmox.root_password` (secret) - Root password for Proxmox API

**Network Zones (Base CIDRs):**
- `networks.dmz` - DMZ network CIDR (e.g., `10.0.10.0/24`)
- `networks.app` - Application network CIDR (e.g., `10.0.20.0/24`)
- `networks.secure` - Secure network CIDR (e.g., `10.0.30.0/24`)
- `networks.internal` - Internal network CIDR (e.g., `192.168.0.0/24`)

**System Settings:**
- `primary_domain` - Primary domain (e.g., `homelab.local`)
- `admin.email` - Admin email (e.g., `admin@homelab.local`)
- `ssh.public_key` - SSH public key for container access
- `dns.primary` - Primary DNS server (e.g., `1.1.1.1`)
- `dns.fallback` - Fallback DNS servers (e.g., `8.8.8.8 8.8.4.4`)

### Derived Values (System Computes These)

**From network CIDRs:**
- `network.dmz.subnet` = `networks.dmz`
- `network.dmz.gateway` = first IP in subnet
- `network.dmz.vlan` = default or zone-based
- `network.dmz.bridge` = system default
- (Same for `app`, `secure`, `internal` zones)

**From Proxmox config:**
- `vm.defaults.storage` = default storage backend

## Proposed Defaults

```yaml
proxmox:
  api_url: "https://proxmox.local:8006/api2/json"
  default_target_node: "pve"
  lxc_template: "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"

networks:
  dmz: "10.0.10.0/24"
  app: "10.0.20.0/24"
  secure: "10.0.30.0/24"
  internal: "192.168.0.0/24"

# These are auto-derived (user doesn't enter them):
network:
  dmz:
    subnet: "10.0.10.0/24"    # From networks.dmz
    gateway: "10.0.10.1"       # First IP
    vlan: 10                   # Default
    bridge: "vmbr0"            # Default
  app:
    subnet: "10.0.20.0/24"
    gateway: "10.0.20.1"
    vlan: 20
    bridge: "vmbr0"
  secure:
    subnet: "10.0.30.0/24"
    gateway: "10.0.30.1"
    vlan: 30
    bridge: "vmbr0"
  internal:
    subnet: "192.168.0.0/24"
    gateway: "192.168.0.1"
    vlan: 192
    bridge: "vmbr1"

primary_domain: "homelab.local"
admin:
  email: "admin@homelab.local"
dns:
  primary: "1.1.1.1"
  fallback: "8.8.8.8 8.8.4.4"
ssh:
  public_key: "<auto-detect from ~/.ssh/id_*.pub>"
vm:
  defaults:
    storage: "local-lvm"
```

## Command Interface

### Interactive Mode (default)

Uses a prompt library like `@inquirer/prompts` for better UX.

```bash
conductor system init

╔══════════════════════════════════════════════════════╗
║  Welcome to Conductor! Let's configure your system.  ║
╚══════════════════════════════════════════════════════╝

Proxmox Configuration
─────────────────────
? Proxmox API URL: (https://proxmox.local:8006/api2/json) ▌
  Press Enter to use default, or type custom value

? Default target node: (pve) ▌

? LXC template: (local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst) ▌

? Proxmox root password: ••••••••
  Password will be encrypted and stored securely


Network Configuration
────────────────────
Configure network zones for your infrastructure.
Each zone will auto-derive subnet, gateway, VLAN, and bridge settings.

? DMZ network (public services): (10.0.10.0/24) ▌
  Will configure: subnet, gateway (10.0.10.1), VLAN 10, bridge vmbr0

? App network (internal apps): (10.0.20.0/24) ▌
  Will configure: subnet, gateway (10.0.20.1), VLAN 20, bridge vmbr0

? Secure network (databases, auth): (10.0.30.0/24) ▌
  Will configure: subnet, gateway (10.0.30.1), VLAN 30, bridge vmbr0

? Internal network (home devices): (192.168.0.0/24) ▌
  Will configure: subnet, gateway (192.168.0.1), VLAN 192, bridge vmbr1


System Settings
───────────────
? Primary domain: (homelab.local) ▌
  Used for FQDN construction (e.g., service.homelab.local)

? Admin email: (admin@homelab.local) ▌

? Primary DNS server: (1.1.1.1) ▌

? Fallback DNS servers: (8.8.8.8 8.8.4.4) ▌

? SSH public key:
  ✓ Auto-detected: ~/.ssh/id_ed25519.pub
  Press Enter to use, or paste different key: ▌


Configuration Summary
────────────────────
✓ Proxmox configured (API, node, template)
✓ Network zones configured (dmz, app, secure, internal)
  - 16 network settings derived from 4 base CIDRs
✓ System settings configured (domain, email, DNS)
✓ SSH key configured
✓ Secrets encrypted with master key

System initialization complete! 🎉

Next steps:
  1. Import a plugin:  conductor plugin import <path>
  2. Configure plugin:  conductor plugin config set <plugin-id> <key> <value>
  3. Generate infra:    conductor plugin generate <plugin-id>
```

### Accept Defaults Mode (for testing)

No interactive prompts - uses all defaults immediately.

```bash
conductor system init --accept-defaults

Initializing Conductor with default configuration...

✓ Proxmox configuration (defaults)
✓ Network zones (dmz, app, secure, internal)
✓ System settings
✓ SSH key (auto-detected)
✓ Secrets stored

⚠ Warning: Using default values for testing/development only.
Update these before production use:
  - conductor system secret set proxmox.root_password <password>
  - conductor system config set proxmox.api_url <your-proxmox-url>
  - conductor system config set ssh.public_key "$(cat ~/.ssh/id_ed25519.pub)"

System initialization complete!
```

### Prompt Behavior Details

**Default value handling:**
- Pressing Enter without typing → uses default value
- Typing any text → overrides default
- Default shown in parentheses: `(default value)`

**Password prompts:**
- Masked input: `••••••••`
- Encryption notification shown
- Never echoed to terminal

**Auto-detection (SSH keys):**
- Checks `~/.ssh/id_ed25519.pub`, `~/.ssh/id_rsa.pub`
- Shows detected key with ✓ checkmark
- User can press Enter to accept or paste different key

**Contextual help:**
- Each prompt shows what will be derived
- Network prompts show resulting gateway, VLAN, bridge
- Clear indication of what happens automatically

## Implementation Plan

### Phase 1: System Config Derivation (Prerequisite)

**New design document required:** `SYSTEM_CONFIG_DERIVATION.md`

Must define:
1. How to extend `system_config.json` with derivation rules
2. Derivation functions needed (e.g., `first_ip(cidr)`, `last_ip(cidr)`)
3. When/where derivation happens (init time? config set time? resolution time?)
4. How to prevent circular dependencies
5. Testing strategy for derivation

**Implementation tasks:**
1. Create `src/services/system-config-derivation.ts`
2. Add derivation functions for network operations
3. Update system config set/get to apply derivations
4. Add tests for derivation logic

**Until this is complete, `system init` cannot be fully implemented.**

### Phase 2: Core System Init Functionality

**Prerequisites:** Phase 1 complete

1. **Create service** (`src/services/system-init.ts`)
   - Define base configuration (prompts user enters)
   - Define defaults for all fields
   - SSH key auto-detection
   - Integration with derivation system
   - Database persistence
   - Master key initialization

2. **Create CLI command** (`src/cli/commands/system-init.ts`)
   - Interactive prompts using `@inquirer/prompts` package
   - `--accept-defaults` flag (bypasses all prompts)
   - Progress indicators
   - Configuration summary
   - Error handling

3. **Add to CLI router** (`src/cli/index.ts`)
   - Route `system init` to new command
   - Add help text

### Phase 3: Enhanced UX

- Check if system already initialized (warn before overwriting)
- Validate Proxmox connectivity (optional check)
- SSH key format validation
- Network CIDR validation (via existing schema)
- Better error messages for validation failures

### Phase 4: Testing

**Unit Tests** (`src/services/system-init.test.ts`):
- Default value generation
- SSH key auto-detection (mock filesystem)
- Validation logic
- Database persistence

**Integration Tests** (non-interactive):
```typescript
test('system init with --accept-defaults creates all config', async () => {
  const db = getTestDb();

  await runCli(['system', 'init', '--accept-defaults'], db);

  // Verify base config
  const proxmoxUrl = await getSystemConfig('proxmox.api_url', db);
  expect(proxmoxUrl).toBe('https://proxmox.local:8006/api2/json');

  // Verify derived config
  const dmzGateway = await getSystemConfig('network.dmz.gateway', db);
  expect(dmzGateway).toBe('10.0.10.1'); // Derived from networks.dmz
});
```

**Interactive Testing:**
- Manual testing during development
- Consider `expect` scripts for automated interactive testing
- Prompt logic tested separately from CLI integration

## File Structure

```
conductor/backend/src/
├── services/
│   ├── system-config-derivation.ts  # NEW: Derivation functions
│   └── system-init.ts               # NEW: Init logic and defaults
├── cli/commands/
│   └── system-init.ts               # NEW: CLI command with prompts
└── cli/index.ts                     # MODIFY: Add routing

conductor/schemas/
└── system_config.json               # MODIFY: Add derivation metadata
```

## Dependencies

**NPM packages:**
- `@inquirer/prompts` - Interactive CLI prompts
  - Better UX than basic readline
  - TypeScript support
  - Modern async/await API

## Success Criteria

Phase 1 (Derivation):
- ✅ System config derivation functions implemented
- ✅ Entering `networks.dmz` derives all `network.dmz.*` keys
- ✅ Works for all network zones (dmz, app, secure, internal)
- ✅ Unit tests for derivation functions

Phase 2 (System Init):
- ✅ User can run `conductor system init` and answer prompts
- ✅ `--accept-defaults` works for integration tests
- ✅ All base system config set with defaults
- ✅ All derived config computed automatically
- ✅ Secrets encrypted in database
- ✅ Validation prevents invalid values
- ✅ Clear progress indicators and summary
- ✅ No errors when running `conductor plugin generate` after init

Phase 3 (Polish):
- ✅ Warning shown when reinitializing existing system
- ✅ SSH key auto-detection works
- ✅ Network CIDR validation works
- ✅ Error messages guide users to fixes

## Open Questions

1. **Derivation complexity:** Do we need full expression language, or is simple template + functions enough?
   - **Proposal:** Start with simple functions (`first_ip`, `last_ip`, `copy_value`)
   - Extend only if needed (YAGNI)

2. **When to derive:** At init time, at config-set time, or at resolution time?
   - **Proposal:** Derive at write time (init/config-set), persist derived values
   - Simpler than re-deriving every time config is read

3. **Default VLAN mapping:** How to derive VLAN IDs from zone names?
   - **Proposal:** Use simple mapping: dmz=10, app=20, secure=30, internal=192
   - Allow override via `network.{zone}.vlan` config

4. **Bridge defaults:** All zones use same bridge, or different bridges?
   - **Proposal:** dmz/app/secure use `vmbr0`, internal uses `vmbr1`
   - Makes sense for isolation (internal = separate physical network)

## Future Enhancements (Out of Scope)

- Connectivity tests for Proxmox API
- SSH key generation if none found
- Export/import configuration
- Configuration validation against installed plugins
- Interactive editing of existing configuration

## Related Work

- Existing `system config set/get` commands
- Existing system config schema (`schemas/system_config.json`)
- Secrets encryption (`src/secrets/`)
- Plugin variable derivation (`TEMPLATE_VARIABLE_HOOKS.md`)
