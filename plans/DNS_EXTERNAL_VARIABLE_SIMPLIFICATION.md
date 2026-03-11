# DNS External Variable Simplification Plan

**Status**: Approved - Ready for Implementation
**Date**: 2026-03-10
**Related**: Phase 0 Part 4 - Zero-configuration systems, design/TEMPLATE_VARIABLE_HOOKS.md

## Goal

Simplify `dns-external` plugin configuration by reducing required user variables from 10 to just 1: `vps_ip`.

This will be accomplished using **declarative variable derivation** - a generic template system that allows plugins to declare how variables should be derived without adding plugin-specific code to Conductor core.

All other variables will be:
- Auto-derived from system config (via declarative templates)
- Auto-derived from well-known capability data (existing system)
- Optional with sensible defaults
- Removed if unused

## Current State vs Target State

| Variable | Current | Target | Derivation Method |
|----------|---------|--------|-------------------|
| `hostname` | Required | **Auto-derived** | Well-known capability `dns_external` → `dns-ext` (existing system) |
| `vps_ip` | Required | **Required** | User must provide (only required value!) |
| `vps_hostname` | Required | **Auto-derived** | Declarative template: `derive_from: "{hostname}.{primary_domain}"` |
| `primary_domain` | Required | **Auto-derived** | Declarative template: `derive_from: "$system:primary_domain"` |
| `tunnel_type` | Required | **REMOVE** | Only WireGuard implemented, remove variable |
| `home_gateway_ip` | Required | **REMOVE** | Not used in any templates |
| `home_tunnel_ip` | Required | **Optional (default)** | Default: `10.255.254.1/30` |
| `vps_tunnel_ip` | Required | **Optional (default)** | Default: `10.255.254.2/30` |
| `home_networks` | Required | **Optional (default)** | Default: `10.0.10.0/24,10.0.20.0/24,10.0.30.0/24` (limitation accepted) |
| `zone_records` | Required | **Optional (default)** | Default: `[]` (empty array) |

## Changes Required

### 1. Plugin Manifest Changes (`conductor/plugins/dns-external/manifest.yml`)

#### Remove Variables
- `tunnel_type` - Remove entirely (only WireGuard implemented)
- `home_gateway_ip` - Remove entirely (not used in templates)

#### Add Declarative Derivations
- `primary_domain` - Add `derive_from: "$system:primary_domain"`
- `vps_hostname` - Add `derive_from: "{hostname}.{primary_domain}"`

#### Make Variables Optional with Defaults
- `hostname` - Change `required: false` (auto-derived from well-known capability)
- `vps_hostname` - Change `required: false` (derivation added)
- `primary_domain` - Change `required: false` (derivation added)
- `home_tunnel_ip` - Already has default `10.255.254.1/30`, keep as-is
- `vps_tunnel_ip` - Already has default `10.255.254.2/30`, keep as-is
- `home_networks` - Change `required: false`, add `default: "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"`
- `zone_records` - Change `required: false`, add `default: []`

#### Keep Required
- `vps_ip` - Only user-provided value needed

### 2. Declarative Derivation Infrastructure

**New file**: `conductor/backend/src/variables/declarative-derivation.ts`

This file implements **generic** declarative template substitution - NO plugin-specific logic.

#### Core Functions

**1. `resolveDeclarativeDerivation(variable, context)`**
- Template substitution function (pure)
- Replaces `$system:key`, `{variable}`, `$capability:name.path` patterns
- Returns derived value or undefined if dependencies missing
- Throws error on missing dependencies for required variables

**2. `applyDeclarativeDerivations(manifest, context)`**
- Planning function - processes variable declarations in order
- Skips variables already set by user (user config always wins)
- Only works for `type: string` variables
- Handles errors gracefully for optional variables

#### Template Syntax Supported

| Pattern | Example | Description |
|---------|---------|-------------|
| `$system:key` | `$system:primary_domain` | System config value |
| `{variable}` | `{hostname}` | Plugin's own variable (selfConfig) |
| `$capability:name.path` | `$capability:dns_external.server.ip` | Capability data |

#### Integration into `buildResolutionContext()`

**Location**: After zone-based networking section (around line 458)

