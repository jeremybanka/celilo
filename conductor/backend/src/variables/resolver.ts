import { parseVariables } from './parser';
import type {
  ResolutionContext,
  ResolveResult,
  TemplateResolveResult,
  VariableReference,
} from './types';

/**
 * Get nested value from object using dot notation
 *
 * @param obj - Object to search
 * @param path - Dot-separated path (e.g., 'dns_external.nameserver')
 * @returns Value if found, undefined otherwise
 */
function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;

  for (const part of parts) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

/**
 * Resolve a single variable reference
 *
 * Policy function (Rule 10.1) - resolves from provided context, no database access
 *
 * @param variable - Variable reference to resolve
 * @param context - Resolution context with all data sources
 * @returns Resolved value or error
 */
export function resolveVariable(
  variable: VariableReference,
  context: ResolutionContext,
): ResolveResult {
  switch (variable.type) {
    case 'self': {
      const value = context.selfConfig[variable.path];
      if (value === undefined) {
        return {
          success: false,
          variable: variable.raw,
          error: `Self variable '${variable.path}' not found in plugin configuration`,
        };
      }
      return { success: true, value };
    }

    case 'system': {
      const value = context.systemConfig[variable.path];
      if (value === undefined) {
        return {
          success: false,
          variable: variable.raw,
          error: `System variable '${variable.path}' not found`,
        };
      }
      return { success: true, value };
    }

    case 'system_secret': {
      const value = context.systemSecrets[variable.path];
      if (value === undefined) {
        return {
          success: false,
          variable: variable.raw,
          error: `System secret '${variable.path}' not found`,
        };
      }
      return { success: true, value };
    }

    case 'secret': {
      const value = context.secrets[variable.path];
      if (value === undefined) {
        return {
          success: false,
          variable: variable.raw,
          error: `Secret '${variable.path}' not found for plugin ${context.pluginId}`,
        };
      }
      return { success: true, value };
    }

    case 'capability': {
      // Format: capability_name.path.to.value
      const [capabilityName, ...pathParts] = variable.path.split('.');

      if (!capabilityName) {
        return {
          success: false,
          variable: variable.raw,
          error: 'Capability variable must specify capability name (e.g., dns_external.nameserver)',
        };
      }

      const capabilityData = context.capabilities[capabilityName];
      if (!capabilityData) {
        return {
          success: false,
          variable: variable.raw,
          error: `Capability '${capabilityName}' not found or not registered`,
        };
      }

      if (pathParts.length === 0) {
        return {
          success: false,
          variable: variable.raw,
          error: `Capability variable must specify data path (e.g., ${capabilityName}.nameserver)`,
        };
      }

      const value = getNestedValue(capabilityData, pathParts.join('.'));
      if (value === undefined) {
        return {
          success: false,
          variable: variable.raw,
          error: `Capability data '${pathParts.join('.')}' not found in '${capabilityName}'`,
        };
      }

      // Convert value to string
      if (typeof value === 'string') {
        return { success: true, value };
      }
      if (typeof value === 'number' || typeof value === 'boolean') {
        return { success: true, value: String(value) };
      }

      return {
        success: false,
        variable: variable.raw,
        error: `Capability data '${pathParts.join('.')}' is not a primitive value (got ${typeof value})`,
      };
    }

    default: {
      return {
        success: false,
        variable: variable.raw,
        error: `Unknown variable type: ${(variable as VariableReference).type}`,
      };
    }
  }
}

/**
 * Resolve all variables in a template
 *
 * Orchestration function (Rule 10.1) - coordinates parsing and resolution
 *
 * @param content - Template content with variables
 * @param context - Resolution context
 * @returns Resolved template or errors
 */
export function resolveTemplate(
  content: string,
  context: ResolutionContext,
): TemplateResolveResult {
  // Parse all variables
  const variables = parseVariables(content);

  if (variables.length === 0) {
    return { success: true, content };
  }

  const errors: Array<{ variable: string; error: string }> = [];
  let resolvedContent = content;

  // Resolve each variable
  for (const variable of variables) {
    const result = resolveVariable(variable, context);

    if (!result.success) {
      errors.push({ variable: result.variable, error: result.error });
    } else {
      // Replace all occurrences of this variable
      resolvedContent = resolvedContent.replaceAll(variable.raw, result.value);
    }
  }

  if (errors.length > 0) {
    return { success: false, errors };
  }

  return { success: true, content: resolvedContent };
}
