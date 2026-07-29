/**
 * Credential bootstrap — runs as `validate_config` on every deploy, including
 * the `redeploy_self` the `add_account` ensure triggers.
 *
 * A headless publish cannot type a password, so onboarding takes the account
 * password ONCE, uses it to append celilo's system-wide public key to the
 * remote `~/.ssh/authorized_keys`, verifies key-based SSH then works, and
 * DISCARDS it: the hook returns the pruned `bootstrap_passwords` map, which
 * the framework stores back over the secret. An entry left in that map means
 * "not yet bootstrapped"; an empty map means every account is on the key.
 *
 * Idempotent, and it degrades to a no-op for the operator who installed
 * celilo's key through their host's control panel: no password entry, nothing
 * to do, and the key check still has to pass.
 */

import { defineHook, execRunner, installAuthorizedKey, remoteExec } from '@celilo/capabilities';
import type { HookLogger, RemoteTarget, Runner } from '@celilo/capabilities';
import type { GenericCpanelHostingProviderConfig } from '../celilo/types';
import { parseAccount, parseSecretMap } from './cpanel-core';

export interface BootstrapDeps {
  accounts: Record<string, string>;
  pendingPasswords: Record<string, string>;
  runner: Runner;
  logger: HookLogger;
}

/** Does key-based SSH work for this account right now? */
export function keyAuthWorks(target: RemoteTarget, runner: Runner): boolean {
  return remoteExec(target, 'echo celilo-key-ok', { timeoutMs: 30_000 }, runner).stdout.includes(
    'celilo-key-ok',
  );
}

export function bootstrapAccounts(deps: BootstrapDeps): { bootstrap_passwords: string } {
  const { accounts, pendingPasswords, runner, logger } = deps;
  const remaining: Record<string, string> = {};

  for (const [hostname, password] of Object.entries(pendingPasswords)) {
    const coordinates = accounts[hostname];
    if (!coordinates) {
      // Password without coordinates: the ensure collects both together, so
      // this is an operator editing secrets by hand. Keep it — dropping it
      // would silently lose what they typed.
      logger.warn(`No account coordinates for "${hostname}"; leaving its password pending.`);
      remaining[hostname] = password;
      continue;
    }

    const target = parseAccount(coordinates);
    if (keyAuthWorks(target, runner)) {
      logger.info(`${hostname}: celilo's key is already installed — discarding the password.`);
      continue;
    }

    logger.info(
      `${hostname}: installing celilo's public key on ${target.user}@${target.ipv4_address}`,
    );
    const installed = installAuthorizedKey(target, password, runner, { timeoutMs: 60_000 });
    if (!installed.ok) {
      throw new Error(
        `Could not install celilo's SSH key on ${target.user}@${target.ipv4_address} for ` +
          `"${hostname}": ${installed.stderr || 'password authentication failed'}\n` +
          `Check the coordinates and password (celilo module secret set ` +
          `generic-cpanel-hosting-provider), or install the key yourself via your host's ` +
          'control panel and re-deploy.',
      );
    }

    if (!keyAuthWorks(target, runner)) {
      throw new Error(
        `Installed celilo's SSH key on ${target.user}@${target.ipv4_address} for "${hostname}", ` +
          'but key-based SSH still does not work. The account may disallow public-key auth.',
      );
    }
    logger.success(`${hostname}: key-based SSH verified — password discarded.`);
  }

  return { bootstrap_passwords: JSON.stringify(remaining) };
}

export default defineHook<GenericCpanelHostingProviderConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ secrets, logger }) =>
    bootstrapAccounts({
      accounts: parseSecretMap(secrets.accounts),
      pendingPasswords: parseSecretMap(secrets.bootstrap_passwords),
      runner: execRunner,
      logger,
    }),
});
