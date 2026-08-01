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
import { checkLinked, type SignalRpcOptions } from './signal-rpc';

export async function runSignalHealthCheck(rpc: SignalRpcOptions): Promise<HealthCheckOutput> {
  const checks: HealthCheckItem[] = [];

  try {
    const link = await checkLinked(rpc);
    checks.push({
      name: 'daemon_responding',
      status: 'pass',
      message: 'signal-cli JSON-RPC is responding',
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
      name: 'daemon_responding',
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
