/**
 * Structured errors capabilities throw when they detect a gap in another
 * module's configuration. The framework catches these and either runs the
 * cross-module config interview (interactive) or prints a CLI recipe
 * (non-interactive). See `apps/celilo/designs/CROSS_MODULE_CONFIG_INTERVIEW.md`.
 */

export interface MissingProviderInputErrorOptions {
  /** Module ID of the provider that needs new config (e.g. "namecheap"). */
  providerModuleId: string;
  /** Symbolic id of the `ensures` block on the provider (e.g. "managed_domain"). */
  ensureId: string;
  /** Concrete value the consumer needs ensured (e.g. "celilo.computer"). */
  value: string;
  /** Optional human-readable context — what the capability call was trying to do. */
  humanContext?: string;
}

/**
 * Thrown by capability implementations when a request needs a value that
 * the provider module hasn't yet been configured to handle. The framework
 * catches this in the hook executor and resolves it via interview — the
 * capability code stays dumb about which provider module is in play.
 *
 * Note: extends Error so existing prose-based error handling still surfaces
 * something readable if the framework hasn't been updated yet.
 */
export class MissingProviderInputError extends Error {
  readonly providerModuleId: string;
  readonly ensureId: string;
  readonly value: string;
  readonly humanContext?: string;

  constructor(options: MissingProviderInputErrorOptions) {
    const ctx = options.humanContext ? ` (${options.humanContext})` : '';
    super(
      `Provider module "${options.providerModuleId}" is missing input ` +
        `"${options.ensureId}" for value "${options.value}"${ctx}.`,
    );
    this.name = 'MissingProviderInputError';
    this.providerModuleId = options.providerModuleId;
    this.ensureId = options.ensureId;
    this.value = options.value;
    this.humanContext = options.humanContext;
  }
}

/**
 * Type guard usable across package boundaries — `instanceof` can fail
 * when error class identity differs between bundled and runtime copies of
 * @celilo/capabilities. The framework uses this to recognise the error
 * regardless of which copy threw it.
 */
export function isMissingProviderInputError(value: unknown): value is MissingProviderInputError {
  if (value instanceof MissingProviderInputError) return true;
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  return (
    e.name === 'MissingProviderInputError' &&
    typeof e.providerModuleId === 'string' &&
    typeof e.ensureId === 'string' &&
    typeof e.value === 'string'
  );
}
