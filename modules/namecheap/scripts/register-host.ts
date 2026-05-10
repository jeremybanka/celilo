/**
 * Namecheap Dynamic DNS Register Host
 *
 * Implements the dns_registrar capability via Namecheap's Dynamic DNS API.
 * The HTTP seam is injectable so unit tests can verify URL shape and
 * error-handling without hitting Namecheap.
 */

import {
  MissingProviderInputError,
  defineCapabilityFunction,
  resolveDomain,
} from '@celilo/capabilities';
import type {
  DnsRegistrarCapability,
  Fetcher,
  HookLogger,
  HookResult,
} from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';

interface NamecheapSecrets {
  ddns_passwords: string;
  [key: string]: string;
}

const DDNS_ENDPOINT =
  process.env.DDNS_ENDPOINT || 'https://dynamicdns.park-your-domain.com/update';

export interface DdnsXmlResponse {
  errCount: number;
  ip: string;
  errors: string[];
}

export function parseDdnsResponse(xml: string): DdnsXmlResponse {
  const errCountMatch = xml.match(/<ErrCount>(\d+)<\/ErrCount>/);
  const ipMatch = xml.match(/<IP>([\d.]+)<\/IP>/);
  const errorMatches = [...xml.matchAll(/<Err\d+>(.*?)<\/Err\d+>/g)];

  return {
    errCount: errCountMatch ? Number.parseInt(errCountMatch[1], 10) : -1,
    ip: ipMatch ? ipMatch[1] : '',
    errors: errorMatches.map((m) => m[1]),
  };
}

export function buildDdnsUpdateUrl(opts: {
  endpoint: string;
  host: string;
  domain: string;
  password: string;
  ip?: string;
}): string {
  const url = new URL(opts.endpoint);
  url.searchParams.set('host', opts.host);
  url.searchParams.set('domain', opts.domain);
  url.searchParams.set('password', opts.password);
  if (opts.ip) url.searchParams.set('ip', opts.ip);
  return url.toString();
}

/**
 * Split an FQDN into the host label Namecheap expects and the matched
 * parent domain. Apex FQDNs become host `@`, sub-domains become the
 * leftmost-stripped portion.
 *
 * Returns `null` if the FQDN doesn't suffix-match any of the registrar's
 * domains — caller is responsible for surfacing that as a
 * `MissingProviderInputError`.
 */
export function splitFqdn(
  fqdn: string,
  domains: string[],
): { host: string; domain: string } | null {
  const domain = resolveDomain(fqdn, domains);
  if (!domain) return null;
  if (fqdn === domain) return { host: '@', domain };
  // fqdn ends with `.${domain}` because resolveDomain matched.
  const host = fqdn.slice(0, fqdn.length - domain.length - 1);
  return { host, domain };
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

      const url = buildDdnsUpdateUrl({ endpoint, host, domain, password, ip });
      const response = await fetchImpl(url);
      const xml = await response.text();
      const parsed = parseDdnsResponse(xml);

      if (parsed.errCount !== 0) {
        const rawErrors =
          parsed.errors.length > 0
            ? parsed.errors.join('; ')
            : `Unknown error (ErrCount=${parsed.errCount})`;

        const isRecordNotFound = parsed.errors.some((e) => /a record not found/i.test(e));

        let errorMsg = `Dynamic DNS update failed: ${rawErrors}`;
        if (isRecordNotFound) {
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

      logger.success(`Registered ${fqdn} -> ${parsed.ip}`);

      return {
        success: true,
        outputs: { registered_ip: parsed.ip },
        duration: Date.now() - startTime,
      };
    },
  };
}

/**
 * Parse the `ddns_passwords` secret from its JSON-encoded string form.
 * Manifest declares the secret as `type: string` (a single Vault entry)
 * but the value is structured — a domain→password map. Empty / missing
 * → empty map (`{}`).
 */
export function parseDdnsPasswords(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    }
  } catch {
    // Fall through — bad JSON treated as empty map; the per-domain
    // password lookup will then surface MissingProviderInputError.
  }
  return {};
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
