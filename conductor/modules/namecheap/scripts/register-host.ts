/**
 * Namecheap Dynamic DNS Register Host Hook
 *
 * Updates an A record via Namecheap's Dynamic DNS API.
 * Called by consuming modules (e.g., caddy) to point a subdomain at an IP.
 *
 * Inputs:
 *   - host: subdomain to register (e.g., "www", "@" for apex)
 *   - ip: (optional) IP address to set. If omitted, Namecheap uses the source IP of the request.
 *
 * Outputs:
 *   - registered_ip: the IP that was set
 */

import type { HookContext, HookResult } from '../../../backend/src/hooks/types';

const DDNS_ENDPOINT =
  process.env.DDNS_ENDPOINT || 'https://dynamicdns.park-your-domain.com/update';

interface DdnsXmlResponse {
  errCount: number;
  ip: string;
  errors: string[];
}

function parseDdnsResponse(xml: string): DdnsXmlResponse {
  const errCountMatch = xml.match(/<ErrCount>(\d+)<\/ErrCount>/);
  const ipMatch = xml.match(/<IP>([\d.]+)<\/IP>/);
  const errorMatches = [...xml.matchAll(/<Err\d+>(.*?)<\/Err\d+>/g)];

  return {
    errCount: errCountMatch ? Number.parseInt(errCountMatch[1], 10) : -1,
    ip: ipMatch ? ipMatch[1] : '',
    errors: errorMatches.map((m) => m[1]),
  };
}

export default async function registerHost(context: HookContext): Promise<HookResult> {
  const startTime = Date.now();
  const host = context.host as string;
  const ip = context.ip as string | undefined;
  const domain = context.config.primary_domain as string;
  const password = context.secrets.ddns_password;

  if (!host || !domain || !password) {
    return {
      success: false,
      outputs: {},
      error: `Missing required inputs: host=${host}, domain=${domain}, password=${password ? '[set]' : '[missing]'}`,
      duration: Date.now() - startTime,
    };
  }

  const target = ip ? ip : 'auto-detected';
  context.logger.info(`Registering ${host}.${domain} -> ${target}`);

  const url = new URL(DDNS_ENDPOINT);
  url.searchParams.set('host', host);
  url.searchParams.set('domain', domain);
  url.searchParams.set('password', password);
  if (ip) {
    url.searchParams.set('ip', ip);
  }

  const response = await fetch(url.toString());
  const xml = await response.text();
  const parsed = parseDdnsResponse(xml);

  if (parsed.errCount !== 0) {
    const errorMsg = parsed.errors.length > 0
      ? parsed.errors.join('; ')
      : `Unknown error (ErrCount=${parsed.errCount})`;
    context.logger.error(`Dynamic DNS update failed: ${errorMsg}`);
    return {
      success: false,
      outputs: {},
      error: `Dynamic DNS update failed: ${errorMsg}`,
      duration: Date.now() - startTime,
    };
  }

  context.logger.success(`Registered ${host}.${domain} -> ${parsed.ip}`);

  return {
    success: true,
    outputs: { registered_ip: parsed.ip },
    duration: Date.now() - startTime,
  };
}
