/**
 * Withdraws this module's routes on uninstall.
 *
 * `unregisterRoutes()` takes no arguments on purpose: the provider scopes it to
 * the module that called it, so there is no way for this hook to withdraw
 * someone else's site even by accident.
 */

import { defineHook } from '@celilo/capabilities';
import type { HookLogger, PrivateWebCapability, PublicWebCapability } from '@celilo/capabilities';
import type { HelloPrivateFooConfig } from '../celilo/types';

export interface HelloPrivateWithdrawDeps {
  logger: HookLogger;
  capabilities: { private_web?: PrivateWebCapability; public_web?: PublicWebCapability };
}

export async function helloPrivateWithdraw(deps: HelloPrivateWithdrawDeps): Promise<void> {
  const { logger, capabilities } = deps;
  if (capabilities.private_web) {
    await capabilities.private_web.unregisterRoutes();
  } else if (capabilities.public_web) {
    await capabilities.public_web.unregister_routes();
  } else {
    logger.warn('hello-private-foo: no ingress available; nothing to withdraw');
    return;
  }
  logger.success('hello-private-foo: routes withdrawn');
}

export default defineHook<HelloPrivateFooConfig, [], ['private_web', 'public_web'], 'on_uninstall'>(
  {
    hook: 'on_uninstall',
    requires: [],
    optional: ['private_web', 'public_web'],
    handler: async ({ logger, capabilities }) => helloPrivateWithdraw({ logger, capabilities }),
  },
);
