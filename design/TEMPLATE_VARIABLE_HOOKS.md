# Declarative Variable Derivation

**Status**: Draft
**Date**: 2026-03-10
**Author**: Architecture discussion
**Related**: TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md, P0PART4_RETROSPECTIVE_IMPLEMENTATION_PLAN.md

## Problem Statement

### The Plugin Pollution Problem

As plugins become more sophisticated, they need to derive configuration variables from system config and other sources. Currently, this logic is being added directly to Conductor's core (`buildResolutionContext()` in `context.ts`), which violates the plugin architecture principle:

**There should NEVER be code in Conductor that is specifically there to support a plugin.**

Example of the problem:
```typescript
// conductor/backend/src/variables/context.ts
function autoDeriveVpsVariables(...) {
  // This function exists ONLY for dns-external plugin
  // If we add 20 plugins, we'll have 20 plugin-specific functions here
  if (hasVpsIp) {
    derived.primary_domain = systemConfig['primary_domain'];
    derived.vps_hostname = `${hostname}.${primaryDomain}`;
    // ... dns-external specific logic
  }
}
```

**This leads to:**
- Conductor core polluted with plugin-specific logic
- No clear separation of concerns
- Hard to maintain (20 plugins = 20 special cases in core)
- Plugins are not truly self-contained
- Can't ship plugins independently of Conductor

### Design Principle

**Bright Line Rule**: Conductor orchestrates plugins but never contains plugin-specific business logic. All plugin behavior must live within the plugin directory.

## Solution: Declarative Template-Based Derivation

Allow plugins to declare variable derivation using simple template strings in their manifest. This covers the vast majority of use cases:

- Copy system config values
- String interpolation between variables
- Reference capability data
- Simple concatenation

For complex derivation logic (loops, conditionals, transformations), see `plans/future/TYPESCRIPT_DERIVATION_HOOKS.md` (deferred per YAGNI principle).

## Declarative Derivation

### Manifest Syntax

```yaml
variables:
  declares:
    - name: primary_domain
      type: string
      required: false
      description: "Primary DNS zone domain name"
      derive_from: "$system:primary_domain"
      # If user sets this explicitly, derivation is skipped

    - name: vps_hostname
      type: string
      required: false
      description: "VPS FQDN (e.g., dns-ext.example.net)"
      derive_from: "{hostname}.{primary_domain}"
      # Can reference other plugin variables

    - name: tunnel_endpoint
      type: string
      required: false
      derive_from: "{vps_ip}:51821"
      # Simple string templating
```

### Derivation Rules

1. **Source precedence**:
   - User-provided value (explicit config) ALWAYS wins
   - If user hasn't set the variable, run derivation
   - If derivation fails (missing dependencies), variable remains unset

2. **Template syntax**:
   - `$system:key` - System config value
   - `$system_secret:key` - System secret value
   - `{variable_name}` - Plugin's own variable (selfConfig)
   - `$capability:name.path` - Capability data
   - Plain text + template interpolation

3. **Dependency resolution**:
   - Variables are resolved in declaration order
   - Can reference previously-declared variables
   - Cannot create circular dependencies (validation error)

4. **Type handling**:
   - Only works for `type: string` variables
   - Result is always a string
   - For complex types (arrays, objects), use TypeScript approach

### Implementation

**File**: `conductor/backend/src/variables/declarative-derivation.ts`

