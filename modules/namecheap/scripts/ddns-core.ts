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

/**
 * Build the DDNS update URL. No `ip` parameter is ever sent: Namecheap
 * publishes the source address of the update itself, which is the address
 * the internet must dial and is re-derived on every assert. Supplying one
 * is what froze five public names in celilo#626.
 */
export function buildDdnsUpdateUrl(opts: {
  endpoint: string;
  host: string;
  domain: string;
  password: string;
}): string {
  const url = new URL(opts.endpoint);
  url.searchParams.set('host', opts.host);
  url.searchParams.set('domain', opts.domain);
  url.searchParams.set('password', opts.password);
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
 * Per-request bound for one Namecheap DDNS call (celilo#622).
 *
 * A bare `fetch` has no timeout of its own, so before this a single
 * unanswered connection hung the whole `refresh_registrations` run until
 * something upstream killed it — and the thing that killed it was the wrong
 * timeout (the executor's 30s idle heuristic, which fired mid-name and
 * abandoned the delivery). The request needs its own bound regardless of how
 * the caller is capped. 15s is generous for a DDNS GET and leaves room for
 * every name under the subscription's declared 120s budget.
 */
const DDNS_REQUEST_TIMEOUT_MS = 15_000;

/**
 * Send one DDNS update and interpret Namecheap's XML response. The
 * "A record not found" case is flagged separately so callers can
 * append their own remediation guidance.
 *
 * A timed-out or otherwise failed request is returned as a normal
 * `{ ok: false }` result, not thrown: callers loop over many names and one
 * unreachable host must not discard the other names' outcomes.
 */
export async function sendDdnsUpdate(opts: {
  fetchImpl: Fetcher;
  endpoint: string;
  host: string;
  domain: string;
  password: string;
  /** Override the per-request bound (tests). */
  timeoutMs?: number;
}): Promise<DdnsUpdateResult> {
  const url = buildDdnsUpdateUrl(opts);

  let xml: string;
  try {
    const response = await opts.fetchImpl(url, {
      signal: AbortSignal.timeout(opts.timeoutMs ?? DDNS_REQUEST_TIMEOUT_MS),
    });
    xml = await response.text();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      ok: false,
      error: timedOut
        ? `request timed out after ${opts.timeoutMs ?? DDNS_REQUEST_TIMEOUT_MS}ms`
        : message,
      isRecordNotFound: false,
    };
  }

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
