# TypeScript Derivation Hooks (Future Enhancement)

**Status**: Future / YAGNI
**Date**: 2026-03-10
**Related**: design/TEMPLATE_VARIABLE_HOOKS.md

## Context

This document captures the TypeScript-based derivation hook approach that was considered but deferred in favor of the simpler declarative template approach (YAGNI principle).

If we find that declarative templates are insufficient for complex variable derivation logic, this document provides a complete design for TypeScript-based hooks.

## When TypeScript Hooks Would Be Needed

| Use Case | Why Declarative Isn't Enough |
|----------|------------------------------|
| Concatenate dynamic list | Can't iterate over variable number of keys |
| Conditional logic | If VPS, do X; if container, do Y |
| Complex transformations | Parse/validate/transform data |
| Array/object construction | Declarative only supports strings |

**Current workaround**: For `home_networks`, we can use a more complex template syntax or add special operators to declarative templates.

## Plugin File Structure

```
dns-external/
├── manifest.yml
├── hooks/
│   └── onGenerate.ts          # Variable derivation function
├── schema/
│   ├── user_config.json
│   └── secrets.json
├── terraform/
│   └── ...
└── ansible/
    └── ...
```

## Hook Function Signature

**File**: `plugins/dns-external/hooks/onGenerate.ts`

```typescript
import type { DerivationContext, DerivedVariables } from '@conductor/plugin-types';

/**
 * Derive configuration variables from system config and plugin state
 *
 * This function runs during plugin generation BEFORE template resolution.
 * It can compute complex values that cannot be expressed declaratively.
 *
 * @param context - Available configuration sources
 * @returns Derived variables to merge into plugin config
 */
export default function onGenerate(context: DerivationContext): DerivedVariables {
  const derived: DerivedVariables = {};

  // Example: Concatenate network subnets
  if (!context.selfConfig.home_networks) {
    const subnets: string[] = [];

    for (const zone of ['dmz', 'app', 'secure']) {
      const subnetKey = `network.${zone}.subnet`;
      const subnet = context.systemConfig[subnetKey];
      if (subnet) {
        subnets.push(subnet);
      }
    }

    if (subnets.length > 0) {
      derived.home_networks = subnets.join(',');
    }
  }

  return derived;
}
```

## Type Definitions

**File**: `conductor/backend/src/types/plugin-hooks.ts`

```typescript
import type { PluginManifest } from '../manifest/schema';

/**
 * Context provided to plugin derivation functions
 */
export interface DerivationContext {
  /** Plugin's own configuration (user-provided values) */
  selfConfig: Record<string, string>;

  /** System-wide configuration */
  systemConfig: Record<string, string>;

  /** Registered capability data from other plugins */
  capabilities: Record<string, Record<string, unknown>>;

  /** Plugin manifest (for introspection) */
  manifest: PluginManifest;
}

/**
 * Derived variables returned from plugin derivation function
 *
 * Keys are variable names, values are derived values.
 * User-provided config always takes precedence over derived values.
 */
export interface DerivedVariables {
  [variableName: string]: string | number | boolean | unknown[];
}

/**
 * Plugin derivation function signature
 */
export type DerivationFunction = (context: DerivationContext) => DerivedVariables;
```

**Note**: `systemSecrets` removed from context - plugins should not have access to all system secrets without explicit authorization (security concern, not yet designed).

## Implementation

**File**: `conductor/backend/src/variables/typescript-derivation.ts`

