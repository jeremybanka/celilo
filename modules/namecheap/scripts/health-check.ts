/**
 * Namecheap Dynamic DNS Health Check
 *
 * Validates that the Dynamic DNS password works by attempting
 * a no-op query against the Namecheap DDNS endpoint.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'health_check'
 * + the typed HealthCheckOutput return shape.
 */

import { defineHook } from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';

const DDNS_ENDPOINT =
  process.env.DDNS_ENDPOINT || 'https://dynamicdns.park-your-domain.com/update';

interface NamecheapSecrets {
  ddns_password: string;
  additional_ddns_passwords?: string;
  [key: string]: string | undefined;
}

async function checkDomain(
  domain: string,
  password: string,
  logger: { info: (msg: string) => void },
): Promise<{ pass: boolean; message: string }> {
  logger.info(`Validating Dynamic DNS credentials for ${domain}`);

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
    return { pass: false, message: `Dynamic DNS credentials invalid: ${errors}` };
  }

  return { pass: true, message: `Dynamic DNS credentials valid for ${domain}` };
}

export default defineHook<NamecheapConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, logger }) => {
    const primaryDomain = config.primary_domain;
    const primaryPassword = (secrets as NamecheapSecrets).ddns_password;

    if (!primaryDomain || !primaryPassword) {
      return {
        status: 'unhealthy',
        checks: [
          {
            name: 'config',
            status: 'fail',
            message: `Missing required config: domain=${primaryDomain ? '[set]' : '[missing]'}, password=${primaryPassword ? '[set]' : '[missing]'}`,
          },
        ],
      };
    }

    const checks: Array<{ name: string; status: 'pass' | 'fail'; message: string }> = [];

    // Check primary domain
    const primaryResult = await checkDomain(primaryDomain, primaryPassword, logger);
    checks.push({
      name: `ddns_${primaryDomain}`,
      status: primaryResult.pass ? 'pass' : 'fail',
      message: primaryResult.message,
    });
    if (primaryResult.pass) logger.success(primaryResult.message);

    // Check additional domains
    const additionalDomains = (config.additional_domains ?? []).filter(
      (d): d is string => typeof d === 'string',
    );
    const additionalPasswordsRaw = (secrets as NamecheapSecrets).additional_ddns_passwords;
    const additionalPasswords: Record<string, string> = additionalPasswordsRaw
      ? JSON.parse(additionalPasswordsRaw)
      : {};

    for (const domain of additionalDomains) {
      const password = additionalPasswords[domain];
      if (!password) {
        checks.push({
          name: `ddns_${domain}`,
          status: 'fail',
          message: `No DDNS password configured for additional domain "${domain}"`,
        });
        continue;
      }
      const result = await checkDomain(domain, password, logger);
      checks.push({
        name: `ddns_${domain}`,
        status: result.pass ? 'pass' : 'fail',
        message: result.message,
      });
      if (result.pass) logger.success(result.message);
    }

    const allPass = checks.every((c) => c.status === 'pass');
    return { status: allPass ? 'healthy' : 'unhealthy', checks };
  },
});
