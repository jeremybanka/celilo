/**
 * Minimal `dns_registrar` capability for the cross-module ensure
 * interview integration test. Exists only so the framework's
 * capability-loader can resolve `dns_registrar` to *some* loaded
 * provider — the consumer fixture doesn't actually call any of these
 * methods, it just throws `MissingProviderInputError` directly from
 * its on_install hook.
 */
import {
  type DnsRegistrarCapability,
  type HookResult,
  defineCapabilityFunction,
} from '@celilo/capabilities';

export default defineCapabilityFunction<
  'dns_registrar',
  Record<string, unknown>,
  Record<string, string>
>({
  capability: 'dns_registrar',
  handler: (): DnsRegistrarCapability => ({
    register_host: async (): Promise<HookResult> => ({
      success: true,
      outputs: { stub: true },
      duration: 0,
    }),
  }),
});