**Add new section**:
```typescript
  // Declarative variable derivation (generic, plugin-agnostic)
  if (plugin?.manifestData) {
    const manifest = plugin.manifestData as PluginManifest;
    const context: ResolutionContext = {
      pluginId,
      selfConfig,
      systemConfig: systemConfigMap,
      systemSecrets: systemSecretsMap,
      secrets: secretsMap,
      capabilities: capabilitiesMap,
    };

    // Apply declarative derivations from manifest
    applyDeclarativeDerivations(manifest, context);

    // Persist derived values to database
    for (const [key, value] of Object.entries(context.selfConfig)) {
      if (selfConfig[key] === undefined) {
        await db
          .insert(pluginConfigs)
          .values({ pluginId, key, value })
          .onConflictDoUpdate({
            target: [pluginConfigs.pluginId, pluginConfigs.key],
            set: { value },
          });

        selfConfig[key] = value;
      }
    }
  }
```

**Key difference from old approach**: This is a generic template engine, not plugin-specific logic. Works for ANY plugin that declares `derive_from` in manifest.

### 3. Schema Changes (`conductor/plugins/dns-external/schema/user_config.json`)

#### Remove from `required` array:
- `"home_gateway_ip"`
- `"zone_records"`

#### Remove from `properties`:
- `"tunnel_type"` - Delete entire property definition
- `"home_gateway_ip"` - Delete entire property definition

#### Update `zone_records` property:
```json
"zone_records": {
  "type": "array",
  "title": "DNS Zone Records",
  "description": "Array of DNS records for the primary zone",
  "default": [],
  "items": { ... }
}
```

**Final `required` array**:
```json
"required": [
  "vps_ip"
]
```

### 4. Test Fixture Updates

#### `conductor/backend/test-fixtures/test-values.yml`

Update `dns-external` plugin config to remove now-auto-derived variables:

**Before**:
```yaml
dns-external:
  hostname: "dns-ext"
  vps_ip: "192.0.2.20"
  vps_hostname: "dns-ext.example.net"
  primary_domain: "example.net"
  tunnel_type: "wireguard"
  home_gateway_ip: "203.0.113.10"
  home_tunnel_ip: "10.255.254.1/30"
  vps_tunnel_ip: "10.255.254.2/30"
  tunnel_listen_port: 51821
  home_networks: "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"
```

**After**:
```yaml
dns-external:
  vps_ip: "192.0.2.20"
  # All other values auto-derived or use defaults:
  # - hostname: auto-derived from well-known capability → "dns-ext"
  # - primary_domain: auto-derived via declarative template from system.primary_domain
  # - vps_hostname: auto-derived via declarative template: {hostname}.{primary_domain}
  # - home_networks: default "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"
  # - home_tunnel_ip: default "10.255.254.1/30"
  # - vps_tunnel_ip: default "10.255.254.2/30"
  # - tunnel_listen_port: default 51821
```

**Note**: Keep optional overrides if test needs non-default values.

#### Update Golden Files

Regenerate golden files after changes:
```bash
cd conductor/backend
bun run test:integration -- --updateSnapshot
```

Expected changes:
- `test-fixtures/golden/dns-external/ansible/inventory/host_vars/dns-ext.yml`
  - Should contain all auto-derived values
  - Should NOT contain `tunnel_type` or `home_gateway_ip`

### 5. Documentation Updates

#### `conductor/plugins/dns-external/README.md`

**Update "Configuration" section**:

**Before**:
```markdown
### User Configuration

Required during installation:

- **vps_ip** - Public IP address of VPS (e.g., `192.0.2.20`)
- **vps_hostname** - Hostname for SSH (e.g., `dns-ext.example.com`)
- **primary_domain** - DNS zone to serve (e.g., `example.com`)
- **home_gateway_ip** - Home firewall IP for WireGuard peer

Optional (with defaults):

- **tunnel_type** - `wireguard` or `ssh` (default: `wireguard`)
- **home_tunnel_ip** - Home side tunnel IP (default: `10.255.254.1/30`)
- **vps_tunnel_ip** - VPS side tunnel IP (default: `10.255.254.2/30`)
- **tunnel_listen_port** - WireGuard port (default: `51821`)
- **home_networks** - CIDRs accessible via tunnel (default: `10.0.10.0/24,10.0.20.0/24,10.0.30.0/24`)
```

