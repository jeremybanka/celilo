/**
 * Namecheap Dynamic DNS Health Check
 *
 * Validates that each managed domain has a working DDNS password by
 * attempting a no-op query against the Namecheap DDNS endpoint.
 */

import { defineHook } from '@celilo/capabilities';
import type {
  Fetcher,
  HealthCheckOutput,
  HookLogger,
} from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';
import { buildDdnsUpdateUrl, parseDdnsPasswords, parseDdnsResponse } from './register-host';

const DDNS_ENDPOINT =
  process.env.DDNS_ENDPOINT || 'https://dynamicdns.park-your-domain.com/update';

interface NamecheapSecrets {
  ddns_passwords: string;
  [key: string]: string | undefined;
}

export interface NamecheapHealthDeps {
  fetchImpl: Fetcher;
  endpoint: string;
  config: NamecheapConfig;
  secrets: NamecheapSecrets;
  logger: HookLogger;
}

export async function checkDomain(
  fetchImpl: Fetcher,
  endpoint: string,
  domain: string,
  password: string,
  logger: HookLogger,
): Promise<{ pass: boolean; message: string }> {
  logger.info(`Validating Dynamic DNS credentials for ${domain}`);

  const url = buildDdnsUpdateUrl({ endpoint, host: '@', domain, password });
  const response = await fetchImpl(url);
  const xml = await response.text();
  const parsed = parseDdnsResponse(xml);

  if (parsed.errCount !== 0) {
    const errors = parsed.errors.join('; ');
    return { pass: false, message: `Dynamic DNS credentials invalid: ${errors}` };
  }

  return { pass: true, message: `Dynamic DNS credentials valid for ${domain}` };
}

export async function namecheapHealthCheck(
  deps: NamecheapHealthDeps,
): Promise<HealthCheckOutput> {
  const { fetchImpl, endpoint, secrets, logger } = deps;

  // Derive the managed-domain list from the secret-map keys (same as
  // register-host.ts). With the redundant `config.domains` removed,
  // `Object.keys(passwords)` IS the source of truth.
  const passwords = parseDdnsPasswords(secrets.ddns_passwords);
  const domains = Object.keys(passwords);

  if (domains.length === 0) {
    return {
      status: 'unhealthy',
      checks: [
        {
          name: 'config',
          status: 'fail',
          message:
            'No domains configured: ddns_passwords secret is empty. Add at least one domain → password entry to enable DDNS updates.',
        },
      ],
    };
  }

  const checks: Array<{ name: string; status: 'pass' | 'fail'; message: string }> = [];

  for (const domain of domains) {
    // Every entry in `domains` came from `Object.keys(passwords)`, so
    // `passwords[domain]` is guaranteed populated; the per-domain
    // missing-password branch from the old "two arrays in sync" world
    // is unreachable now and has been removed.
    const password = passwords[domain];
    const result = await checkDomain(fetchImpl, endpoint, domain, password, logger);
    checks.push({
      name: `ddns_${domain}`,
      status: result.pass ? 'pass' : 'fail',
      message: result.message,
    });
    if (result.pass) logger.success(result.message);
  }

  const allPass = checks.every((c) => c.status === 'pass');
  return { status: allPass ? 'healthy' : 'unhealthy', checks };
}

export default defineHook<NamecheapConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, logger }) =>
    namecheapHealthCheck({
      fetchImpl: fetch,
      endpoint: DDNS_ENDPOINT,
      config,
      secrets: secrets as NamecheapSecrets,
      logger,
    }),
});