```typescript
import type { VariableDeclare } from '../manifest/schema';
import type { ResolutionContext } from './types';

/**
 * Resolve declarative variable derivation from manifest
 *
 * Policy function - pure template substitution
 *
 * @param variable - Variable declaration with derive_from
 * @param context - Resolution context (selfConfig, systemConfig, etc.)
 * @returns Derived value or undefined if dependencies missing
 */
export function resolveDeclarativeDerivation(
  variable: VariableDeclare,
  context: ResolutionContext,
): string | undefined {
  if (!variable.derive_from) {
    return undefined;
  }

  const template = variable.derive_from;
  let result = template;

  // Replace $system:key patterns
  result = result.replace(/\$system:([a-zA-Z0-9_.]+)/g, (match, key) => {
    const value = context.systemConfig[key];
    if (value === undefined) {
      throw new Error(`Missing system config: ${key} (required by ${variable.name})`);
    }
    return value;
  });

  // Replace $system_secret:key patterns
  result = result.replace(/\$system_secret:([a-zA-Z0-9_.]+)/g, (match, key) => {
    const value = context.systemSecrets[key];
    if (value === undefined) {
      throw new Error(`Missing system secret: ${key} (required by ${variable.name})`);
    }
    return value;
  });

  // Replace {variable_name} patterns
  result = result.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, varName) => {
    const value = context.selfConfig[varName];
    if (value === undefined) {
      throw new Error(`Missing variable: ${varName} (required by ${variable.name})`);
    }
    return value;
  });

  // Replace $capability:name.path patterns
  result = result.replace(/\$capability:([a-zA-Z0-9_]+)\.([a-zA-Z0-9_.]+)/g, (match, capName, path) => {
    const capData = context.capabilities[capName];
    if (!capData) {
      throw new Error(`Missing capability: ${capName} (required by ${variable.name})`);
    }

    const value = getNestedProperty(capData, path);
    if (value === undefined) {
      throw new Error(`Missing capability field: ${capName}.${path} (required by ${variable.name})`);
    }
    return String(value);
  });

  return result;
}

/**
 * Get nested property from object using dot notation
 */
function getNestedProperty(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;

  for (const part of parts) {
    if (current && typeof current === 'object' && part in (current as Record<string, unknown>)) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }

  return current;
}

/**
 * Apply all declarative derivations from manifest
 *
 * Planning function - processes variable declarations in order
 *
 * @param manifest - Plugin manifest
 * @param context - Resolution context (will be mutated with derived values)
 */
export function applyDeclarativeDerivations(
  manifest: PluginManifest,
  context: ResolutionContext,
): void {
  const variables = manifest.variables?.declares ?? [];

  for (const variable of variables) {
    // Skip if user already provided value
    if (context.selfConfig[variable.name] !== undefined) {
      continue;
    }

    // Skip if no derivation defined
    if (!variable.derive_from) {
      continue;
    }

    // Only works for string types
    if (variable.type !== 'string') {
      throw new Error(
        `Declarative derivation only supports string types (variable: ${variable.name}, type: ${variable.type})`
      );
    }

    try {
      const derived = resolveDeclarativeDerivation(variable, context);
      if (derived !== undefined) {
        context.selfConfig[variable.name] = derived;
      }
    } catch (error) {
      // If derivation fails due to missing dependencies, that's okay
      // Variable remains unset (will be caught by required validation later)
      if (variable.required) {
        throw error; // But if it's required, propagate the error
      }
    }
  }
}
```

**Integration in `buildResolutionContext()`**:

```typescript
// After fetching all config sources, before persisting to database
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

  // Apply declarative derivations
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

## dns-external Plugin Refactoring

## dns-external Plugin Refactoring

### Updated Manifest

```yaml
id: dns-external
name: DNS External (Authoritative)
version: 1.0.0
description: External authoritative DNS server with dynamic DNS support

provides:
  capabilities:
    - name: dns_external
      version: 1.0.0
      data:
        server:
          ip:
            primary: $self:vps_ip
        tsig:
          key_name: $self:tsig_key_name
          algorithm: hmac-sha256
        zone:
          primary_domain: $self:primary_domain

