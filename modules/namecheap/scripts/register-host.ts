/**
 * Namecheap Dynamic DNS Register Host
 *
 * Implements the dns_registrar capability via Namecheap's Dynamic DNS API.
 * The DDNS mechanics live in ddns-core.ts (shared with the periodic
 * refresh_registrations hook); the HTTP seam is injectable so unit tests
 * can verify URL shape and error-handling without hitting Namecheap.
 */

import { MissingProviderInputError, defineCapabilityFunction } from '@celilo/capabilities';
import type {
  DnsRegistrarCapability,
  Fetcher,
  HookLogger,
  HookResult,
} from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';
import { DDNS_ENDPOINT, parseDdnsPasswords, sendDdnsUpdate, splitFqdn } from './ddns-core';

interface NamecheapSecrets {
  ddns_passwords: string;
  [key: string]: string;
}

export interface CreateNamecheapDeps {
  fetchImpl: Fetcher;
  endpoint: string;
  domains: string[];
  passwords: Record<string, string>;
  logger: HookLogger;
}

export function createNamecheapRegistrar(
  deps: CreateNamecheapDeps,
): DnsRegistrarCapability {
  const { fetchImpl, endpoint, domains, passwords, logger } = deps;

  return {
    async registerHost(request): Promise<HookResult> {
      const startTime = Date.now();
      const { fqdn, ip } = request;

      if (!fqdn) {
        return {
          success: false,
          outputs: {},
          error: 'Missing required input: fqdn',
          duration: Date.now() - startTime,
        };
      }

      const split = splitFqdn(fqdn, domains);
      if (!split) {
        // FQDN doesn't match any domain we manage. Surface as a
        // structured error so the framework can run the
        // `managed_domain` ensure interview to add the missing domain.
        throw new MissingProviderInputError({
          providerModuleId: 'namecheap',
          ensureId: 'managed_domain',
          value: fqdn,
          humanContext: `registerHost(${fqdn})`,
        });
      }

      const { host, domain } = split;
      const password = passwords[domain];
      if (!password) {
        // Domain is in the list but its password hasn't been set —
        // run the same ensure block, keyed on the domain.
        throw new MissingProviderInputError({
          providerModuleId: 'namecheap',
          ensureId: 'managed_domain',
          value: domain,
          humanContext: `registerHost(${fqdn})`,
        });
      }

      const target = ip ? ip : 'auto-detected';
      logger.info(`Registering ${fqdn} -> ${target}`);

      const result = await sendDdnsUpdate({ fetchImpl, endpoint, host, domain, password, ip });

      if (!result.ok) {
        let errorMsg = `Dynamic DNS update failed: ${result.error}`;
        if (result.isRecordNotFound) {
          errorMsg +=
            `\n\n` +
            `The A record for "${fqdn}" does not exist in Namecheap's Dynamic DNS.\n` +
            `To fix this:\n` +
            `  1. Log into Namecheap → Domain List → ${domain} → Advanced DNS\n` +
            `  2. Ensure "Dynamic DNS" is enabled (toggle at bottom of page)\n` +
            `  3. Add an A record: Host="${host}", Value="127.0.0.1" (any IP — it will be updated)\n` +
            `  4. Re-run: celilo module run-hook <module> on_install`;
        }

        return {
          success: false,
          outputs: {},
          error: errorMsg,
          duration: Date.now() - startTime,
        };
      }

      logger.success(`Registered ${fqdn} -> ${result.ip}`);

      return {
        success: true,
        outputs: { registered_ip: result.ip },
        duration: Date.now() - startTime,
      };
    },
  };
}

export default defineCapabilityFunction<'dns_registrar', NamecheapConfig, NamecheapSecrets>({
  capability: 'dns_registrar',
  handler: ({ secrets, logger }) => {
    // Derive the managed-domain list from the secret-map keys. The
    // operator types each domain exactly once (when entering the
    // password); this avoids the previous duplication where
    // `config.domains` had to be kept in sync with
    // `Object.keys(ddns_passwords)` by hand. See
    // apps/celilo/designs/STRING_LIST_AND_DERIVED_KEYS.md.
    const passwords = parseDdnsPasswords(secrets.ddns_passwords);
    return createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: DDNS_ENDPOINT,
      domains: Object.keys(passwords),
      passwords,
      logger,
    });
  },
});
