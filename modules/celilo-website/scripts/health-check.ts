import { defineHook } from '@celilo/capabilities';
import type { HealthCheckItem } from '@celilo/capabilities';
import type { CeliloWebsiteConfig } from '../celilo/types';

interface IsitupResponse {
  domain: string;
  port: number;
  status_code: number;
  response_ip: string;
  response_code: number;
  response_time: number;
}

async function retryFetch(
  url: string,
  totalTimeoutMs: number,
  logger: { info: (msg: string) => void },
): Promise<{ ok: boolean; message: string }> {
  const start = Date.now();
  let lastMessage = '';
  let attempt = 0;
  while (Date.now() - start < totalTimeoutMs) {
    attempt += 1;
    const elapsedSec = Math.floor((Date.now() - start) / 1000);
    // Log each attempt so we don't trip the hook runner's idle-output
    // timeout (30s). Cert issuance can take 30s+ and the fetch+sleep loop
    // would otherwise produce zero output for that entire window.
    logger.info(`attempt ${attempt} (${elapsedSec}s elapsed)`);
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(5_000),
        redirect: 'follow',
      });
      if (response.ok) {
        return { ok: true, message: `${url} → ${response.status}` };
      }
      lastMessage = `${url} returned ${response.status}`;
    } catch (error) {
      lastMessage = `Request failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (Date.now() - start + 3_000 >= totalTimeoutMs) break;
    await new Promise((r) => setTimeout(r, 3_000));
  }
  return { ok: false, message: lastMessage };
}

export default defineHook<CeliloWebsiteConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, logger }) => {
    const checks: HealthCheckItem[] = [];
    const domain = config.domain || 'celilo.computer';
    const url = `https://${domain}/`;

    // Internal check: resolve via internal DNS, route via firewall DNAT to Caddy.
    // Exercises the real stack (DNS → routing → TLS → Caddy) from inside the
    // network. Retries for ~45s to ride out the Caddy ACME issuance window
    // that follows a fresh customDomain publish — observed to vary from
    // <3s to >30s depending on Pebble load.
    logger.info(`Checking ${url}`);
    const internalResult = await retryFetch(url, 45_000, logger);
    checks.push({
      name: 'internal_http',
      status: internalResult.ok ? 'pass' : 'fail',
      message: internalResult.message,
    });

    // External check: ask isitup.org whether the site is reachable from the
    // public internet. Transient prober issues (rate limit, DNS hiccup) are
    // downgraded to 'warn' so they don't flap the overall status.
    const proberUrl = `https://isitup.org/api.json?url=${encodeURIComponent(domain)}`;
    logger.info(`Checking external reachability via ${proberUrl}`);
    try {
      const response = await fetch(proberUrl, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) {
        checks.push({
          name: 'external_reachability',
          status: 'warn',
          message: `isitup.org returned ${response.status}`,
        });
      } else {
        const raw = await response.text();
        let body: IsitupResponse | null = null;
        try {
          body = JSON.parse(raw) as IsitupResponse;
        } catch {
          checks.push({
            name: 'external_reachability',
            status: 'warn',
            message: `isitup.org returned non-JSON (${response.status}, ct=${response.headers.get('content-type')}): ${raw.slice(0, 120)}`,
          });
        }
        if (body) {
          const isUp =
            body.status_code === 1 && body.response_code >= 200 && body.response_code < 400;
          checks.push({
            name: 'external_reachability',
            status: isUp ? 'pass' : 'warn',
            message: isUp
              ? `isitup.org confirms ${domain} is up (${body.response_code}, ${body.response_time.toFixed(2)}s)`
              : `isitup.org reports ${domain} unreachable (status_code=${body.status_code}, response_code=${body.response_code})`,
          });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      checks.push({
        name: 'external_reachability',
        status: 'warn',
        message: `isitup.org prober unreachable: ${message}`,
      });
    }

    // Surface each check's status + message so 'warn' details aren't swallowed
    // when the overall status is 'degraded' (deploy still succeeds, but the
    // warn reason otherwise doesn't appear in CLI output).
    for (const c of checks) {
      const icon = c.status === 'pass' ? '✓' : c.status === 'warn' ? '!' : '✗';
      logger.info(`${icon} ${c.name}: ${c.message}`);
    }

    const hasFail = checks.some((c) => c.status === 'fail');
    const hasWarn = checks.some((c) => c.status === 'warn');
    const status = hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy';

    logger.success(
      `Health: ${status} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} pass)`,
    );
    return { status, checks };
  },
});