variables:
  declares:
    # Only ONE required user input!
    - name: vps_ip
      type: string
      required: true
      description: VPS IP address (e.g., 192.0.2.20)
      source: user
      pattern: "^(?:[0-9]{1,3}\\.){3}[0-9]{1,3}$"

    # Auto-derived from well-known capability (Phase 0 Part 4)
    - name: hostname
      type: string
      required: false
      description: Short hostname for the VPS (e.g., dns-ext)
      # Auto-assigned by well-known capability system (existing)

    # Declarative derivation - simple template
    - name: primary_domain
      type: string
      required: false
      description: Primary DNS zone domain name
      derive_from: "$system:primary_domain"

    # Declarative derivation - string interpolation
    - name: vps_hostname
      type: string
      required: false
      description: VPS FQDN (e.g., dns-ext.example.net)
      derive_from: "{hostname}.{primary_domain}"

    # Complex derivation - comma-separated list
    # NOTE: This is a limitation of declarative templates
    # For now, provide sensible default or require user input
    # Future: Extended template syntax or TypeScript hooks (see plans/future/)
    - name: home_networks
      type: string
      required: false
      default: "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"
      description: Comma-separated list of home network CIDRs

    # Optional with defaults
    - name: home_tunnel_ip
      type: string
      required: false
      default: "10.255.254.1/30"
      description: Home side IP for tunnel endpoint

    - name: vps_tunnel_ip
      type: string
      required: false
      default: "10.255.254.2/30"
      description: VPS side IP for tunnel endpoint

    - name: tunnel_listen_port
      type: number
      required: false
      default: 51821
      description: WireGuard listen port on VPS

    - name: zone_records
      type: array
      required: false
      default: []
      description: DNS zone records for primary domain
```

### Result

**User experience**:
```bash
# Only ONE required config!
conductor plugin config set dns-external vps_ip 192.0.2.20
conductor plugin generate dns-external

