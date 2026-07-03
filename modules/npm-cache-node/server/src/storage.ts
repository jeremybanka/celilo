/**
 * Tarball storage + provenance metadata.
 *
 * Layout per v2/NPM_CACHE_NODE.md Phase 1 spec:
 *
 *   <dataDir>/<scope>/<basename>/<version>.tgz       (scoped)
 *   <dataDir>/_/<basename>/<version>.tgz             (unscoped — under literal `_/`)
 *   <dataDir>/<scope-or-_>/<basename>/metadata.json  (one per package)
 *
 * metadata.json carries provenance for everything we've cached:
 * upstream origin URL, fetched-at timestamp, sha512 integrity hash.
 * Phase 2's security scan reads this to match cached versions
 * against advisory feeds.
 *
 * We don't cache packuments — those are fetched fresh from upstream
 * on every packument request so consumers see new versions as they
 * land upstream. Tarballs are immutable per `<name>@<version>` so
 * caching them is safe.
 */

import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { tarballStoragePath } from './parse-path';

export interface CachedVersion {
  /** sha-512 integrity, base64-encoded with `sha512-` prefix (npm convention). */
  integrity: string;
  /** When we first fetched (upstream) or received (local) this tarball. */
  fetched_at: string; // ISO 8601
  /**
   * Provenance category:
   *   'upstream' — fetched from a registry, re-validated against its packument.
   *   'local'    — published directly to us; authoritative, never overwritten
   *                or re-validated by an upstream fetch.
   */
  origin: 'upstream' | 'local';
  /** Where we fetched from. Absent for local-origin publishes. */
  upstream_url?: string;
  /** Size in bytes. */
  size: number;
}

export interface PackageMetadata {
  /** Package name (`@scope/name` or `name`). */
  name: string;
  /** Cached versions keyed by version string. */
  versions: Record<string, CachedVersion>;
}

export class TarballStore {
  constructor(private readonly dataDir: string) {}

  /**
   * Absolute path where a tarball for `name@version` would live.
   * (Doesn't check whether the file exists — see `has` for that.)
   */
  pathFor(name: string, version: string): string {
    return join(this.dataDir, tarballStoragePath(name, version));
  }

  /** Has this version's tarball been cached? */
  async has(name: string, version: string): Promise<boolean> {
    try {
      const s = await stat(this.pathFor(name, version));
      return s.isFile();
    } catch {
      return false;
    }
  }

  /** Read a cached tarball. Throws if not present. */
  async read(name: string, version: string): Promise<Uint8Array> {
    const bytes = await readFile(this.pathFor(name, version));
    return new Uint8Array(bytes);
  }

  /**
   * Atomically store a tarball + verify integrity.
   *
   * Atomic because we write to `<path>.tmp` first then `rename`. A
   * crash mid-write leaves a `.tmp` file that's never served (the
   * `has` check looks at the final path). A subsequent fetch finds
   * the cache empty and re-downloads cleanly.
   *
   * Integrity is verified BEFORE the rename — if the bytes we
   * received don't match the expected sha-512, we throw without
   * promoting the tmp file. Mirrors npm's own integrity behavior
   * where mismatched downloads are discarded.
   *
   * `expectedIntegrity` is optional: when the upstream packument
   * gave us a hash, we verify against it. When we're caching a
   * package upstream didn't pre-declare a hash for (unusual but
   * possible), we just compute and trust.
   */
  async store(opts: {
    name: string;
    version: string;
    bytes: Uint8Array;
    upstreamUrl: string;
    expectedIntegrity?: string;
  }): Promise<CachedVersion> {
    // Local-origin publishes are authoritative — never re-validate or
    // overwrite them with upstream bytes. (has() already short-circuits
    // this path when the tarball is on disk; this guard makes the
    // guarantee robust even if a caller reaches store() directly.)
    const prior = (await this.readMetadata(opts.name)).versions[opts.version];
    if (prior?.origin === 'local') return prior;

    const integrity = computeIntegrity(opts.bytes);
    if (opts.expectedIntegrity && opts.expectedIntegrity !== integrity) {
      throw new Error(
        `integrity mismatch for ${opts.name}@${opts.version}: expected ${opts.expectedIntegrity}, got ${integrity}`,
      );
    }
    return this.writeTarball(opts.name, opts.version, opts.bytes, {
      integrity,
      fetched_at: new Date().toISOString(),
      origin: 'upstream',
      upstream_url: opts.upstreamUrl,
      size: opts.bytes.byteLength,
    });
  }

