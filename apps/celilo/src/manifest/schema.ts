import { z } from 'zod';
import { SUPPORTED_CONTRACT_VERSIONS } from './contracts';

/**
 * Variable declaration sources
 */
export const VariableSourceSchema = z.enum([
  'user',
  'capability',
  'system',
  'terraform',
  'infrastructure',
]);

/**
 * Variable types
 */
export const VariableTypeSchema = z.enum([
  'string',
  'integer',
  'number',
  'boolean',
  'array',
  'object',
]);

/**
 * Variable declaration in manifest
 * Declares variables that this module needs
 */
export const VariableDeclareSchema = z.object({
  name: z.string().min(1),
  type: VariableTypeSchema,
  required: z.boolean(),
  description: z.string().optional(),
  source: VariableSourceSchema,
  default: z.unknown().optional(),
  // Declarative derivation
  // Template string for auto-deriving variable value
  // Supports: $system:key, {variable}, $capability:name.path
  derive_from: z.string().optional(),
  // Validation constraints (optional)
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  pattern: z.string().optional(),
  // Multi-select options for the CLI interview
  options: z
    .array(
      z.object({
        value: z.string(),
        label: z.string(),
        hint: z.string().optional(),
      }),
    )
    .optional(),
  // Follow-up prompt for each selected option (conditional interview)
  per_selection: z
    .object({
      /** Config key pattern. {value} is replaced with each selected value. */
      key_pattern: z.string(),
      /** Prompt message pattern. {value}, {label}, {hint} are replaced. */
      prompt: z.string(),
      /** Variable type for the follow-up (default: string) */
      type: z.string().optional(),
      /** Derivation source for follow-up values (e.g., "$machine:zone_ip") */
      derive_from: z.string().optional(),
    })
    .optional(),
});

/**
 * Variable import in manifest
 * References variables from other modules' capabilities, making them
 * available in this module's templates. Was called `variables.uses` in v1.
 */
export const VariableImportSchema = z.object({
  name: z.string().min(1),
  source: VariableSourceSchema,
  from: z.string().min(1),
});

/**
 * Secret declaration in manifest
 * Declares secrets that this module needs
 */
/**
 * Secret auto-generation configuration
 * When present, the secret is auto-generated during deployment instead of prompting the user
 */
export const SecretGenerateSchema = z.object({
  method: z.enum(['random']).default('random'),
  length: z.number().int().positive().default(32),
  encoding: z.enum(['base64', 'hex']).default('base64'),
});

export const SecretDeclareSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['string', 'integer', 'number']).default('string'),
  required: z.boolean().default(false),
  description: z.string().optional(),
  sensitive: z.boolean().default(true), // Don't log in CLI output
  generate: SecretGenerateSchema.optional(), // Auto-generate instead of prompting
  // Validation constraints (optional)
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  pattern: z.string().optional(),
});

/**
 * Capability requirement
 * Module requires this capability from another module
 */
export const CapabilityRequirementSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
});

/**
 * Capability secret definition
 * Defines a secret owned by a capability
 */
export const CapabilitySecretSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['string', 'number', 'boolean']).default('string'),
  description: z.string().optional(),
  readable_by: z.array(z.string()).optional(), // Array of capability names that can access this secret
  secret_ref: z.string().optional(), // Reference to provider module's own secret (e.g., $secret:tsig_key)
});

/**
 * Capability provider
 * Module provides this capability to other modules
 */
export const CapabilityProviderSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  data: z.record(z.unknown()),
  secrets: z.array(CapabilitySecretSchema).optional(),
  functions: z.array(z.string()).optional(),
  /** Zones this capability applies to. Null/undefined = zone-agnostic. */
  zones: z.array(z.string()).optional(),
});

/**
 * Lifecycle hook definition.
 *
 * The expected `inputs` and `outputs` for a hook are defined by the contract
 * version the manifest declares (see `./contracts/v1.ts`), not by the
 * manifest itself. The hook block here only carries the script and timeout.
 */
