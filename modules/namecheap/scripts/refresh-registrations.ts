/**
 * Namecheap — refresh_registrations hook.
 *
 * Periodic re-assertion of every DDNS name this provider has
 * registered (designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md B3). The
 * framework injects the dns_registrations ledger rows for this module
 * as the `registrations` input — one {fqdn} per name — and the
 * manifest subscribes this hook to `timer.tick.15m`, so records the
 * registrar lost or that drifted get re-pointed within 15 minutes.
 *
 * Failure mode is loud: if ANY registration cannot be re-asserted the
 * hook throws with a per-name summary, which surfaces as a failed
 * delivery in `celilo events`. The next tick is the retry
 * (max_attempts: 1 — backoff-retries would overlap the next tick).
 *
 * Every re-assert source-detects. The ledger carries no address to
 * replay, which is the whole point: a refresh that replays a recorded
 * address overwrites a correct record with a stale one, on a timer,
 * reporting success each time (celilo#626 — five public names dark for
 * nine days; #464 / #466 before it).
 */

import { defineHook } from '@celilo/capabilities';
import type { DnsRegistration, Fetcher, HookLogger } from '@celilo/capabilities';
import type { NamecheapConfig } from '../celilo/types';
import { DDNS_ENDPOINT, parseDdnsPasswords, sendDdnsUpdate, splitFqdn } from './ddns-core';

export interface RefreshDeps {
  fetchImpl: Fetcher;
  endpoint: string;
  domains: string[];
  passwords: Record<string, string>;
  logger: HookLogger;
}

/**
 * Re-assert every registration. Pure orchestration over the injected
 * deps so tests can drive it with a mock fetch.
 */
export async function refreshRegistrations(
  registrations: DnsRegistration[],
  deps: RefreshDeps,
): Promise<void> {
  const { fetchImpl, endpoint, domains, passwords, logger } = deps;

  if (registrations.length === 0) {
    logger.info('No DNS registrations to refresh');
    return;
  }

  logger.info(`Re-asserting ${registrations.length} DNS registration(s)`);
  const failures: string[] = [];

  for (const { fqdn } of registrations) {
    const split = splitFqdn(fqdn, domains);
    if (!split) {
      // Unlike registerHost we do NOT throw the ensure interview from a
      // timer-driven hook (nobody is at the keyboard) — report and fail.
      failures.push(`${fqdn}: no managed domain matches (check ddns_passwords keys)`);
      continue;
    }
    const password = passwords[split.domain];
    if (!password) {
      failures.push(`${fqdn}: no DDNS password for ${split.domain}`);
      continue;
    }

    const result = await sendDdnsUpdate({
      fetchImpl,
      endpoint,
      host: split.host,
      domain: split.domain,
      password,
    });
    if (result.ok) {
      logger.info(`Re-asserted ${fqdn} -> ${result.ip}`);
    } else {
      failures.push(`${fqdn}: ${result.error}`);
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `DDNS refresh failed for ${failures.length}/${registrations.length} registration(s):\n${failures.map((f) => `  - ${f}`).join('\n')}`,
    );
  }

  logger.success(`Re-asserted ${registrations.length} DNS registration(s)`);
}

export default defineHook<NamecheapConfig, [], [], 'refresh_registrations'>({
  hook: 'refresh_registrations',
  requires: [],
  optional: [],
  // Dynamic inputs are spread onto the context as top-level fields by
  // the executor — there is no `ctx.inputs`. (A typed ctx.inputs is
  // ISS-0001.)
  handler: async (ctx) => {
    const registrations = (ctx.registrations ?? []) as DnsRegistration[];
    const secrets = ctx.secrets as { ddns_passwords?: string };
    const passwords = parseDdnsPasswords(secrets.ddns_passwords);
    await refreshRegistrations(registrations, {
      fetchImpl: fetch,
      endpoint: DDNS_ENDPOINT,
      domains: Object.keys(passwords),
      passwords,
      logger: ctx.logger,
    });
  },
});
