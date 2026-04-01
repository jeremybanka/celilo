/**
 * Namecheap Dynamic DNS Health Check
 *
 * Validates that the Dynamic DNS password works by attempting
 * a no-op query against the Namecheap DDNS endpoint.
 */

import type { HookContext, HookResult } from '../../../backend/src/hooks/types';

const DDNS_ENDPOINT =
  process.env.DDNS_ENDPOINT || 'https://dynamicdns.park-your-domain.com/update';

export default async function healthCheck(context: HookContext): Promise<HookResult> {
  const startTime = Date.now();
  const domain = context.config.primary_domain as string;
  const password = context.secrets.ddns_password;

  if (!domain || !password) {
    return {
      success: false,
      outputs: {},
      error: `Missing required config: domain=${domain ? '[set]' : '[missing]'}, password=${password ? '[set]' : '[missing]'}`,
      duration: Date.now() - startTime,
    };
  }

  context.logger.info(`Validating Dynamic DNS credentials for ${domain}`);

  // Query with host=@ to check credentials without changing anything meaningful
  const url = new URL(DDNS_ENDPOINT);
  url.searchParams.set('host', '@');
  url.searchParams.set('domain', domain);
  url.searchParams.set('password', password);

  const response = await fetch(url.toString());
  const xml = await response.text();

  const errCountMatch = xml.match(/<ErrCount>(\d+)<\/ErrCount>/);
  const errCount = errCountMatch ? Number.parseInt(errCountMatch[1], 10) : -1;

  if (errCount !== 0) {
    const errorMatches = [...xml.matchAll(/<Err\d+>(.*?)<\/Err\d+>/g)];
    const errors = errorMatches.map((m) => m[1]).join('; ');
    context.logger.error(`Credential validation failed: ${errors}`);
    return {
      success: false,
      outputs: {},
      error: `Dynamic DNS credentials invalid: ${errors}`,
      duration: Date.now() - startTime,
    };
  }

  context.logger.success(`Dynamic DNS credentials valid for ${domain}`);

  return {
    success: true,
    outputs: {},
    duration: Date.now() - startTime,
  };
}