```typescript
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import type { PluginManifest } from '../manifest/schema';
import type { ResolutionContext } from './types';
import type { DerivationContext, DerivationFunction, DerivedVariables } from '../types/plugin-hooks';

/**
 * Check if plugin has TypeScript derivation hook
 */
export function hasDerivationHook(pluginPath: string): boolean {
  const hookPath = join(pluginPath, 'hooks/onGenerate.ts');
  return existsSync(hookPath);
}

/**
 * Load and execute plugin's TypeScript derivation function
 *
 * Execution function - performs dynamic import and calls plugin code
 *
 * SECURITY CONSIDERATIONS:
 * - Plugin code runs in Conductor's process (same trust boundary as manifest)
 * - No network access enforced (how? TBD - see security section)
 * - Function should be pure (no side effects)
 * - Timeout enforced (5 seconds max)
 * - Errors caught and reported
 *
 * @param pluginId - Plugin identifier
 * @param pluginPath - Absolute path to plugin directory
 * @param context - Resolution context
 * @returns Derived variables
 */
export async function executeDerivationHook(
  pluginId: string,
  pluginPath: string,
  context: ResolutionContext,
): Promise<DerivedVariables> {
  const hookPath = join(pluginPath, 'hooks/onGenerate.ts');

  try {
    // Dynamic import of plugin's derivation function
    const module = await import(hookPath);
    const onGenerate = module.default as DerivationFunction;

    if (typeof onGenerate !== 'function') {
      throw new Error(`Plugin ${pluginId} onGenerate.ts must export a default function`);
    }

    // Build derivation context (subset of ResolutionContext)
    const derivationContext: DerivationContext = {
      selfConfig: context.selfConfig,
      systemConfig: context.systemConfig,
      capabilities: context.capabilities,
      manifest: context.manifest,
    };

    // Execute with timeout
    const timeoutMs = 5000; // 5 seconds
    const result = await Promise.race([
      onGenerate(derivationContext),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Derivation timeout')), timeoutMs)
      ),
    ]);

    return result;
  } catch (error) {
    throw new Error(
      `Failed to execute derivation hook for plugin ${pluginId}: ${error.message}`
    );
  }
}

/**
 * Apply TypeScript derivation hook if it exists
 *
 * Planning function - coordinates hook execution and result merging
 *
 * @param pluginId - Plugin identifier
 * @param pluginPath - Absolute path to plugin directory
 * @param context - Resolution context (will be mutated with derived values)
 */
export async function applyDerivationHook(
  pluginId: string,
  pluginPath: string,
  context: ResolutionContext,
): Promise<void> {
  if (!hasDerivationHook(pluginPath)) {
    return; // No hook, skip
  }

  const derived = await executeDerivationHook(pluginId, pluginPath, context);

  // Merge derived values into context
  // User config takes precedence (don't overwrite explicit values)
  for (const [key, value] of Object.entries(derived)) {
    if (context.selfConfig[key] === undefined) {
      // Store as JSON string if complex type
      if (typeof value === 'object') {
        context.selfConfig[key] = JSON.stringify(value);
      } else {
        context.selfConfig[key] = String(value);
      }
    }
  }
}
```

**Integration in `buildResolutionContext()`**:

```typescript
// After declarative derivations, before persisting to database
if (plugin?.manifestData) {
  const manifest = plugin.manifestData as PluginManifest;
  const pluginPath = join(PLUGINS_DIR, pluginId);

  const context: ResolutionContext = {
    pluginId,
    selfConfig,
    systemConfig: systemConfigMap,
    secrets: secretsMap,
    capabilities: capabilitiesMap,
    manifest,
  };

  // 1. Apply declarative derivations first (simple cases)
  applyDeclarativeDerivations(manifest, context);

  // 2. Apply TypeScript derivation hook (complex cases)
  await applyDerivationHook(pluginId, pluginPath, context);

  // 3. Persist derived values to database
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

## Security Considerations

**Open Questions**:

1. **How do we prevent network access?**
   - Option A: Trust plugin author (same trust as Ansible/Terraform)
   - Option B: Run in isolated Bun subprocess with network namespace restrictions
   - Option C: Static analysis to detect `fetch()`, `import()` of network modules
   - Option D: Polyfill global `fetch` to throw error

2. **How do we prevent filesystem access?**
   - Option A: Trust plugin author
   - Option B: Run in isolated subprocess with read-only filesystem
   - Option C: Static analysis to detect `fs`, `path` imports
   - Option D: Polyfill Node.js fs modules to throw errors

3. **Should hooks run in same process or isolated?**
   - Same process: Faster, simpler, trusts plugin author
   - Isolated: Safer, more complex, still need IPC for context/results

**Current thinking**: Trust plugin author (same trust boundary as manifest). If security becomes a concern, move to isolated Bun subprocess.

## Hook Validation

Validate hook signature at plugin import time:

```typescript
async function validateDerivationHook(pluginPath: string): Promise<ValidationResult> {
  if (!hasDerivationHook(pluginPath)) {
    return { valid: true }; // No hook, skip validation
  }

  try {
    const hookPath = join(pluginPath, 'hooks/onGenerate.ts');
    const module = await import(hookPath);

    if (!module.default) {
      return {
        valid: false,
        error: 'onGenerate.ts must export a default function',
      };
    }

    if (typeof module.default !== 'function') {
      return {
        valid: false,
        error: 'Default export must be a function',
      };
    }

    // Could also check function arity (expects 1 parameter)
    if (module.default.length !== 1) {
      return {
        valid: false,
        error: 'onGenerate function must accept exactly 1 parameter (context)',
      };
    }

    return { valid: true };
  } catch (error) {
    return {
      valid: false,
      error: `Failed to load onGenerate hook: ${error.message}`,
    };
  }
}
```

## Type Generation from Manifest

Generate TypeScript types for better DX:

```typescript
// Auto-generated from manifest.yml
export interface DnsExternalConfig {
  vps_ip: string;
  hostname?: string;
  primary_domain?: string;
  vps_hostname?: string;
  home_networks?: string;
  // ... other variables
}

