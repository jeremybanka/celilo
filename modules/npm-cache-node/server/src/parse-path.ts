/**
 * Parse an npm registry request path into a package name + optional
 * tarball filename.
 *
 * Lifted from packages/e2e/npm-registry-server/src/server.ts:53-79 —
 * we share the same protocol surface. Both scoped and unscoped names
 * are supported; bun (and the npm CLI) URL-encode the `/` in scope
 * names, so this also handles `/@celilo%2Fcli`-style paths.
 *
 *   /@celilo/cli                       → { name: '@celilo/cli' }
 *   /@celilo%2Fcli                     → { name: '@celilo/cli' }   (bun's form)
 *   /@celilo/cli/-/celilo-cli-0.1.tgz  → { name: '@celilo/cli', file: '...' }
 *   /lodash                            → { name: 'lodash' }
 *   /lodash/-/lodash-4.17.21.tgz       → { name: 'lodash', file: '...' }
 *
 * Returns null on unrecognized paths (e.g. /, /-/ping handled
 * elsewhere by the server).
 */
export function parsePath(pathname: string): { name: string; file?: string } | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const parts = decoded.replace(/^\/+/, '').split('/').filter(Boolean);
  if (parts.length === 0) return null;

  if (parts[0].startsWith('@')) {
    if (parts.length < 2) return null;
    const name = `${parts[0]}/${parts[1]}`;
    if (parts.length === 2) return { name };
    if (parts.length === 4 && parts[2] === '-') return { name, file: parts[3] };
    return null;
  }

  if (parts.length === 1) return { name: parts[0] };
  if (parts.length === 3 && parts[1] === '-') return { name: parts[0], file: parts[2] };
  return null;
}

/**
 * Compute the on-disk tarball path for a package.
 *
 * Layout (per openspec/changes/private-npm-registry/proposal.md Phase 1 spec):
 *
 *   <dataDir>/<scope>/<name>/<version>.tgz       — scoped:   <dataDir>/@celilo/cli/0.5.0.tgz
 *   <dataDir>/<unscoped>/<name>/<version>.tgz    — unscoped: <dataDir>/_/lodash/4.17.21.tgz
 *
 * Unscoped packages live under a literal `_/` so the top-level
 * directory listing is unambiguous (scopes always start with `@`).
 *
 * Version is extracted from the filename. npm filenames have the
 * shape `<basename>-<version>.tgz`, but `basename` for scoped
 * packages is just the part AFTER the scope (e.g. `@celilo/cli`
 * becomes filename `cli-0.5.0.tgz`). We pass version in directly
 * to avoid re-parsing.
 */
export function tarballStoragePath(name: string, version: string): string {
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash < 0) {
      throw new Error(`Invalid scoped name (no '/'): ${name}`);
    }
    const scope = name.slice(0, slash);
    const base = name.slice(slash + 1);
    return `${scope}/${base}/${version}.tgz`;
  }
  return `_/${name}/${version}.tgz`;
}

/**
 * Build the modern tarball filename for `name@version` — the inverse
 * of `versionFromFilename`'s modern form. Used when we synthesize a
 * local package's `dist.tarball` URL so the filename round-trips back
 * to the same version when a client fetches it:
 *   @celilo/cli @ 1.2.3 → celilo-cli-1.2.3.tgz
 *   lodash     @ 4.17.21 → lodash-4.17.21.tgz
 */
export function tarballFilename(name: string, version: string): string {
  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash < 0) throw new Error(`Invalid scoped name (no '/'): ${name}`);
    const scope = name.slice(1, slash); // drop the @
    const base = name.slice(slash + 1);
    return `${scope}-${base}-${version}.tgz`;
  }
  return `${name}-${version}.tgz`;
}

/**
 * Extract the version string from a tarball filename, given the
 * package name.
 *
 * For scoped packages there are TWO conventions in the wild:
 *   - Modern (`bun pm pack` + current `npm pack`): the scope is
 *     baked into the filename, joined by `-`. So `@celilo/cli@1.2.3`
 *     becomes `celilo-cli-1.2.3.tgz`. npmjs.com serves tarballs at
 *     `/@scope/name/-/<scope>-<name>-<version>.tgz`.
 *   - Legacy (older `npm pack` and some bespoke registries): the
 *     scope is dropped — `@celilo/cli@1.2.3` → `cli-1.2.3.tgz`.
 * For unscoped packages there's just one form:
 *     `lodash@4.17.21` → `lodash-4.17.21.tgz`.
 *
 * We try the modern (scope-prefixed) form first since it's what
 * `bun add` + the npmjs registry produce today; the legacy form is
 * a fallback so older mirrors don't surprise us.
 *
 * Naive `lastIndexOf('-')` gets prereleases wrong (returns
 * `alpha.0` instead of `1.2.3-alpha.0`). The right approach is to
 * strip the known package-prefix.
 *
 * Returns null if the filename doesn't match either expected shape.
 */
export function versionFromFilename(filename: string, name: string): string | null {
  if (!filename.endsWith('.tgz')) return null;
  const stem = filename.slice(0, -4); // strip .tgz

  if (name.startsWith('@')) {
    const slash = name.indexOf('/');
    if (slash < 0) return null;
    const scope = name.slice(1, slash); // drop the @
    const basename = name.slice(slash + 1);

    // Modern: <scope-no-@>-<basename>-<version>.tgz
    const modernPrefix = `${scope}-${basename}-`;
    if (stem.startsWith(modernPrefix)) return stem.slice(modernPrefix.length);

    // Legacy: <basename>-<version>.tgz
    const legacyPrefix = `${basename}-`;
    if (stem.startsWith(legacyPrefix)) return stem.slice(legacyPrefix.length);

    return null;
  }

  // Unscoped
  const prefix = `${name}-`;
  if (!stem.startsWith(prefix)) return null;
  return stem.slice(prefix.length);
}