**After**:
```markdown
### User Configuration

**Required:**

- **vps_ip** - Public IP address of VPS (e.g., `192.0.2.20`)

**Auto-derived** (no user configuration needed):

- **hostname** - Auto-assigned: `dns-ext` (from well-known capability)
- **primary_domain** - From system config `system.primary_domain`
- **vps_hostname** - Auto-derived: `{hostname}.{primary_domain}` (e.g., `dns-ext.example.com`)
- **home_networks** - Auto-derived from `system.network.{dmz,app,secure}.subnet`

**Optional** (with sensible defaults):

- **home_tunnel_ip** - Home side tunnel IP (default: `10.255.254.1/30`)
- **vps_tunnel_ip** - VPS side tunnel IP (default: `10.255.254.2/30`)
- **tunnel_listen_port** - WireGuard listen port (default: `51821`)
- **zone_records** - DNS zone records (default: `[]` - empty, add via UI later)
```

### 6. Well-Known Capability Verification

Verify `dns_external` capability is properly configured:

**File**: `conductor/backend/src/capabilities/well-known.ts`

**Expected**:
```typescript
dns_external: {
  canonical_hostname: 'dns-ext',
  required_zone: 'external',
  zone_enforced: true,
},
```

**Action**: No changes needed, just verify this exists.

## Implementation Order

1. ✅ **Planning** - Document approved
2. **Declarative derivation infrastructure** - Create `declarative-derivation.ts`
   - Implement `resolveDeclarativeDerivation()` function
   - Implement `applyDeclarativeDerivations()` function
   - Add unit tests for template substitution
3. **Manifest schema update** - Add `derive_from` field to `VariableDeclare` interface
4. **Context integration** - Update `buildResolutionContext()` to call declarative derivation
5. **Manifest changes** - Update `dns-external/manifest.yml`
   - Add `derive_from` to variables
   - Remove unused variables
   - Add defaults where needed
6. **Schema changes** - Update `dns-external/schema/user_config.json`
7. **Test fixture updates** - Simplify `test-values.yml` to only include `vps_ip`
8. **Regenerate golden files** - Run integration tests with snapshot update
9. **Documentation updates** - Update `dns-external/README.md`
10. **Testing** - Verify all tests pass (unit + integration)
11. **Manual testing** - Run `conductor plugin generate dns-external`

## Testing Strategy

### Unit Tests (`declarative-derivation.test.ts`)
- Test `resolveDeclarativeDerivation()` with various scenarios:
  - System config reference: `$system:primary_domain`
  - Variable interpolation: `{hostname}.{primary_domain}`
  - Capability reference: `$capability:dns_external.server.ip`
  - Missing dependencies (should throw for required, skip for optional)
  - Complex nested paths
- Test `applyDeclarativeDerivations()`:
  - Multiple variables with dependencies
  - User config precedence (user values not overwritten)
  - Declaration order dependency resolution

### Integration Tests
- Existing `dns-external` tests should pass with simplified config
- Verify golden file comparison passes
- Verify generated `host_vars` contains all auto-derived values
- Test with minimal config (only `vps_ip`) and verify all derivations work

### Manual Testing
```bash
# 1. Set up system config
conductor system config set primary_domain example.com

# 2. Generate dns-external plugin with only vps_ip
conductor plugin config set dns-external vps_ip 192.0.2.20
conductor plugin generate dns-external

# 3. Verify generated files contain auto-derived values
cat /tmp/conductor/plugins/dns-external/generated/ansible/inventory/host_vars/dns-ext.yml
# Should contain:
# - hostname: dns-ext (from well-known capability)
# - primary_domain: example.com (declarative derivation)
# - vps_hostname: dns-ext.example.com (declarative derivation)
# - home_networks: 10.0.10.0/24,10.0.20.0/24,10.0.30.0/24 (default)

# 4. Optional: Show derivation process
conductor plugin config show-derived dns-external
# (Future enhancement - shows how each variable was derived)
```

## Success Criteria

- [ ] `conductor plugin generate dns-external` requires only `vps_ip` configuration
- [ ] Auto-derived variables appear in generated inventory/host_vars
- [ ] All unit tests pass
- [ ] All integration tests pass
- [ ] Golden file comparison passes
- [ ] Documentation accurately reflects new simplified configuration
- [ ] Manual smoke test confirms one-variable configuration works

## Rollback Plan