export const LifecycleHookSchema = z.object({
  script: z.string().min(1),
  timeout: z.number().positive().optional(),
});

/**
 * Machine resource recommendations
 * Module declares recommended machine resources (CPU, memory, disk, storage)
 */
export const MachineResourceSchema = z.object({
  cpu: z.number().int().positive().optional().describe('Recommended CPU cores'),
  memory: z.number().int().positive().optional().describe('Recommended memory in MB'),
  disk: z.number().int().positive().optional().describe('Recommended disk size in GB'),
  storage: z.string().optional().describe('Proxmox storage backend (defaults to system config)'),
  zone: z
    .enum(['internal', 'dmz', 'app', 'secure', 'external'])
    .describe('Required security zone for this module'),
});

/**
 * Ansible collection requirement
 * Declares Ansible collections this module needs
 */
export const AnsibleCollectionSchema = z.object({
  name: z
    .string()
    .min(1)
    .regex(
      /^[a-z0-9_]+\.[a-z0-9_]+$/,
      'Collection name must be in format namespace.name (e.g., community.general)',
    ),
  version: z
    .string()
    .min(1)
    .regex(
      /^(>=|==|<=|>|<)\d+\.\d+\.\d+(,(<|>|<=|>=|==)\d+\.\d+\.\d+)?$/,
      'Version must be semver constraint (e.g., >=8.0.0 or >=8.0.0,<10.0.0)',
    ),
  modules_used: z.array(z.string()).optional(),
  reason: z.string().optional(),
});

/**
 * Module manifest schema (v2 shape).
 *
 * Every module must declare which Celilo contract version it complies
 * with via `celilo_contract`. The contract version determines the
 * canonical inputs/outputs of every lifecycle hook (see `./contracts/v1.ts`).
 */