export interface DnsExternalDerivedVariables {
  primary_domain?: string;
  vps_hostname?: string;
  home_networks?: string;
  // Only variables with derive_from or from hooks
}

// Plugin hook can use generated types
export default function onGenerate(
  context: DerivationContext<DnsExternalConfig>
): DnsExternalDerivedVariables {
  // TypeScript knows all available variables!
  const hostname = context.selfConfig.hostname;
  // ...
}
```

## Testing

```typescript
describe('TypeScript Derivation Hooks', () => {
  test('executes plugin hook and merges results', async () => {
    const pluginPath = '/path/to/test-plugin';
    const context: ResolutionContext = {
      pluginId: 'test-plugin',
      selfConfig: { hostname: 'test' },
      systemConfig: { primary_domain: 'example.com' },
      capabilities: {},
      manifest: testManifest,
    };

    await applyDerivationHook('test-plugin', pluginPath, context);

    expect(context.selfConfig.derived_value).toBe('computed-from-hook');
  });

  test('respects user config precedence', async () => {
    const context: ResolutionContext = {
      pluginId: 'test-plugin',
      selfConfig: { user_provided: 'keep-this' },
      systemConfig: {},
      capabilities: {},
      manifest: testManifest,
    };

    // Hook tries to set user_provided
    await applyDerivationHook('test-plugin', pluginPath, context);

    // User value should NOT be overwritten
    expect(context.selfConfig.user_provided).toBe('keep-this');
  });

  test('enforces timeout', async () => {
    // Mock hook that takes too long
    await expect(
      applyDerivationHook('slow-plugin', slowPluginPath, context)
    ).rejects.toThrow('Derivation timeout');
  });
});
```

## Migration from Declarative to TypeScript

If a plugin starts with declarative templates but needs more complex logic:

1. Add `hooks/onGenerate.ts` with derivation function
2. Remove `derive_from` from manifest for variables handled by hook
3. Hook runs AFTER declarative derivations (can reference declarative results)

## Debugging Support

Add CLI command to show derivation process:

```bash
conductor plugin config show-derivation dns-external

# Output:
Variable Derivation for dns-external:
  ✓ hostname: "dns-ext" (well-known capability)
  ✓ primary_domain: "example.com" (declarative: $system:primary_domain)
  ✓ vps_hostname: "dns-ext.example.com" (declarative: {hostname}.{primary_domain})
  ✓ home_networks: "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24" (TypeScript hook)
  ⚠ some_variable: (not derived, using default)
```

## When to Implement

Implement TypeScript hooks when:
1. Multiple plugins need complex derivation logic
2. Declarative templates prove insufficient
3. Clear use cases emerge that justify the complexity

**Current status**: Not needed for Phase 0. Declarative templates sufficient for dns-external.
