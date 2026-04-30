/**
 * Auto-logging wrapper for capability methods (HOOK_API_V2 Phase 6 / D6).
 *
 * Modules previously had to wrap every capability call with
 * `logger.info('Calling X...')` boilerplate. The framework now does this
 * for them: each method on a capability object gets wrapped with a thin
 * decorator that logs `→ <cap>.<method>` before, `✓ <cap>.<method>` after,
 * and `✗ <cap>.<method>: <error>` on failure (then re-throws).
 *
 * **Method names only.** No request parameters, no result summaries. Capability
 * payloads can contain secrets (`create_user({ password })`,
 * `create_oidc_client({ client_secret })`), and maintaining a per-method
 * allow-list of "safe to log" fields is fragile. Authors who want to debug
 * specific payloads can still log them explicitly at debug level. The
 * symmetry — never log payload, never log result — is the entire safety
 * argument.
 *
 * **Error messages are propagated.** If a capability function throws an error
 * containing a secret, that's a bug to fix at the source, not in the logger.
 */

import type { HookLogger } from './types';

/**
 * Wrap every function-valued property of `methods` with a logging
 * decorator. Non-function properties pass through unchanged. The
 * returned object is the same shape as the input — no methods are
 * added or removed, just wrapped.
 *
 * @param methods - Capability method table (typically the object the
 *   factory returns)
 * @param logger - HookLogger to write log lines to. Captured by every
 *   wrapped method, used for the lifetime of the capability instance.
 * @param capabilityName - Used in log lines as the prefix
 *   (`<cap>.<method>`)
 *
 * @example
 * ```typescript
 * const logged = wrapWithLogging(
 *   { register_route: async (req) => {...} },
 *   logger,
 *   'public_web',
 * );
 * await logged.register_route({ path: '/x', type: 'static' });
 * // logger.info('→ public_web.register_route')
 * // ... method runs ...
 * // logger.info('✓ public_web.register_route')
 * ```
 */
export function wrapWithLogging<T extends object>(
  methods: T,
  logger: HookLogger,
  capabilityName: string,
): T {
  // Build a new object preserving the prototype chain. We don't want
  // to mutate the input — that would be surprising for callers and
  // could double-wrap if the same object flows through twice.
  const wrapped = Object.create(Object.getPrototypeOf(methods));

  for (const key of Reflect.ownKeys(methods)) {
    const value = (methods as Record<string | symbol, unknown>)[key];

    if (typeof value !== 'function') {
      // Non-function: pass through. Includes branding symbols, version
      // strings, and any data the capability exposes.
      wrapped[key] = value;
      continue;
    }

    const methodName = String(key);
    const original = value as (...args: unknown[]) => unknown;

    wrapped[key] = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
      const stepName = `${capabilityName}.${methodName}`;
      // Prefer the step-aware logger methods when available — they map
      // to display.pushStep/doneStep so inner log lines (anything the
      // wrapped method emits via `logger.info` etc.) nest visually
      // under this call. Fall back to flat info-style markers when the
      // logger doesn't implement steps (e.g. the capturing logger used
      // by audit code paths).
      if (logger.beginStep) {
        logger.beginStep(stepName);
      } else {
        logger.info(`→ ${stepName}`);
      }
      try {
        const result = await original.apply(this, args);
        if (logger.endStep) {
          logger.endStep(stepName);
        } else {
          logger.info(`✓ ${stepName}`);
        }
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (logger.failStep) {
          logger.failStep(stepName, message);
        } else {
          logger.error(`✗ ${stepName}: ${message}`);
        }
        throw error;
      }
    };
  }

  return wrapped as T;
}
