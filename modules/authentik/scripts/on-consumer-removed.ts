/**
 * authentik `on_consumer_removed` hook (openspec/changes/consumer-removal-cleanup).
 *
 * A module that had authentik mint an OIDC client is being removed. Delete the
 * application and the OAuth2 provider behind it, so authentik stops holding a
 * client — with live redirect URIs — for a service that no longer exists. This
 * is the case celilo#847 was filed about.
 *
 * The application is found by its `meta_publisher` stamp, which
 * `create_oidc_client` writes from the calling module's id (D2). Ownership is
 * recorded when the thing is minted; nothing has to be told at removal time.
 */

import { defineHook } from '@celilo/capabilities';
import type { AuthentikConfig } from '../celilo/types';
import { withdrawConsumerClients } from './withdraw-consumer';

export default defineHook<AuthentikConfig, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { systems, secrets, logger } = ctx;
    // `consumer` is the contract input the framework injects (contracts/v1.ts).
    const consumer = (ctx.consumer as string) ?? '';
    if (!consumer) {
      throw new Error('on_consumer_removed: no consumer given');
    }

    const containerIp = systems[0]?.ipv4_address ?? '';
    const token = secrets.authentik_bootstrap_token;
    if (!containerIp || !token) {
      throw new Error(
        `on_consumer_removed: authentik has no deployed system or no bootstrap token, so '${consumer}'s OIDC client was NOT revoked. It is still live.`,
      );
    }

    const removed = await withdrawConsumerClients(
      { fetchImpl: fetch, apiUrl: `http://${containerIp}:9000`, token },
      consumer,
    );

    if (removed.length === 0) {
      logger.info(`No authentik application belongs to '${consumer}'`);
      return;
    }
    logger.success(
      `Revoked ${removed.length} OIDC client(s) of '${consumer}': ${removed.join(', ')}`,
    );
  },
});
