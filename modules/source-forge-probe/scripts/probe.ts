/**
 * on_install hook for the `source-forge-probe` e2e fixture
 * (openspec/specs/forgejo-runner/spec.md Phase A + openspec/changes/build-bus-poll-cd/proposal.md Phase 3 verification).
 *
 * Exercises the REAL source_forge capability against the deployed Forgejo —
 * the same code path real consumers use:
 *   - `issue_runner_token` (asserts a non-empty registration token comes back),
 *   - `registerRepo` (build-bus Phase 3, ISS-0140) — ONLY when the
 *     `register_repo` config is set: sets the repo's CELILO_PUBLISH_TOKEN
 *     Actions secret + branch protection, then writes the result to a marker
 *     the e2e reads. Proves the Forgejo secret + branch-protection API shapes
 *     that the unit tests can only assume.
 *
 * Hostless: like namecheap's on_install, this runs on the management/celilo
 * host, where the capability function authenticates to Forgejo's API.
 *
 * Scope/owner default to the production path (org `celilo`); override via
 * SOURCE_FORGE_PROBE_{SCOPE,OWNER,REPO,OUT} if needed.
 */
import { writeFileSync } from 'node:fs';
import { defineHook } from '@celilo/capabilities';
import type { SourceForgeProbeConfig } from '../celilo/types';

export default defineHook<SourceForgeProbeConfig, ['source_forge'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['source_forge'],
  optional: [],
  handler: async ({ config, capabilities, logger }) => {
    const gf = capabilities.source_forge;
    if (!gf) throw new Error('source_forge capability not available to probe');

    const scope = (process.env.SOURCE_FORGE_PROBE_SCOPE ?? 'org') as 'org' | 'repo';
    const owner = process.env.SOURCE_FORGE_PROBE_OWNER ?? 'celilo';
    const repo = process.env.SOURCE_FORGE_PROBE_REPO;
    const out = process.env.SOURCE_FORGE_PROBE_OUT ?? '/tmp/source-forge-token.txt';

    const { token } = await gf.issue_runner_token({
      scope,
      owner,
      repo,
      // The probe registers no runner; the name is what the forge records as the
      // owner, so it says plainly that this one belongs to the probe.
      runnerName: process.env.SOURCE_FORGE_PROBE_RUNNER_NAME ?? 'source-forge-probe',
    });
    if (!token || token.length === 0) {
      throw new Error('source_forge.issue_runner_token returned an empty token');
    }
    writeFileSync(out, token);
    logger.info(
      `source_forge issued a ${token.length}-char registration token (scope=${scope}, owner=${owner})`,
    );

    // Build-bus Phase 3: exercise registerRepo against the real Forgejo when a
    // target repo is configured. The e2e creates the repo first, then asserts
    // the secret + branch protection landed via the Forgejo API.
    if (config.register_repo) {
      const result = await gf.registerRepo({
        repo: config.register_repo,
        publishToken: config.register_token ?? 'cpt-probe-dummy-token',
      });
      writeFileSync('/tmp/source-forge-register.json', JSON.stringify(result));
      logger.info(
        `source_forge.registerRepo configured ${result.repo} (protected ${result.protectedBranch})`,
      );
    }
  },
});
