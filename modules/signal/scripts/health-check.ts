/**
 * Signal transport health.
 *
 * Two checks, and the second is the one that matters: a signal-cli daemon
 * whose device link has been revoked from the primary phone answers HTTP
 * perfectly well and cannot send a single message. Liveness alone would report
 * a transport that silently drops every page as healthy.
 */

import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, HealthCheckItem, HealthCheckOutput } from '@celilo/capabilities';
import type { SignalConfig } from '../celilo/types';
import { type SignalRpcOptions, checkLinked } from './signal-rpc';

/**
 * What this check can and cannot prove.
 *
 * It talks to the daemon and nothing else, so it can assert two things
 * honestly: the JSON-RPC endpoint answers, and the device link is intact. Both
 * are real, and a `revoked` link is a genuine silent-transport failure worth
 * paging on.
 *
 * It CANNOT assert that celilo can read replies, and the names below are
 * deliberately worded so nobody reads them as if it could. That is not
 * squeamishness: for a week this module reported healthy while every `receive`
 * was being REFUSED — the daemon ran in a mode that made isReceiving() true, so
 * it answered every request here perfectly and rejected the one call that
 * mattered (#501).
 *
 * The obvious repair — call `receive` and see if it is refused — is worse than
 * the gap. `receive` DRAINS the server-side queue, so a probe on a 15m interval
 * eats the operator's acknowledgement. And it is destructive only when the
 * transport is HEALTHY: when it is broken the refusal fires before any message
 * is read, so the probe tests clean, reviews clean, and destroys evidence
 * exactly on the night it matters. There is no read-only alternative —
 * isReceiving() is consulted by `receive` alone.
 *
 * So the read contract is asserted celilo-side, where a real read already
 * happens every few minutes and its outcome is already known. This hook's job
 * is to be truthful about its own narrow vantage rather than to imply the
 * transport works. See #541.
 */
export async function runSignalHealthCheck(rpc: SignalRpcOptions): Promise<HealthCheckOutput> {
  const checks: HealthCheckItem[] = [];

  try {
    const link = await checkLinked(rpc);
    checks.push({
      name: 'rpc_endpoint_answers',
      status: 'pass',
      message: 'signal-cli JSON-RPC answers — does NOT prove replies can be read',
    });
    // `never_linked` is a warning, not a failure: it is the expected state of a
    // fresh install waiting on the QR scan, and failing it would mean every
    // first deploy of this module reports broken. `revoked` IS a failure — the
    // transport used to work and has silently stopped being able to send.
    checks.push({
      name: 'account_linked',
      status: link === 'linked' ? 'pass' : link === 'never_linked' ? 'warn' : 'fail',
      message:
        link === 'linked'
          ? `linked as ${rpc.account}`
          : link === 'never_linked'
            ? `not linked yet — run 'signal-cli link -n celilo' on the host and scan the QR`
            : `device link for ${rpc.account} is no longer valid — re-link with signal-cli link`,
    });
  } catch (error) {
    checks.push({
      name: 'rpc_endpoint_answers',
      status: 'fail',
      message: error instanceof Error ? error.message : String(error),
    });
    // Do not claim to know the link state when the daemon never answered.
    checks.push({
      name: 'account_linked',
      status: 'fail',
      message: 'could not be determined — daemon unreachable',
    });
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  return { status: hasFail ? 'unhealthy' : hasWarn ? 'degraded' : 'healthy', checks };
}

/**
 * Where the daemon is listening.
 *
 * Derived from `systems` — the infrastructure the module landed on — so it
 * normally exists only after deployment. `config.target_ip` looks like it
 * would work and is silently `undefined` in a hook; the endpoint then resolves
 * to "http://undefined:8080" and every check reports the daemon unreachable.
 * Do not reach for it.
 *
 * See openspec/specs/module-systems-addressing/spec.md — the array is
 * deliberately not collapsed to a singular, so the 0/1/N reality stays visible.
 *
 * `rpc_endpoint` is the one exception, for the case celilo did not provision
 * the daemon at all: an operator already running signal-cli on a NAS, in a
 * container, or on a box managed by something else should be able to point
 * celilo at it rather than surrender a machine for a second copy. It is a full
 * URL rather than a host, because the point is to accept a daemon whose
 * address celilo does not control — a host plus our assumed port and path
 * would only move the assumption.
 */
export function rpcEndpoint(
  systems: DeployedSystem[],
  rpcPort: number,
  rpcEndpointOverride?: string,
): string {
  const override = rpcEndpointOverride?.trim();
  if (override) return override;

  const host = systems[0];
  if (!host) {
    throw new Error(
      'signal has no deployed system and no rpc_endpoint is configured — the ' +
        'daemon address is derived from infrastructure unless you point it at ' +
        'an existing daemon with `celilo module config set signal rpc_endpoint ' +
        '<url>`.',
    );
  }
  return `http://${host.ipv4_address}:${rpcPort}/api/v1/rpc`;
}

export default defineHook({
  hook: 'health_check',
  requires: [] as const,
  handler: async ({ config, secrets, systems }) => {
    const typed = config as SignalConfig;
    return runSignalHealthCheck({
      endpoint: rpcEndpoint(systems, typed.rpc_port, typed.rpc_endpoint),
      account: (secrets as Record<string, string>).account_number,
      transport: (url, init) => fetch(url, init),
    });
  },
});
