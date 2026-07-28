/**
 * Recurrence gate: no published `@celilo/*` tarball may carry an unresolved
 * `workspace:` dependency spec.
 *
 * `@celilo/cli@0.12.0` shipped with `"@celilo/capabilities": "workspace:^"` and
 * was uninstallable — the celilo .deb's postinst (`bun add @celilo/cli@<v>`)
 * died with "@celilo/capabilities@workspace:^ failed to resolve", leaving dpkg
 * in `iF` on the management server. The cause was `changeset publish`, which
 * resolves its backend via getPublishTool(): pnpm is special-cased, everything
 * else falls back to `npm publish`, and npm does not understand BUN workspaces.
 * `bun publish` rewrites them; npm shipped them verbatim.
 *
 * release.yml now publishes solely through `bun run publish`, but the failure
 * mode is invisible in CI logs — the publish "succeeds" and only breaks at
 * install time on a different machine, days later. So assert the packed
 * artifact directly: pack each publishable workspace package and read the
 * package.json bun actually emits.
 */

import { describe, expect, test } from 'bun:test';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

/** Workspace packages that get published to npm. */
const PUBLISHABLE = [
  'apps/celilo',
  'packages/capabilities',
  'packages/core',
  'packages/event-bus',
  'packages/cli-display',
];

const DEP_BUCKETS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const;

/** Pack `pkgDir` with bun and return the package.json from inside the tarball. */
function packedManifest(pkgDir: string): Record<string, unknown> {
  const abs = join(REPO_ROOT, pkgDir);
  const out = mkdtempSync(join(tmpdir(), 'packcheck-'));
  try {
    // --ignore-scripts: we want the manifest bun would publish, not a build.
    execSync(`bun pm pack --ignore-scripts --destination ${JSON.stringify(out)}`, {
      cwd: abs,
      stdio: 'pipe',
      timeout: 180_000,
    });
    const tgz = execSync(`ls ${JSON.stringify(out)}/*.tgz`, { encoding: 'utf-8' }).trim();
    const json = execSync(`tar -xzOf ${JSON.stringify(tgz)} package/package.json`, {
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
    });
    return JSON.parse(json);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

describe('published packages carry no unresolved workspace specs', () => {
  for (const pkgDir of PUBLISHABLE) {
    const manifestPath = join(REPO_ROOT, pkgDir, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const name = JSON.parse(readFileSync(manifestPath, 'utf-8')).name as string;

    test(`${name} (${pkgDir})`, () => {
      const packed = packedManifest(pkgDir);
      const offenders: string[] = [];

      for (const bucket of DEP_BUCKETS) {
        const deps = packed[bucket] as Record<string, string> | undefined;
        for (const [dep, spec] of Object.entries(deps ?? {})) {
          if (typeof spec === 'string' && spec.includes('workspace:')) {
            offenders.push(`${bucket}.${dep} = ${spec}`);
          }
        }
      }

      expect(
        offenders,
        `${name} would be published with unresolved workspace spec(s): ${offenders.join(', ')}. ` +
          'A consumer (and the .deb postinst) cannot install this. Publish via ' +
          '`bun run publish` — `changeset publish` falls back to `npm publish`, ' +
          'which does not rewrite bun workspace protocols.',
      ).toEqual([]);
    });
  }
});
