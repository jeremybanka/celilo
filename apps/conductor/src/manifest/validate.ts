import { parse as parseYaml } from 'yaml';
import type { ZodError } from 'zod';
import { validateModuleZoneRequirements } from '../services/zone-policy';
import { ModuleManifestSchema } from './schema';
import type { ModuleManifest } from './schema';

/**
 * Validation result types
 */
export interface ValidationSuccess {
  success: true;
  data: ModuleManifest;
}

export interface ValidationError {
  success: false;
  errors: Array<{
    path: string;
    message: string;
  }>;
}

export type ValidationResult = ValidationSuccess | ValidationError;

/**
 * Parse YAML string into unknown object
 * This is the first stage - just parse the YAML
 */
function parseManifestYaml(yamlContent: string): unknown {
  try {
    return parseYaml(yamlContent);
  } catch (error) {
    throw new Error(
      `Failed to parse YAML: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
  }
}

/**
 * Format Zod errors into readable validation errors
 */
function formatZodErrors(error: ZodError): ValidationError {
  return {
    success: false,
    errors: error.errors.map((err) => ({
      path: err.path.join('.'),
      message: err.message,
    })),
  };
}

/**
 * Validate module manifest
 *
 * Policy function (Rule 10.1) - validates input only
 * Does NOT perform any side effects or business logic
 *
 * @param yamlContent - Raw YAML string from manifest.yml
 * @returns Validation result with parsed manifest or errors
 */
export function validateManifest(yamlContent: string): ValidationResult {
  if (!yamlContent || yamlContent.trim().length === 0) {
    return {
      success: false,
      errors: [{ path: '', message: 'Manifest content cannot be empty' }],
    };
  }

  let parsed: unknown;
  try {
    parsed = parseManifestYaml(yamlContent);
  } catch (error) {
    return {
      success: false,
      errors: [
        {
          path: '',
          message: error instanceof Error ? error.message : 'Failed to parse YAML',
        },
      ],
    };
  }

  const result = ModuleManifestSchema.safeParse(parsed);

  if (!result.success) {
    return formatZodErrors(result.error);
  }

  return {
    success: true,
    data: result.data,
  };
}

/**
 * Validate that required capabilities exist
 *
 * Policy function - checks capability requirements against available capabilities
 * Does NOT perform database queries - caller provides capability list
 *
 * @param manifest - Validated manifest
 * @param availableCapabilities - List of capability names available in the system
 * @returns Validation errors if any required capabilities are missing
 */
export function validateCapabilityRequirements(
  manifest: ModuleManifest,
  availableCapabilities: string[],
): ValidationError | null {
  const errors: Array<{ path: string; message: string }> = [];

  for (const required of manifest.requires.capabilities) {
    if (!availableCapabilities.includes(required.name)) {
      errors.push({
        path: `requires.capabilities.${required.name}`,
        message: `Required capability '${required.name}' is not provided by any installed module`,
      });
    }
  }

  if (errors.length > 0) {
    return { success: false, errors };
  }

  return null;
}

/**
 * Validate that variable sources are valid
 *
 * Policy function - checks that capability references in variables exist
 *
 * @param manifest - Validated manifest
 * @returns Validation errors if any variable sources are invalid
 */
export function validateVariableSources(manifest: ModuleManifest): ValidationError | null {
  const errors: Array<{ path: string; message: string }> = [];

  // Check that variables using capabilities reference required capabilities
  for (const varUse of manifest.variables.uses) {
    if (varUse.source === 'capability') {
      const capabilityName = varUse.from.split('.')[0];

      if (!capabilityName) {
        errors.push({
          path: `variables.uses.${varUse.name}`,
          message: `Variable '${varUse.name}' has invalid capability reference: '${varUse.from}'`,
        });
        continue;
      }

      const hasRequirement = manifest.requires.capabilities.some(
        (req) => req.name === capabilityName,
      );

      if (!hasRequirement) {
        errors.push({
          path: `variables.uses.${varUse.name}`,
          message: `Variable '${varUse.name}' references capability '${capabilityName}' but module does not require it`,
        });
      }
    }
  }

  if (errors.length > 0) {
    return { success: false, errors };
  }

  return null;
}

/**
 * Validate zone requirements for module capabilities
 *
 * Policy function - checks that module provides capabilities in correct zones
 *
 * Zone-based policy enforcement
 * - Modules providing well-known capabilities must be deployed to specific zones
 * - Example: public_web must be in 'dmz' zone (defense perimeter, internet-facing)
 * - Example: public_web must be in 'dmz' zone (defense perimeter)
 *
 * @param manifest - Validated manifest
 * @returns Validation errors if zone requirements are violated
 */
export function validateZoneRequirements(manifest: ModuleManifest): ValidationError | null {
  const errors: Array<{ path: string; message: string }> = [];

  // Check if module has infrastructure spec (resources.machine)
  const hasInfrastructureSpec = manifest.resources?.machine;

  // If module requires infrastructure, zone field is mandatory
  if (hasInfrastructureSpec) {
    const zone = manifest.resources?.machine?.zone;

    if (!zone) {
      errors.push({
        path: 'resources.machine.zone',
        message: 'Zone field is required for modules with infrastructure requirements',
      });
      // Can't validate zone requirements without a zone
      return { success: false, errors };
    }

    // Validate zone requirements for provided capabilities
    if (manifest.provides.capabilities.length > 0) {
      const capabilityNames = manifest.provides.capabilities.map((cap) => cap.name);
      const zoneValidation = validateModuleZoneRequirements(capabilityNames, zone);

      if (!zoneValidation.valid && zoneValidation.error) {
        errors.push({
          path: 'resources.machine.zone',
          message: zoneValidation.error,
        });
      }
    }
  }

  if (errors.length > 0) {
    return { success: false, errors };
  }

  return null;
}