If issues arise:
1. Revert changes to `context.ts`
2. Revert changes to `manifest.yml` and `schema/user_config.json`
3. Restore original `test-values.yml`
4. Regenerate golden files from original config

Git branch strategy:
- Create feature branch: `dns-external-simplification`
- Commit changes incrementally (context, manifest, tests)
- Easy to revert individual commits if needed

## Future Considerations

### Declarative Derivation Benefits
The declarative derivation system is **generic and plugin-agnostic**:
- Works for ANY plugin that declares `derive_from` in manifest
- No plugin-specific code in Conductor core
- Future plugins can use this pattern without Conductor changes
- Maintains bright line between plugin code and Conductor code

### Other Plugins Can Use This Pattern
Future plugins (VPS-based or container-based) can declare derivations:
```yaml
variables:
  declares:
    - name: fqdn
      derive_from: "{hostname}.$system:primary_domain"
    - name: api_url
      derive_from: "https://{fqdn}:8080"
```

### System Config Dependencies
Plugins using declarative derivations may depend on system config:
- `primary_domain` - Common for DNS-aware plugins
- Network zone configs - For multi-zone deployments
- Capability data - For cross-plugin integration

Consider adding validation to check required system config before generation.

### Extended Template Syntax (Future)
If declarative templates prove insufficient, consider adding:
- Helper functions: `{uppercase:var}`, `{lowercase:var}`
- Iteration: `{join:,network.*.subnet}` to concatenate dynamic lists
- Conditionals: `{if:condition?then:else}`

See `plans/future/TYPESCRIPT_DERIVATION_HOOKS.md` for TypeScript-based approach if template syntax becomes too complex.

## Design Decisions Made

1. **Derivation failures**: Block generation (fail fast on missing dependencies)
   - Better to fail with clear error than proceed with incomplete config

2. **User config precedence**: User-provided values ALWAYS win over derived values
   - Allows power users to override any auto-derived value
   - Derivation only applies to unset variables

3. **home_networks limitation accepted**: Use default value instead of dynamic derivation
   - Declarative templates cannot iterate over dynamic lists
   - Default value is sensible for most deployments
   - Users can override if needed
   - Future: Extended template syntax or TypeScript hooks if needed

4. **Debugging support**: Add `conductor plugin config show-derived <plugin>` command (future)
   - Shows derivation process step-by-step
   - Helps plugin authors debug derivation issues
   - Not required for initial implementation

## Approval

- [x] User reviewed and approved plan (declarative-only approach, YAGNI for TypeScript hooks)
- [x] Design documented (design/TEMPLATE_VARIABLE_HOOKS.md)
- [x] Future approach documented (plans/future/TYPESCRIPT_DERIVATION_HOOKS.md)
- [x] Implementation begun
- [x] Implementation complete
- [x] Tests passing (113 unit tests + all integration tests)
- [x] Documentation updated

## Implementation Complete

**Date**: 2026-03-11

### Results

✅ **Configuration simplified**: 10 required variables → **1 required variable** (`vps_ip`)

✅ **Generic system**: Declarative derivation works for ANY plugin, not just dns-external

✅ **No plugin pollution**: Zero plugin-specific code in Conductor core

✅ **All tests passing**:
- 22 new unit tests for declarative derivation
- 113 total variable tests passing
- All integration tests passing
- Golden files updated

### Files Modified

**Core infrastructure**:
- `conductor/backend/src/variables/declarative-derivation.ts` (new)
- `conductor/backend/src/variables/declarative-derivation.test.ts` (new)
- `conductor/backend/src/manifest/schema.ts` (added `derive_from` field)
- `conductor/backend/src/variables/context.ts` (integrated declarative derivation)

**Plugin updates**:
- `conductor/plugins/dns-external/manifest.yml` (simplified variables)
- `conductor/plugins/dns-external/schema/user_config.json` (updated required fields)
- `conductor/plugins/dns-external/README.md` (updated documentation)

**Test updates**:
- `conductor/backend/test-fixtures/test-values.yml` (simplified config)
- `conductor/backend/test-fixtures/plugins/dns-external/manifest.yml` (updated)
- `conductor/backend/test-fixtures/golden/dns-external/` (updated golden files)
- `conductor/backend/test-integration/plugin/dns-external-generation.test.ts` (updated tests)
