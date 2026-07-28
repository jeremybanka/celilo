/**
 * Signal transport health.
 *
 * Two checks, and the second is the one that matters: a signal-cli daemon
 * whose device link has been revoked from the primary phone answers HTTP
 * perfectly well and cannot send a single message. Liveness alone would report
 * a transport that silently drops every page as healthy.
 */

import { defineHook } from '@celilo/capabilities';
import type { HealthCheckItem, HealthCheckOutput } from '@celilo/capabilities';
import type { SignalConfig } from '../celilo/types';
import { checkLinked, type SignalRpcOptions } from './signal-rpc';

export async function runSignalHealthCheck(rpc: SignalRpcOptions): Promise<HealthCheckOutput> {
  const checks: HealthCheckItem[] = [];

  try {
    const linked = await checkLinked(rpc);
    checks.push({
      name: 'daemon_responding',
      status: 'pass',
      message: 'signal-cli JSON-RPC is responding',
    });
    checks.push({
      name: 'account_linked',
      status: linked ? 'pass' : 'fail',
      message: linked
        ? `linked as ${rpc.account}`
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
  return { status: hasFail ? 'unhealthy' : 'healthy', checks };
}

export default defineHook({
  hook: 'health_check',
  requires: [] as const,
  handler: async ({ config, secrets }) => {
    const typed = config as SignalConfig;
    return runSignalHealthCheck({
      endpoint: `http://${typed.target_ip}:${typed.rpc_port}/api/v1/rpc`,
      account: (secrets as Record<string, string>).account_number,
      transport: (url, init) => fetch(url, init),
    });
  },
});
