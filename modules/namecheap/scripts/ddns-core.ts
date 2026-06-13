/**
 * Namecheap Dynamic DNS core — the URL-build / POST / XML-parse
 * mechanics shared by the dns_registrar capability function
 * (register-host.ts) and the periodic refresh_registrations hook
 * (refresh-registrations.ts). Pure module-local code: no backend
 * imports, HTTP seam injectable for tests.
 */

import { resolveDomain } from '@celilo/capabilities';
import type { Fetcher } from '@celilo/capabilities';

export const DDNS_ENDPOINT =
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

export type DdnsUpdateResult =
  | { ok: true; ip: string }
  | { ok: false; error: string; isRecordNotFound: boolean };

/**
 * Send one DDNS update and interpret Namecheap's XML response. The
 * "A record not found" case is flagged separately so callers can
 * append their own remediation guidance.
 */
export async function sendDdnsUpdate(opts: {
  fetchImpl: Fetcher;
  endpoint: string;
  host: string;
  domain: string;
  password: string;
  ip?: string;
}): Promise<DdnsUpdateResult> {
  const url = buildDdnsUpdateUrl(opts);
  const response = await opts.fetchImpl(url);
  const xml = await response.text();
  const parsed = parseDdnsResponse(xml);

  if (parsed.errCount !== 0) {
    const rawErrors =
      parsed.errors.length > 0
        ? parsed.errors.join('; ')
        : `Unknown error (ErrCount=${parsed.errCount})`;
    return {
      ok: false,
      error: rawErrors,
      isRecordNotFound: parsed.errors.some((e) => /a record not found/i.test(e)),
    };
  }
  return { ok: true, ip: parsed.ip };
}