  /**
   * Store a locally published tarball as LOCAL-ORIGIN — a category
   * distinct from cached-upstream tarballs. A locally published
   * `@celilo/cli@1.2.3` is authoritative: it is never re-validated
   * against or overwritten by an upstream fetch (see `store`).
   *
   * `declaredIntegrity` (the publisher's `dist.integrity` from the
   * publish body) is verified against the uploaded bytes at the trust
   * boundary — a mismatch means a corrupt upload and throws.
   */
  async storeLocal(opts: {
    name: string;
    version: string;
    bytes: Uint8Array;
    declaredIntegrity?: string;
  }): Promise<CachedVersion> {
    const integrity = computeIntegrity(opts.bytes);
    if (opts.declaredIntegrity && opts.declaredIntegrity !== integrity) {
      throw new Error(
        `integrity mismatch for published ${opts.name}@${opts.version}: declared ${opts.declaredIntegrity}, got ${integrity}`,
      );
    }
    return this.writeTarball(opts.name, opts.version, opts.bytes, {
      integrity,
      fetched_at: new Date().toISOString(),
      origin: 'local',
      size: opts.bytes.byteLength,
    });
  }

  /**
   * Atomic tarball write + metadata record, shared by `store` and
   * `storeLocal`. Writes `<path>.tmp` then renames — a crash mid-write
   * leaves an unserved `.tmp` (see `has`), so a retry re-writes cleanly.
   */
  private async writeTarball(
    name: string,
    version: string,
    bytes: Uint8Array,
    cached: CachedVersion,
  ): Promise<CachedVersion> {
    const finalPath = this.pathFor(name, version);
    const tmpPath = `${finalPath}.tmp`;
    await mkdir(dirname(finalPath), { recursive: true });
    await writeFile(tmpPath, bytes);
    await rename(tmpPath, finalPath);
    await this.recordMetadata(name, version, cached);
    return cached;
  }

  /**
   * Read metadata.json for a package. Returns an empty record
   * (with the given name) when the package hasn't been cached
   * before — simplifies callers that always want to merge an
   * update in.
   */
  async readMetadata(name: string): Promise<PackageMetadata> {
    const path = this.metadataPath(name);
    try {
      const raw = await readFile(path, 'utf-8');
      return JSON.parse(raw) as PackageMetadata;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === 'ENOENT') return { name, versions: {} };
      throw err;
    }
  }

  /**
   * Merge a single version's metadata into the package's
   * metadata.json. Idempotent: subsequent calls for the same
   * version overwrite the existing entry (intentional — re-fetch
   * scenarios update provenance).
   */
  async recordMetadata(
    name: string,
    version: string,
    cached: CachedVersion,
  ): Promise<void> {
    const meta = await this.readMetadata(name);
    meta.versions[version] = cached;
    const path = this.metadataPath(name);
    await mkdir(dirname(path), { recursive: true });
    // Write atomically too.
    const tmp = `${path}.tmp`;
    await writeFile(tmp, JSON.stringify(meta, null, 2));
    await rename(tmp, path);
  }

  private metadataPath(name: string): string {
    // Metadata lives in the same directory as the package's tarballs.
    // Reuse tarballStoragePath shape and swap the leaf for metadata.json.
    const tarballRelPath = tarballStoragePath(name, 'unused');
    const dir = dirname(tarballRelPath);
    return join(this.dataDir, dir, 'metadata.json');
  }
}

/**
 * Compute the sha-512 integrity hash in npm's format:
 *   "sha512-" + base64(sha512(bytes))
 * Matches what npm puts in packuments and what `bun add` verifies.
 */
export function computeIntegrity(bytes: Uint8Array): string {
  const hash = createHash('sha512').update(bytes).digest('base64');
  return `sha512-${hash}`;
}
