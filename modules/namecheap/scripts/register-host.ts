/**
 * Namecheap Dynamic DNS Register Host
 *
 * Implements the dns_registrar capability via Namecheap's Dynamic DNS API.
 * The HTTP seam is injectable so unit tests can verify URL shape and
 * error-handling without hitting Namecheap.
 */

import { defineCapabilityFunction } from '@celilo/capabilities';
import type {
  DnsRegistrarCapability,
  Fetcher,
  HookLogger,
  HookResult,
} from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';

interface NamecheapSecrets {
  ddns_password: string;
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

export interface CreateNamecheapDeps {
  fetchImpl: Fetcher;
  endpoint: string;
  domain: string;
  password: string;
  logger: HookLogger;
}

export function createNamecheapRegistrar(
  deps: CreateNamecheapDeps,
): DnsRegistrarCapability {
  const { fetchImpl, endpoint, domain, password, logger } = deps;

  return {
    async registerHost(request): Promise<HookResult> {
      const startTime = Date.now();
      const { host, ip } = request;

      if (!host || !domain || !password) {
        return {
          success: false,
          outputs: {},
          error: `Missing required inputs: host=${host}, domain=${domain}, password=${password ? '[set]' : '[missing]'}`,
          duration: Date.now() - startTime,
        };
      }

      const target = ip ? ip : 'auto-detected';
      logger.info(`Registering ${host}.${domain} -> ${target}`);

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
            `The A record for "${host}.${domain}" does not exist in Namecheap's Dynamic DNS.\n` +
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

      logger.success(`Registered ${host}.${domain} -> ${parsed.ip}`);

      return {
        success: true,
        outputs: { registered_ip: parsed.ip },
        duration: Date.now() - startTime,
      };
    },
  };
}

export default defineCapabilityFunction<'dns_registrar', NamecheapConfig, NamecheapSecrets>({
  capability: 'dns_registrar',
  handler: ({ config, secrets, logger }) =>
    createNamecheapRegistrar({
      fetchImpl: fetch,
      endpoint: DDNS_ENDPOINT,
      domain: config.primary_domain,
      password: secrets.ddns_password,
      logger,
    }),
});
