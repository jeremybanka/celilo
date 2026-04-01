import type { ModuleManifest, VariableDeclare } from '../manifest/schema';
import type { ResolutionContext } from './types';

/**
 * Get nested property from object using dot notation
 *
 * Policy function - pure navigation
 *
 * @param obj - Object to navigate
 * @param path - Dot-separated path (e.g., "server.ip.primary")
 * @returns Value at path or undefined if not found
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
 * Resolve declarative variable derivation from manifest
 *
 * Policy function - pure template substitution
 *
 * Supports the following template patterns:
 * - $system:key - System config value (e.g., $system:primary_domain)
 * - {variable} - Module's own variable (e.g., {hostname})
 * - $capability:name.path - Capability data (e.g., $capability:dns_registrar.primary_domain)
 *
 * @param variable - Variable declaration with derive_from field
 * @param context - Resolution context (selfConfig, systemConfig, etc.)
 * @returns Derived value or undefined if dependencies missing
 * @throws Error if required dependencies are missing
 */
export function resolveDeclarativeDerivation(
  variable: VariableDeclare,
  context: ResolutionContext,
): string | undefined {
  if (!variable.derive_from) {
    return undefined;
  }

  const template = variable.derive_from;

  // $machine: derivations are handled by the config interview, not template resolution
  if (template.startsWith('$machine:')) {
    return undefined;
  }

  let result = template;

  // Replace $system:key patterns
  result = result.replace(/\$system:([a-zA-Z0-9_.]+)/g, (_match, key) => {
    const value = context.systemConfig[key];
    if (value === undefined) {
      throw new Error(`Missing system config: ${key} (required by variable '${variable.name}')`);
    }
    return value;
  });

  // Replace {variable_name} patterns
  result = result.replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, varName) => {
    const value = context.selfConfig[varName];
    if (value === undefined) {
      throw new Error(`Missing variable: ${varName} (required by variable '${variable.name}')`);
    }
    return value;
  });

  // Replace $capability:name.path patterns
  result = result.replace(
    /\$capability:([a-zA-Z0-9_]+)\.([a-zA-Z0-9_.]+)/g,
    (_match, capName, path) => {
      const capData = context.capabilities[capName];
      if (!capData) {
        throw new Error(`Missing capability: ${capName} (required by variable '${variable.name}')`);
      }

      const value = getNestedProperty(capData, path);
      if (value === undefined) {
        throw new Error(
          `Missing capability field: ${capName}.${path} (required by variable '${variable.name}')`,
        );
      }
      return String(value);
    },
  );

  return result;
}

/**
 * Apply all declarative derivations from manifest
 *
 * Planning function - processes variable declarations in order
 *
 * Rules:
 * 1. User-provided values always take precedence (not overwritten)
 * 2. Variables are resolved in declaration order
 * 3. Only works for type: string variables
 * 4. If derivation fails for optional variable, silently skip
 * 5. If derivation fails for required variable, throw error
 *
 * @param manifest - Module manifest with variable declarations
 * @param context - Resolution context (will be mutated with derived values)
 */
export function applyDeclarativeDerivations(
  manifest: ModuleManifest,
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
        `Declarative derivation only supports string types (variable: ${variable.name}, type: ${variable.type})`,
      );
    }

    try {
      const derived = resolveDeclarativeDerivation(variable, context);
      if (derived !== undefined) {
        context.selfConfig[variable.name] = derived;
      }
    } catch (error) {
      // If derivation fails due to missing dependencies, handle based on required flag
      if (variable.required) {
        // Required variable - propagate error
        throw error;
      }
      // Optional variable - silently skip (will use default or remain unset)
    }
  }
}
