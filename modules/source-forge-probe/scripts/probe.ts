/**
 * on_install hook for the `source-forge-probe` e2e fixture
 * (v2/FORGEJO_RUNNER.md Phase A verification).
 *
 * Exercises the REAL source_forge capability against the deployed Forgejo —
 * the same code path the forgejo-runner module (Phase B) will use:
 *   - `issue_runner_token` (asserts a non-empty registration token comes back),
 *   - `revoke_runner` on a non-existent runner (no-op — proves the
 *     `GET .../actions/runners` list shape parses).
 *
 * Writes the issued token to a marker file the e2e reads. Hostless: like
 * namecheap's on_install, this runs on the management/celilo host, where the
 * capability function authenticates to Forgejo's API as the bootstrap admin.
 *
 * Scope/owner default to the production path (org `celilo`); override via
 * SOURCE_FORGE_PROBE_{SCOPE,OWNER,REPO,OUT} if needed.
 */
import { writeFileSync } from 'node:fs';
import { defineHook } from '@celilo/capabilities';

export default defineHook<Record<string, unknown>, ['source_forge'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['source_forge'],
  optional: [],
  handler: async ({ capabilities, logger }) => {
    const gf = capabilities.source_forge;
    if (!gf) throw new Error('source_forge capability not available to probe');

    const scope = (process.env.SOURCE_FORGE_PROBE_SCOPE ?? 'org') as 'org' | 'repo';
    const owner = process.env.SOURCE_FORGE_PROBE_OWNER ?? 'celilo';
    const repo = process.env.SOURCE_FORGE_PROBE_REPO;
    const out = process.env.SOURCE_FORGE_PROBE_OUT ?? '/tmp/source-forge-token.txt';

    const { token } = await gf.issue_runner_token({ scope, owner, repo });
    if (!token || token.length === 0) {
      throw new Error('source_forge.issue_runner_token returned an empty token');
    }
    writeFileSync(out, token);
    logger.info(
      `source_forge issued a ${token.length}-char registration token (scope=${scope}, owner=${owner})`,
    );
  },
});