export const ModuleManifestSchema = z
  .object({
    /**
     * Celilo contract version this manifest targets. Determines hook
     * signatures, validation rules, and the overall manifest shape. Pinned
     * here so a future v2 contract can change requirements without breaking
     * v1 modules.
     */
    celilo_contract: z.enum(SUPPORTED_CONTRACT_VERSIONS),

    id: z
      .string()
      .min(1)
      .regex(
        /^[a-z0-9]+(-[a-z0-9]+)*$/,
        'Module ID must use kebab-case (lowercase letters, numbers, hyphens between segments)',
      ),
    name: z.string().min(1),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, 'Version must be semantic version (e.g., 1.0.0)'),
    description: z.string().optional(),

    requires: z
      .object({
        capabilities: z.array(CapabilityRequirementSchema).default([]),
        /**
         * Infrastructure this module needs. Was `resources.machine` in v1.
         * Optional because some modules (e.g. config-only providers like
         * namecheap) don't deploy infrastructure.
         */
        machine: MachineResourceSchema.optional(),
      })
      .default({ capabilities: [] }),

    /**
     * Optional capabilities the module *can* use if a provider is installed.
     * Parallel to `requires.capabilities`. Distinguishes "this hook will not
     * run without idp" from "this hook will use monitoring if it's there".
     *
     * Hook scripts using `defineHook({ optional: ['monitoring'] })` get
     * `capabilities.monitoring?: MonitoringCapability` typed as possibly
     * undefined; required capabilities are typed as guaranteed non-null.
     *
     * Added in HOOK_API_V2 Phase 3 (D3). v1.0 contract field — additive,
     * no contract version bump needed. Truly optional at the schema level
     * so existing manifests and test fixtures need no churn; readers should
     * use `manifest.optional?.capabilities ?? []`.
     */
    optional: z
      .object({
        capabilities: z.array(CapabilityRequirementSchema).default([]),
      })
      .optional(),

    provides: z
      .object({
        capabilities: z.array(CapabilityProviderSchema).default([]),
      })
      .default({ capabilities: [] }),

    variables: z
      .object({
        /** Variables this module owns. Was `variables.declares` in v1. */
        owns: z.array(VariableDeclareSchema).default([]),
        /**
         * Variables imported from other modules' capabilities, made
         * available in this module's templates. Was `variables.uses` in v1.
         */
        imports: z.array(VariableImportSchema).default([]),
      })
      .default({ owns: [], imports: [] }),

    secrets: z
      .object({
        declares: z.array(SecretDeclareSchema).default([]),
      })
      .optional(),

    hooks: z
      .object({
        container_created: LifecycleHookSchema.optional(),
        on_install: LifecycleHookSchema.optional(),
        on_uninstall: LifecycleHookSchema.optional(),
        health_check: LifecycleHookSchema.optional(),
        validate_config: LifecycleHookSchema.optional(),
        on_backup: LifecycleHookSchema.optional(),
        on_backup_analyze: LifecycleHookSchema.optional(),
        on_restore: LifecycleHookSchema.optional(),
      })
      .strict()
      .optional(),

    build: z
      .object({
        /** Inline shell command to build the module (run via bash -c). Mutually exclusive with script. */
        command: z.string().min(1).optional(),
        /** Path to a build script (relative to module directory). Mutually exclusive with command. */
        script: z.string().min(1).optional(),
        artifacts: z
          .array(
            z
              .string()
              .min(1)
              .refine(
                (path) => {
                  // Reject absolute paths
                  if (path.startsWith('/')) return false;
                  // Reject tilde expansion
                  if (path.startsWith('~')) return false;
                  // Reject path traversal attempts
                  if (path.includes('..')) return false;
                  // Reject leading ./
                  if (path.startsWith('./')) return false;
                  // Reject backslashes (Windows-style paths)
                  if (path.includes('\\')) return false;
                  // Reject null bytes
                  if (path.includes('\0')) return false;
                  return true;
                },
                {
                  message:
                    'Build artifact paths must be relative to module directory. No absolute paths, tilde expansion, path traversal (..), backslashes, or null bytes allowed.',
                },
              ),
          )
          .default([]),
      })
      .refine((build) => build.command || build.script, {
        message: 'Build section must specify either "command" or "script"',
      })
      .refine((build) => !(build.command && build.script), {
        message: 'Build section must specify either "command" or "script", not both',
      })
      .optional(),

    backup: z
      .object({
        schedule: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'manual']).default('manual'),
        retention: z
          .object({
            count: z.number().int().positive().default(7),
            max_age_days: z.number().int().positive().default(30),
          })
          .optional(),
      })
      .optional(),

    ansible: z
      .object({
        collections: z.array(AnsibleCollectionSchema).default([]),
      })
      .optional(),

    e2e: z
      .object({
        tests: z
          .array(
            z.object({
              file: z.string().min(1),
              estimated_seconds: z.number().positive().optional(),
            }),
          )
          .default([]),
      })
      .optional(),
  })
  .strict();

/**
 * Type exports
 */
export type ModuleManifest = z.infer<typeof ModuleManifestSchema>;
export type VariableDeclare = z.infer<typeof VariableDeclareSchema>;
export type VariableImport = z.infer<typeof VariableImportSchema>;
export type SecretDeclare = z.infer<typeof SecretDeclareSchema>;
export type CapabilityRequirement = z.infer<typeof CapabilityRequirementSchema>;
export type CapabilityProvider = z.infer<typeof CapabilityProviderSchema>;
export type LifecycleHook = z.infer<typeof LifecycleHookSchema>;
export type VariableSource = z.infer<typeof VariableSourceSchema>;
export type VariableType = z.infer<typeof VariableTypeSchema>;
export type AnsibleCollection = z.infer<typeof AnsibleCollectionSchema>;
export type MachineResource = z.infer<typeof MachineResourceSchema>;