# All other values auto-derived:
# - hostname: "dns-ext" (from well-known capability)
# - primary_domain: "example.com" (declarative: $system:primary_domain)
# - vps_hostname: "dns-ext.example.com" (declarative: {hostname}.{primary_domain})
# - home_networks: "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24" (default value)
# - Other values use defaults
```

## Limitations and Future Work

**Current Limitations**:

1. **String-only derivations**: Only supports `type: string` variables
   - Arrays, objects, numbers must use defaults or user config

2. **No iteration/loops**: Cannot iterate over dynamic lists
   - Example: `home_networks` cannot dynamically join all system network zones
   - Workaround: Use sensible default value

3. **No conditional logic**: Cannot use if/else or complex expressions
   - Example: Cannot derive different values based on plugin type (VPS vs container)
   - Workaround: Declare multiple variables with different derivations

4. **Limited operators**: Only template substitution, no arithmetic or string functions
   - Cannot do: substring, uppercase, arithmetic, etc.

**When These Limitations Become a Problem**:

If multiple plugins need complex derivation logic beyond simple templates, consider implementing TypeScript-based derivation hooks. See `plans/future/TYPESCRIPT_DERIVATION_HOOKS.md` for complete design.

**For now (Phase 0)**: Declarative templates + sensible defaults are sufficient for `dns-external` and anticipated plugins.

## Testing Strategy

### Unit Tests

**File**: `conductor/backend/src/variables/declarative-derivation.test.ts`

```typescript
describe('resolveDeclarativeDerivation', () => {
  test('resolves system config reference', () => {
    const variable: VariableDeclare = {
      name: 'primary_domain',
      type: 'string',
      derive_from: '$system:primary_domain',
    };

    const context = {
      systemConfig: { primary_domain: 'example.com' },
    } as ResolutionContext;

    const result = resolveDeclarativeDerivation(variable, context);
    expect(result).toBe('example.com');
  });

  test('resolves string interpolation', () => {
    const variable: VariableDeclare = {
      name: 'vps_hostname',
      type: 'string',
      derive_from: '{hostname}.{primary_domain}',
    };

    const context = {
      selfConfig: { hostname: 'dns-ext', primary_domain: 'example.com' },
    } as ResolutionContext;

    const result = resolveDeclarativeDerivation(variable, context);
    expect(result).toBe('dns-ext.example.com');
  });

  test('throws on missing dependency', () => {
    const variable: VariableDeclare = {
      name: 'vps_hostname',
      type: 'string',
      derive_from: '{hostname}.{primary_domain}',
    };

    const context = {
      selfConfig: { hostname: 'dns-ext' }, // missing primary_domain
    } as ResolutionContext;

    expect(() => resolveDeclarativeDerivation(variable, context)).toThrow(
      'Missing variable: primary_domain'
    );
  });
});
```

### Integration Tests

**File**: `conductor/backend/test-integration/variables/derivation.test.ts`

```typescript
describe('Variable Derivation Integration', () => {
  test('dns-external derives all variables from minimal config', async () => {
    const db = getTestDb();

    // Set up system config
    await db.insert(systemConfig).values([
      { key: 'primary_domain', value: 'example.com' },
      { key: 'network.dmz.subnet', value: '10.0.10.0/24' },
      { key: 'network.app.subnet', value: '10.0.20.0/24' },
      { key: 'network.secure.subnet', value: '10.0.30.0/24' },
    ]);

    // Import dns-external plugin
    await importPlugin('dns-external', db);

    // Set ONLY vps_ip
    await db.insert(pluginConfigs).values({
      pluginId: 'dns-external',
      key: 'vps_ip',
      value: '192.0.2.20',
    });

    // Build resolution context (triggers derivation)
    const context = await buildResolutionContext('dns-external', db);

    // Verify all derived values
    expect(context.selfConfig.hostname).toBe('dns-ext'); // From well-known
    expect(context.selfConfig.primary_domain).toBe('example.com'); // Declarative
    expect(context.selfConfig.vps_hostname).toBe('dns-ext.example.com'); // Declarative
    expect(context.selfConfig.home_networks).toBe('10.0.10.0/24,10.0.20.0/24,10.0.30.0/24'); // Default
  });
});
```

## Migration Path

### Phase 1: Implement Declarative Derivation
1. Create `declarative-derivation.ts` with template substitution support
2. Add `derive_from` field to manifest schema (`VariableDeclare` interface)
3. Update `buildResolutionContext()` to call `applyDeclarativeDerivations()`
4. Add unit tests for template resolution

### Phase 2: Refactor dns-external Plugin
1. Update `manifest.yml` with `derive_from` declarations
2. Remove unused variables (`tunnel_type`, `home_gateway_ip`)
3. Remove `autoDeriveVpsVariables()` from `context.ts`
4. Update integration tests to verify derivations

### Phase 3: Update Test Fixtures
1. Simplify `test-values.yml` to only specify `vps_ip`
2. Regenerate golden files with derived values
3. Verify all tests pass

### Phase 4: Documentation
1. Add derivation guide to `PLUGIN_DEVELOPMENT_GUIDE.md`
2. Update `TECHNICAL_DESIGN_PLUGIN_LIFECYCLE.md` with derivation section
3. Document limitations and workarounds

## Open Questions

1. **Error handling**: Should derivation failures block generation, or fall back to defaults?
   - **Decision**: Block generation (fail fast)
   - Missing dependencies should be caught during validation

2. **Circular dependencies**: How do we detect and prevent circular derivations?
   - Example: `var_a` derives from `var_b`, `var_b` derives from `var_a`
   - **Solution**: Process variables in declaration order, fail on undefined references

3. **Debugging**: How do plugin authors debug derivation logic?
   - **Proposal**: Add `conductor plugin config show-derived <plugin>` command
   - Shows derivation process step-by-step with sources

4. **Extended syntax**: Should we add helper functions to templates?
   - Examples: `{uppercase:variable}`, `{join:,network.*.subnet}`
   - **Decision**: Defer until needed (YAGNI)

## Success Criteria

- [ ] No plugin-specific logic in `context.ts` or any Conductor core files
- [ ] `dns-external` generates with only `vps_ip` configuration
- [ ] Declarative derivations work for simple string templates
- [ ] All tests pass (unit + integration)
- [ ] Plugin authors can declare variable derivations in manifest
- [ ] Documentation explains derivation syntax and limitations
- [ ] `conductor plugin config show-derived` command shows derivation process

## Approval

- [ ] Architecture reviewed and approved
- [ ] Security model reviewed
- [ ] Implementation plan approved
- [ ] Ready to begin implementation
