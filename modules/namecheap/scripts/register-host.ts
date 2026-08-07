/**
 * Namecheap Dynamic DNS Register Host
 *
 * Implements the dns_registrar capability via Namecheap's Dynamic DNS API.
 * The DDNS mechanics live in ddns-core.ts (shared with the periodic
 * refresh_registrations hook); the HTTP seam is injectable so unit tests
 * can verify URL shape and error-handling without hitting Namecheap.
 */

import {
  MissingProviderInputError,
  companionHostname,
  defineCapabilityFunction,
  registrableDomain,
} from '@celilo/capabilities';
import type { DnsRegistrarCapability, Fetcher, HookLogger, HookResult } from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';
import {
  DDNS_ENDPOINT,
  parseDdnsPasswords,
  sendDdnsUpdate,
  splitFqdn,
  splitManagedDomains,
} from './ddns-core';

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

/**
 * Claim the other half of the `www.<domain>` ↔ `<domain>` pair, and report
 * which name that was.
 *
 * Best effort by design: failing a deploy over a name nobody explicitly asked
 * for is punitive, and the site the operator DID ask for works. The declared
 * name above is the loud one.
 *
 * Best effort is not silent, though — a working `www` beside a dead apex is
 * celilo#626 in miniature. So the companion is returned whether or not this
 * call reported success, and the framework records it in the ledger for the
 * `public_dns` check to verify from off-fleet. That is not defensive
 * pessimism: probing production Namecheap on 2026-08-06 showed the DDNS API
 * returning `<ErrCount>0</ErrCount>` with the requested address echoed back
 * for a `www` update it does NOT apply — both authoritative servers still
 * served the old value a minute later. A provider's success response is a
 * claim about an API call, never evidence of publication (design.md D3).
 *
 * Returns the companion FQDN when one exists and was attempted, else null.
 */
async function claimCompanion(args: {
  fqdn: string;
  domain: string;
  password: string;
  deps: CreateNamecheapDeps;
}): Promise<string | null> {
  const { fqdn, domain, password, deps } = args;
  const companion = companionHostname(fqdn);
  if (!companion) return null;
  // Guard against a pair that straddles zones — the password is this zone's.
  const split = splitFqdn(companion, [domain]);
  if (!split) return null;

  deps.logger.info(`Claiming companion name ${companion} (best effort)`);
  const result = await sendDdnsUpdate({
    fetchImpl: deps.fetchImpl,
    endpoint: deps.endpoint,
    host: split.host,
    domain: split.domain,
    password,
  });
  if (result.ok) {
    deps.logger.info(`Companion ${companion} asserted -> ${result.ip}`);
  } else {
    deps.logger.warn(
      `Companion ${companion} could not be claimed (non-fatal): ${result.error}\n` +
        `Add an A record for "${split.host}" under ${domain} in Namecheap's Advanced DNS and enable Dynamic DNS; celilo claims it on the next assert.`,
    );
  }
  return companion;
}

export function createNamecheapRegistrar(deps: CreateNamecheapDeps): DnsRegistrarCapability {
  const { fetchImpl, endpoint, domains, passwords, logger } = deps;

  return {
    async registerHost(request): Promise<HookResult> {
      const startTime = Date.now();
      const { fqdn } = request;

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
        //
        // The ensure keys the DDNS password by this value, and a DDNS password
        // belongs to the ZONE. Passing the FQDN stored it under
        // `www.example.org`, which then matched itself exactly and sent
        // `host=@&domain=www.example.org` on every subsequent call — failing
        // loudly and never self-correcting, since re-running re-fired the same
        // ensure and wrote the same wrong key (#648).
        throw new MissingProviderInputError({
          providerModuleId: 'namecheap',
          ensureId: 'managed_domain',
          value: registrableDomain(fqdn),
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

      logger.info(`Registering ${fqdn} -> (source-detected)`);

      const result = await sendDdnsUpdate({ fetchImpl, endpoint, host, domain, password });

      if (!result.ok) {
        let errorMsg = `Dynamic DNS update failed: ${result.error}`;
        if (result.isRecordNotFound) {
          errorMsg += `\n\nThe A record for "${fqdn}" does not exist in Namecheap's Dynamic DNS.\nTo fix this:\n  1. Log into Namecheap → Domain List → ${domain} → Advanced DNS\n  2. Ensure "Dynamic DNS" is enabled (toggle at bottom of page)\n  3. Add an A record: Host="${host}", Value="127.0.0.1" (any IP — it will be updated)\n  4. Re-run: celilo module run-hook <module> on_install`;
        }

        return {
          success: false,
          outputs: {},
          error: errorMsg,
          duration: Date.now() - startTime,
        };
      }

      logger.success(`Registered ${fqdn} -> ${result.ip}`);

      const companion = await claimCompanion({
        fqdn,
        domain,
        deps,
        password,
      });

      return {
        success: true,
        outputs: companion
          ? { registered_ip: result.ip, companion_fqdn: companion }
          : { registered_ip: result.ip },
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
    // Non-apex keys are ignored rather than honoured. `resolveDomain` prefers
    // the longest suffix, so a stray `www.example.org` key left by the
    // pre-#648 ensure would shadow the correct `example.org` one and break
    // every registration in the zone. Ignoring it is also how that key is
    // recovered from: the ensure re-fires with the right key and nothing has
    // to be hand-edited out of the secret.
    const { domains, ignored } = splitManagedDomains(passwords);
    if (ignored.length > 0) {
      logger.warn(
        `Ignoring ${ignored.length} non-apex ddns_passwords key(s): ${ignored.join(', ')}. Namecheap DDNS passwords are per-zone; celilo re-asks for the apex when a name under it is registered.`,
      );
    }
    return createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: DDNS_ENDPOINT,
      domains,
      passwords,
      logger,
    });
  },
});
