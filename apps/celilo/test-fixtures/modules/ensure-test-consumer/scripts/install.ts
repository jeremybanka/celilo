/**
 * on_install hook for the `ensure-test-consumer` fixture.
 *
 * On the first invocation it throws `MissingProviderInputError` targeting
 * the `ensure-test-provider`'s `managed_domain` ensure for a hard-coded
 * value. The framework's `invokeHookWithEnsureRetry` catches that, runs
 * the cross-module interview, redeploys the provider, then retries this
 * hook. On the retry the marker file exists, so the hook short-circuits
 * to success — proving the retry actually happened end-to-end.
 *
 * The "value" the consumer asks the provider to ensure is read from
 * `ENSURE_TEST_VALUE` (default: `example.net`); the marker file path
 * is read from `ENSURE_TEST_MARKER`. Both are set by the integration
 * test before launching the CLI process.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { defineHook } from '@celilo/capabilities';

/**
 * Duck-typed `MissingProviderInputError`. The framework uses
 * `isMissingProviderInputError` (a property-shape check) rather than
 * `instanceof`, so we don't need to import the class — only match its
 * shape. Avoids the test fixture's bundled `@celilo/capabilities`
 * being a different revision from the workspace one.
 */
class MissingProviderInputError extends Error {
  readonly providerModuleId: string;
  readonly ensureId: string;
  readonly value: string;
  readonly humanContext?: string;

  constructor(opts: {
    providerModuleId: string;
    ensureId: string;
    value: string;
    humanContext?: string;
  }) {
    super(
      `Provider module "${opts.providerModuleId}" is missing input "${opts.ensureId}" for "${opts.value}".`,
    );
    this.name = 'MissingProviderInputError';
    this.providerModuleId = opts.providerModuleId;
    this.ensureId = opts.ensureId;
    this.value = opts.value;
    this.humanContext = opts.humanContext;
  }
}

export default defineHook({
  hook: 'on_install',
  requires: [],
  optional: [],
  handler: async ({ logger }) => {
    const markerPath = process.env.ENSURE_TEST_MARKER;
    const value = process.env.ENSURE_TEST_VALUE ?? 'example.net';

    if (markerPath && existsSync(markerPath)) {
      logger.info(`marker present at ${markerPath} — retry call, succeeding`);
      return;
    }

    if (markerPath) {
      writeFileSync(markerPath, `first call at ${new Date().toISOString()}\n`);
      logger.info(`wrote marker at ${markerPath}; throwing MissingProviderInputError`);
    }

    throw new MissingProviderInputError({
      providerModuleId: 'ensure-test-provider',
      ensureId: 'managed_domain',
      value,
      humanContext: 'ensure-test-consumer on_install needs the domain managed',
    });
  },
});
