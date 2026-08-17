/**
 * external_web via a cPanel/SSH account.
 *
 * OFF-FLEET by construction: this publishes files to a host celilo does not
 * govern. It obtains no certificate, registers no DNS, opens no firewall port,
 * and reverse-proxies nothing — the host already owns all of that. See
 * `external-web.ts` in @celilo/capabilities for the contract.
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defineCapabilityFunction,
  execRunner,
  remoteExec,
  shellEscape,
  streamRestore,
  validatePublishExternalSiteRequest,
} from '@celilo/capabilities';
import type {
  ExternalWebCapability,
  Fetcher,
  HookLogger,
  PublishExternalSiteResult,
  RemoteTarget,
  Runner,
} from '@celilo/capabilities';
import type { GenericCpanelHostingProviderConfig } from '../celilo/types';
import {
  assertSubfolderRoute,
  buildTarCommand,
  extractScript,
  parseSecretMap,
  resolveAccount,
  resolveDocroot,
  spaFallbackHtaccess,
  verifyRouteServes,
} from './cpanel-core';
import { type Publication, parsePublications, upsertPublication } from './publications';

interface CpanelSecrets {
  accounts: string;
  bootstrap_passwords: string;
  [key: string]: string;
}

export interface CreateExternalWebDeps {
  /** hostname → `user@host:port`, from the `accounts` secret map. */
  accounts: Record<string, string>;
  /** hostname → absolute docroot, from module config. */
  docrootOverrides: Record<string, string>;
  runner: Runner;
  fetchImpl: Fetcher;
  logger: HookLogger;
  /** Directory for the staged tarball; injectable so tests don't touch /tmp. */
  stagingDir: string;
  /**
   * The module CALLING this capability. Stamped onto every publication so the
   * removal hook knows which directory on someone else's host to reclaim
   * (openspec/changes/consumer-removal-cleanup, D2).
   */
  consumerModuleId: string;
  /** What this provider has already published; from its own module config. */
  publications: Publication[];
  /** Persist the ledger. Injectable so tests do not shell out to celilo. */
  writePublications?: (publications: Publication[]) => void;
}

/**
 * Persist the ledger into this module's own config.
 *
 * The literal module id and key are inline on purpose — the integration test
 * that proves a module only writes keys its manifest declares reads this shape
 * out of the source and cannot follow an indirection.
 */
function realWritePublications(publications: Publication[]): void {
  execFileSync('celilo', [
    'module',
    'config',
    'set',
    'generic-cpanel-hosting-provider',
    'publications',
    JSON.stringify(publications),
  ]);
}

function countFiles(dir: string): number {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    count += entry.isDirectory() ? countFiles(join(dir, entry.name)) : 1;
  }
  return count;
}

function run(target: RemoteTarget, cmd: string, runner: Runner) {
  return remoteExec(target, cmd, { timeoutMs: 30_000 }, runner);
}

export function createCpanelExternalWeb(deps: CreateExternalWebDeps): ExternalWebCapability {
  const {
    accounts,
    docrootOverrides,
    runner,
    fetchImpl,
    logger,
    stagingDir,
    consumerModuleId,
    writePublications = realWritePublications,
  } = deps;
  // Maintained in memory for the life of the capability object, which the loader
  // rebuilds on every hook run — so N publishes in one run accumulate rather
  // than each overwriting the last from a stale snapshot.
  let publications = deps.publications;

  return {
    async publishStaticSite(request): Promise<PublishExternalSiteResult> {
      const { path, sourceDir, hostname, spaFallback } = request;

      // Defense in depth: the capability-level validator rejects "/" too, but
      // the guardrail that keeps a publish off the host's own site belongs in
      // the thing that does the writing.
      assertSubfolderRoute(path);
      const validation = validatePublishExternalSiteRequest(request);
      if (!validation.valid) {
        throw new Error(`Invalid publishStaticSite request: ${validation.errors.join(', ')}`);
      }
      if (!hostname) {
        throw new Error(
          'external_web requires an explicit hostname: it publishes under a domain the ' +
            'HOST already serves, so there is no default to fall back to.',
        );
      }

      // Unknown hostname throws MissingProviderInputError → the framework runs
      // our add_account interview and retries this call.
      const target = resolveAccount(hostname, accounts);
      const docroot = resolveDocroot(target, hostname, docrootOverrides, (t, cmd) =>
        run(t, cmd, runner),
      );
      const destination = `${docroot}${path}`;
      logger.info(`Publishing ${sourceDir} → ${target.user}@${target.ipv4_address}:${destination}`);

      const tarPath = join(stagingDir, `celilo-external-web-${process.pid}.tar`);
      try {
        const tarred = runner(buildTarCommand(sourceDir, tarPath), { timeoutMs: 120_000 });
        if (!tarred.ok) {
          throw new Error(`Failed to package ${sourceDir}: ${tarred.stderr || 'tar failed'}`);
        }

        const uploaded = streamRestore(target, tarPath, extractScript(destination), runner, {
          timeoutMs: 120_000,
        });
        if (!uploaded.ok) {
          throw new Error(
            `Upload to ${target.user}@${target.ipv4_address}:${destination} failed: ` +
              `${uploaded.stderr || 'tar/ssh failed'}`,
          );
        }
      } finally {
        rmSync(tarPath, { force: true });
      }

      if (spaFallback) {
        // Written AFTER the extract so a re-publish can't have the tarball
        // overwrite it, and idempotent: the same bytes every time.
        const htaccess = `${destination}/.htaccess`;
        const written = remoteExec(
          target,
          `cat > ${shellEscape(htaccess)}`,
          { input: spaFallbackHtaccess(path), timeoutMs: 30_000 },
          runner,
        );
        if (!written.ok) {
          throw new Error(`Failed to write SPA fallback ${htaccess}: ${written.stderr}`);
        }
        logger.info(`Wrote route-scoped SPA fallback at ${htaccess}`);
      }

      // Authoritative: never report a publish that didn't reach clients.
      await verifyRouteServes({ fetchImpl, hostname, path });

      // Recorded only once the publish has actually served (above). A ledger
      // entry for a directory that was never written would send the removal hook
      // deleting something it does not own on a host celilo does not govern.
      publications = upsertPublication(publications, {
        module_id: consumerModuleId,
        hostname,
        path,
        destination,
      });
      writePublications(publications);

      const filesUploaded = countFiles(sourceDir);
      logger.success(`Published ${filesUploaded} files to https://${hostname}${path}/`);
      return { success: true, path, filesUploaded };
    },
  };
}

export default defineCapabilityFunction<
  'external_web',
  GenericCpanelHostingProviderConfig,
  CpanelSecrets
>({
  capability: 'external_web',
  handler: ({ config, secrets, logger, consumerModuleId }) =>
    createCpanelExternalWeb({
      accounts: parseSecretMap(secrets.accounts),
      docrootOverrides: (config.docroot_overrides ?? {}) as Record<string, string>,
      consumerModuleId,
      publications: parsePublications(config.publications),
      runner: execRunner,
      fetchImpl: fetch,
      logger,
      stagingDir: tmpdir(),
    }),
});
