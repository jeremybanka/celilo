/**
 * CONSUMER health check — content correctness.
 *
 * The provider's health_check covers plumbing (SSH, docroot). This asserts
 * what only the consumer knows: our page is what's being served at the route,
 * and its route-prefixed asset resolves too. The asset probe is the one that
 * catches a base-path mistake — a site built for `/` and published to `/nexus`
 * returns a healthy 200 for the page while every asset URL points at the
 * document root, i.e. the host's CMS.
 */

import { defineHook } from '@celilo/capabilities';
import type { Fetcher, HealthCheckItem, HealthCheckOutput, HookLogger } from '@celilo/capabilities';
import type { HelloExternalWebConfig } from '../celilo/types';

export const PAGE_MARKER = 'CELILO_E2E_EXTERNAL_WEB_MARKER';

export interface ExternalHealthDeps {
  fetchImpl: Fetcher;
  config: HelloExternalWebConfig;
  logger: HookLogger;
}

export async function externalHealthCheck(deps: ExternalHealthDeps): Promise<HealthCheckOutput> {
  const { fetchImpl, config, logger } = deps;
  const base = `https://${config.domain}${config.route}`;
  const checks: HealthCheckItem[] = [];

  const page = await fetchImpl(`${base}/`, { redirect: 'follow' });
  const body = page.ok ? await page.text() : '';
  const isOurs = body.includes(PAGE_MARKER);
  checks.push({
    name: 'page',
    status: page.ok && isOurs ? 'pass' : 'fail',
    message: !page.ok
      ? `GET ${base}/ → ${page.status}`
      : isOurs
        ? `GET ${base}/ → 200 with our marker`
        : `GET ${base}/ → 200 but the host's own site answered, not ours`,
  });

  const asset = await fetchImpl(`${base}/app-abc123.js`, { redirect: 'follow' });
  checks.push({
    name: 'asset',
    status: asset.ok ? 'pass' : 'fail',
    message: asset.ok
      ? `GET ${base}/app-abc123.js → 200 (${asset.headers.get('content-type')})`
      : `GET ${base}/app-abc123.js → ${asset.status}. Assets are not resolving under the route.`,
  });

  const status = checks.every((c) => c.status === 'pass') ? 'healthy' : 'unhealthy';
  logger.success(`Health: ${status} — ${checks.map((c) => c.message).join('; ')}`);
  return { status, checks };
}

export default defineHook<HelloExternalWebConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) =>
    externalHealthCheck({ fetchImpl: fetch, config, logger }),
});
