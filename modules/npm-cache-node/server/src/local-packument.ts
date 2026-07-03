/**
 * Build and merge packuments for locally-published packages.
 *
 * Phase 3.1 — "serve local before upstream". A package can be:
 *   - local-only  → serve a packument built purely from local versions.
 *   - hybrid      → merge local versions OVER the upstream packument,
 *                   local winning on any version/tag collision.
 *   - unknown     → no local versions; caller falls back to upstream
 *                   (handled by the server, not here).
 *
 * Local versions' `dist.tarball` is rewritten to point back at this
 * cache so `bun add` fetches the tarball from us (where it lives on
 * disk), not from wherever the publisher's manifest happened to point.
 */

import { tarballFilename } from './parse-path';

export interface LocalVersions {
  /** Local version manifests keyed by version string. */
  versions: Record<string, Record<string, unknown>>;
  /** Local dist-tags, e.g. `{ latest: "1.2.3" }`. */
  distTags: Record<string, string>;
}

/**
 * Build a packument from local-origin versions alone. Each version's
 * `dist.tarball` is pointed at `<selfBaseUrl>/<name>/-/<filename>` so
 * the tarball route on this server serves the local copy.
 */
export function buildLocalPackument(
  name: string,
  local: LocalVersions,
  selfBaseUrl: string,
): Record<string, unknown> {
  const self = selfBaseUrl.replace(/\/$/, '');
  const versions: Record<string, unknown> = {};
  for (const [version, manifest] of Object.entries(local.versions)) {
    versions[version] = withSelfTarball(name, version, manifest, self);
  }
  return {
    name,
    'dist-tags': { ...local.distTags },
    versions,
  };
}

/**
 * Merge local versions over an (already tarball-rewritten) upstream
 * packument. Local wins: its versions replace any upstream entry of
 * the same version, and its dist-tags override upstream's. Upstream
 * versions/tags with no local counterpart are preserved.
 */
export function mergeLocalOverUpstream(
  name: string,
  upstream: unknown,
  local: LocalVersions,
  selfBaseUrl: string,
): Record<string, unknown> {
  const localPack = buildLocalPackument(name, local, selfBaseUrl);
  if (!upstream || typeof upstream !== 'object') return localPack;

  const merged = structuredClone(upstream) as Record<string, unknown>;
  const upstreamVersions =
    merged.versions && typeof merged.versions === 'object'
      ? (merged.versions as Record<string, unknown>)
      : {};
  const upstreamTags =
    merged['dist-tags'] && typeof merged['dist-tags'] === 'object'
      ? (merged['dist-tags'] as Record<string, unknown>)
      : {};

  merged.versions = {
    ...upstreamVersions,
    ...(localPack.versions as Record<string, unknown>),
  };
  merged['dist-tags'] = { ...upstreamTags, ...local.distTags };
  return merged;
}

/**
 * Return a copy of a version manifest with `dist.tarball` rewritten to
 * this cache. Preserves the rest of `dist` (integrity, shasum, etc.).
 */
function withSelfTarball(
  name: string,
  version: string,
  manifest: Record<string, unknown>,
  self: string,
): Record<string, unknown> {
  const dist =
    manifest.dist && typeof manifest.dist === 'object'
      ? (manifest.dist as Record<string, unknown>)
      : {};
  return {
    ...manifest,
    dist: {
      ...dist,
      tarball: `${self}/${name}/-/${tarballFilename(name, version)}`,
    },
  };
}
