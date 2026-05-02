/**
 * Bundle helper for the @celilo/registry-server source.
 *
 * Why this exists: Dockerfile.registry COPYs from a `registry-server/`
 * directory in its build context. When cele2e runs from inside the
 * monorepo, that path is found via `..` (= packages/registry-server).
 * When cele2e is npm-installed at lunacycle/node_modules/@celilo/e2e,
 * `..` resolves to node_modules/@celilo/ which has no sibling
 * registry-server — the build fails with "registry-server: not found".
 *
 * Fix: always bundle a copy of registry-server INSIDE the e2e package
 * (at <pkgDir>/registry-server). The build context is the package dir
 * itself, so the COPY succeeds whether we're in the monorepo (where
 * the bundle is regenerated from the sibling source on every build)
 * or installed from npm (where the bundle is shipped in the tarball).
 *
 * The bundled directory is .gitignored — it's a build artifact, not
 * canonical source. The canonical source remains packages/registry-server.
 */

import { cpSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Ensure <pkgDir>/registry-server/ contains a fresh copy of the
 * upstream packages/registry-server source files Dockerfile.registry
 * needs (package.json, tsconfig.json, src/).
 *
 * - In the monorepo (sibling `packages/registry-server` exists), wipe
 *   the bundle and recopy from the sibling. Cheap and idempotent.
 * - When npm-installed (no sibling), the bundle is expected to already
 *   be in place from publish-time. If it isn't, throw — the package was
 *   published incorrectly.
 */
export function ensureRegistryServerBundle(pkgDir: string): void {
  const bundle = join(pkgDir, 'registry-server');
  const upstream = join(pkgDir, '..', 'registry-server');

  if (!existsSync(upstream)) {
    if (!existsSync(bundle)) {
      throw new Error(
        `cele2e: ${bundle} is missing and ../registry-server doesn't exist either.\n` +
          'The @celilo/e2e package was published without its registry-server bundle. ' +
          'Re-publish from infra/scripts/publish.ts so the bundle is recreated.',
      );
    }
    return; // npm-installed; bundle ships in tarball
  }

  // Monorepo: wipe + copy the canonical source so the bundle is always
  // fresh. We only need three things — package.json, tsconfig.json, src/.
  rmSync(bundle, { recursive: true, force: true });
  cpSync(join(upstream, 'package.json'), join(bundle, 'package.json'));
  cpSync(join(upstream, 'tsconfig.json'), join(bundle, 'tsconfig.json'));
  cpSync(join(upstream, 'src'), join(bundle, 'src'), { recursive: true });
}
