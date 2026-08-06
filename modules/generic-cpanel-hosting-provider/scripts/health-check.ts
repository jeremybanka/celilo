/**
 * Provider health check — PLUMBING ONLY.
 *
 * Per the external_web contract, verification splits by altitude: this hook
 * asserts key-based SSH connects and the resolved document root exists and is
 * writable. Whether the published PAGE is correct is the CONSUMER module's
 * health_check — only the consumer knows what "healthy" content is.
 */

import { defineHook, execRunner, remoteExec, shellEscape } from '@celilo/capabilities';
import type { HealthCheckOutput, HookLogger, Runner } from '@celilo/capabilities';
import type { GenericCpanelHostingProviderConfig } from '../celilo/types';
import { parseAccount, parseSecretMap, resolveDocroot } from './cpanel-core';

export interface CpanelHealthDeps {
  accounts: Record<string, string>;
  docrootOverrides: Record<string, string>;
  runner: Runner;
  logger: HookLogger;
}

type Check = { name: string; status: 'pass' | 'fail'; message: string };

export function cpanelHealthCheck(deps: CpanelHealthDeps): HealthCheckOutput {
  const { accounts, docrootOverrides, runner, logger } = deps;
  const hostnames = Object.keys(accounts);

  if (hostnames.length === 0) {
    // Not a failure: a provider with no accounts yet is idle, and the first
    // publish onboards one through the add_account interview.
    return {
      status: 'healthy',
      checks: [
        {
          name: 'accounts',
          status: 'pass',
          message: 'No hosting accounts configured yet — nothing to publish to.',
        },
      ],
    };
  }

  const checks: Check[] = [];
  for (const hostname of hostnames) {
    try {
      const target = parseAccount(accounts[hostname]);
      const exec = (t: typeof target, cmd: string) =>
        remoteExec(t, cmd, { timeoutMs: 30_000 }, runner);

      const reachable = exec(target, 'echo celilo-key-ok');
      if (!reachable.stdout.includes('celilo-key-ok')) {
        checks.push({
          name: `ssh_${hostname}`,
          status: 'fail',
          message:
            `Key-based SSH to ${target.user}@${target.ipv4_address}:${target.port} failed: ` +
            `${reachable.stderr.trim() || 'no response'}`,
        });
        continue;
      }

      const docroot = resolveDocroot(target, hostname, docrootOverrides, exec);
      const writable = exec(
        target,
        `test -d ${shellEscape(docroot)} && test -w ${shellEscape(docroot)}`,
      );
      checks.push(
        writable.ok
          ? {
              name: `docroot_${hostname}`,
              status: 'pass',
              message: `SSH ok; document root ${docroot} exists and is writable.`,
            }
          : {
              name: `docroot_${hostname}`,
              status: 'fail',
              message: `SSH ok, but document root ${docroot} is missing or not writable.`,
            },
      );
    } catch (e) {
      checks.push({
        name: `account_${hostname}`,
        status: 'fail',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  for (const c of checks) {
    if (c.status === 'pass') logger.success(c.message);
  }
  return { status: checks.every((c) => c.status === 'pass') ? 'healthy' : 'unhealthy', checks };
}

export default defineHook<GenericCpanelHostingProviderConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  handler: async ({ config, secrets, logger }) =>
    cpanelHealthCheck({
      accounts: parseSecretMap(secrets.accounts),
      docrootOverrides: (config.docroot_overrides ?? {}) as Record<string, string>,
      runner: execRunner,
      logger,
    }),
});
