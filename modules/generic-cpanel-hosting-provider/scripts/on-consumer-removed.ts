/**
 * generic-cpanel-hosting-provider `on_consumer_removed` hook
 * (openspec/changes/consumer-removal-cleanup).
 *
 * A module that published a site to a cPanel host through `external_web` is being
 * removed. Delete the directory it was published into, and drop the ledger entry.
 *
 * This provider is the one case where the state does not live on the fleet at
 * all: the files sit in a docroot on a host celilo does not govern, and no
 * terraform destroy will ever touch them. Removing the consumer without this
 * leaves its site up, under someone else's domain, indefinitely.
 *
 * The document root itself is never touched — only `<docroot><path>`, and `path`
 * can never be `/` (`assertSubfolderRoute` refuses it at publish time). That is
 * what keeps this from deleting the host's own site.
 */

import { execFileSync } from 'node:child_process';
import { defineHook, execRunner, remoteExec, shellEscape } from '@celilo/capabilities';
import type { GenericCpanelHostingProviderConfig } from '../celilo/types';
import { assertSubfolderRoute, parseSecretMap, resolveAccount } from './cpanel-core';
import { parsePublications, publicationsOf, withoutConsumer } from './publications';

export default defineHook<GenericCpanelHostingProviderConfig, [], [], 'on_consumer_removed'>({
  hook: 'on_consumer_removed',
  requires: [],
  optional: [],
  handler: async (ctx) => {
    const { config, secrets, logger } = ctx;
    // `consumer` is the contract input the framework injects (contracts/v1.ts).
    const consumer = (ctx.consumer as string) ?? '';
    if (!consumer) {
      throw new Error('on_consumer_removed: no consumer given');
    }

    const publications = parsePublications(config.publications);
    const departing = publicationsOf(publications, consumer);
    if (departing.length === 0) {
      logger.info(`Nothing published for '${consumer}'`);
      return;
    }

    const accounts = parseSecretMap(secrets.accounts);

    for (const publication of departing) {
      // Re-checked here, not trusted from the ledger: this is the line between
      // removing a route and removing the host's whole site.
      assertSubfolderRoute(publication.path);
      const target = resolveAccount(publication.hostname, accounts);
      const removed = remoteExec(
        target,
        `rm -rf ${shellEscape(publication.destination)}`,
        { timeoutMs: 60_000 },
        execRunner,
      );
      if (!removed.ok) {
        throw new Error(
          `Could not remove ${target.user}@${target.ipv4_address}:${publication.destination}: ${removed.stderr || removed.stdout}. https://${publication.hostname}${publication.path}/ is still being served for the removed module '${consumer}'.`,
        );
      }
      logger.info(`Removed https://${publication.hostname}${publication.path}/`);
    }

    // The ledger last: an entry that outlives a failed delete is what tells the
    // next run there is still something to reclaim.
    execFileSync('celilo', [
      'module',
      'config',
      'set',
      'generic-cpanel-hosting-provider',
      'publications',
      JSON.stringify(withoutConsumer(publications, consumer)),
    ]);

    logger.success(`Reclaimed ${departing.length} published site(s) of '${consumer}'`);
  },
});
