/**
 * forgejo `on_consumer_removed` hook (openspec/changes/consumer-removal-cleanup,
 * closing celilo#631).
 *
 * A module that registered a CI runner against this forge is being removed.
 * Deregister its runner, so the forge stops listing a runner for a machine that
 * no longer exists — and stops offering it jobs it will never claim.
 *
 * The runner is found by the name recorded when its registration token was
 * issued. That indirection is unavoidable and worth naming: the token is
 * per-SCOPE and rotating, so it cannot identify a consumer, and the runner
 * registers ITSELF with the forge afterwards under a name celilo never sees
 * unless the consumer says so. The ledger is what turns "some runner at this
 * scope" into "this module's runner".
 *
 * A runner that is not there is not an error. It is the ordinary state after a
 * consumer whose deploy never got as far as registering, and after a second
 * removal attempt.
 */

import { execFileSync } from 'node:child_process';
import { defineHook } from '@celilo/capabilities';
import type { ForgejoConfig } from '../celilo/types';
import { parseRunnerRegistrations, registrationsOf, withoutConsumer } from './runner-registrations';
import { deregisterRunnerByName } from './withdraw-runner';

export default defineHook<ForgejoConfig, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { config, secrets, systems, logger } = ctx;
    // `consumer` is the contract input the framework injects (contracts/v1.ts).
    const consumer = (ctx.consumer as string) ?? '';
    if (!consumer) {
      throw new Error('on_consumer_removed: no consumer given');
    }

    const registrations = parseRunnerRegistrations(
      (config as unknown as Record<string, unknown>).runner_registrations,
    );
    const departing = registrationsOf(registrations, consumer);
    if (departing.length === 0) {
      logger.info(`No runner registered by '${consumer}'`);
      return;
    }

    const containerIp = systems[0]?.ipv4_address ?? '';
    const apiToken = secrets.forge_api_token;
    if (!containerIp || !apiToken) {
      throw new Error(
        `on_consumer_removed: forgejo has no deployed system or no forge_api_token, so '${consumer}'s runner was NOT deregistered. The forge still lists it.`,
      );
    }

    for (const registration of departing) {
      const removed = await deregisterRunnerByName(
        { fetchImpl: fetch, apiUrl: `http://${containerIp}:3000`, apiToken },
        registration,
      );
      if (removed) {
        logger.info(`Deregistered runner '${registration.runner_name}'`);
      } else {
        logger.info(`Runner '${registration.runner_name}' was not listed — nothing to deregister`);
      }
    }

    // The ledger last: an entry that outlives a failed deregistration is what
    // tells the next run there is still a runner to withdraw.
    execFileSync('celilo', [
      'module',
      'config',
      'set',
      'forgejo',
      'runner_registrations',
      JSON.stringify(withoutConsumer(registrations, consumer)),
    ]);

    logger.success(`Withdrew ${departing.length} runner registration(s) of '${consumer}'`);
  },
});
