/**
 * Namecheap Dynamic DNS Health Check
 *
 * Validates that the Dynamic DNS password works by attempting
 * a no-op query against the Namecheap DDNS endpoint.
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'health_check'
 * + the typed HealthCheckOutput return shape.
 */

import { defineHook } from '@conductor/capabilities';
import type { NamecheapConfig } from '../conductor/types';

const DDNS_ENDPOINT =
  process.env.DDNS_ENDPOINT || 'https://dynamicdns.park-your-domain.com/update';

export default defineHook<NamecheapConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, logger }) => {
    const domain = config.primary_domain;
    const password = secrets.ddns_password;

    if (!domain || !password) {
      return {
        status: 'unhealthy',
        checks: [
          {
            name: 'config',
            status: 'fail',
            message: `Missing required config: domain=${domain ? '[set]' : '[missing]'}, password=${password ? '[set]' : '[missing]'}`,
          },
        ],
      };
    }

    logger.info(`Validating Dynamic DNS credentials for ${domain}`);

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
      return {
        status: 'unhealthy',
        checks: [
          {
            name: 'ddns_credentials',
            status: 'fail',
            message: `Dynamic DNS credentials invalid: ${errors}`,
          },
        ],
      };
    }

    logger.success(`Dynamic DNS credentials valid for ${domain}`);

    return {
      status: 'healthy',
      checks: [
        {
          name: 'ddns_credentials',
          status: 'pass',
          message: `Dynamic DNS credentials valid for ${domain}`,
        },
      ],
    };
  },
});
