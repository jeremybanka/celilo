/**
 * Upstream fetcher.
 *
 * Two kinds of upstream fetches:
 *   - Packument (JSON metadata) — `fetchPackument`
 *   - Tarball (binary) — `fetchTarball`
 *
 * Both go through a single configurable `upstreamUrl` (defaults to
 * npmjs.com). The cache server passes that in at construction time;
 * Phase 5 will let us swap it for another celilo cache node (peer
 * chaining), at which point fetch semantics stay identical.
 *
 * No retry, no caching at this layer — the cache server above
 * decides what to keep. We just shuttle bytes.
 */

export class UpstreamUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamUnavailableError';
  }
}

export class UpstreamNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpstreamNotFoundError';
  }
}

export interface UpstreamClient {
  /** Returns the raw packument JSON bytes. Throws on 4xx/5xx. */
  fetchPackument(name: string): Promise<unknown>;
  /** Returns the tarball bytes. Throws on 4xx/5xx. */
  fetchTarball(tarballUrl: string): Promise<Uint8Array>;
}

export interface RealUpstreamOptions {
  upstreamUrl: string;
  /** Optional fetch override — tests pass a mock here. */
  fetchImpl?: typeof fetch;
}

export class RealUpstream implements UpstreamClient {
  constructor(private readonly opts: RealUpstreamOptions) {}

  async fetchPackument(name: string): Promise<unknown> {
    const url = `${this.opts.upstreamUrl.replace(/\/$/, '')}/${encodeURIComponent(name)}`;
    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(url, {
        headers: {
          // npm's packument format. Without this header some
          // registries return the larger "fully-hydrated" packument
          // which includes README content per version — wastes
          // bytes for our use case.
          accept:
            'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*',
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new UpstreamUnavailableError(
        `Failed to reach upstream ${this.opts.upstreamUrl} for packument ${name}: ${msg}`,
      );
    }
    if (res.status === 404) {
      throw new UpstreamNotFoundError(`Package ${name} not found upstream`);
    }
    if (!res.ok) {
      throw new UpstreamUnavailableError(
        `Upstream returned HTTP ${res.status} for packument ${name}`,
      );
    }
    return res.json();
  }

  async fetchTarball(tarballUrl: string): Promise<Uint8Array> {
    const f = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await f(tarballUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new UpstreamUnavailableError(
        `Failed to reach upstream for tarball ${tarballUrl}: ${msg}`,
      );
    }
    if (res.status === 404) {
      throw new UpstreamNotFoundError(`Tarball not found upstream: ${tarballUrl}`);
    }
    if (!res.ok) {
      throw new UpstreamUnavailableError(
        `Upstream returned HTTP ${res.status} for tarball ${tarballUrl}`,
      );
    }
    return new Uint8Array(await res.arrayBuffer());
  }
}

/**
 * Rewrite a packument's tarball dist URLs to point at this cache
 * instead of upstream. Clients then fetch tarballs from us; we
 * store them on first request and serve from disk thereafter.
 *
 * Input is the JSON object from `fetchPackument`. We mutate-in-
 * place the `versions[*].dist.tarball` URLs, swapping the
 * upstream host with our own. Other dist fields (integrity,
 * shasum) pass through unchanged — we'll verify integrity against
 * those when caching.
 */
export function rewritePackumentTarballUrls(
  packument: unknown,
  ourBaseUrl: string,
  upstreamBaseUrl: string,
): unknown {
  if (!packument || typeof packument !== 'object') return packument;
  // Clone before mutating. The packument object can be shared
  // across callers (e.g. cached by the upstream client, or the
  // same reference re-used by a mock); mutating in place can
  // poison subsequent lookups — notably `originalTarballUrl` for
  // tarball requests, which needs the upstream URL and would get
  // the rewritten URL instead.
  const cloned = structuredClone(packument) as Record<string, unknown>;
  const versions = cloned.versions;
  if (!versions || typeof versions !== 'object') return cloned;

  const upstreamPrefix = upstreamBaseUrl.replace(/\/$/, '');
  const ourPrefix = ourBaseUrl.replace(/\/$/, '');

  for (const v of Object.values(versions as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const versionObj = v as Record<string, unknown>;
    const dist = versionObj.dist;
    if (!dist || typeof dist !== 'object') continue;
    const distObj = dist as Record<string, unknown>;
    const tarball = distObj.tarball;
    if (typeof tarball !== 'string') continue;
    // Replace only the host+scheme prefix, preserving the rest of the
    // path. registry.npmjs.org puts tarballs at
    //   https://registry.npmjs.org/@celilo/cli/-/cli-0.5.0.tgz
    // so swapping the prefix leaves the path intact and our server
    // sees a request for /@celilo/cli/-/cli-0.5.0.tgz — exactly what
    // its route table expects.
    if (tarball.startsWith(upstreamPrefix)) {
      distObj.tarball = `${ourPrefix}${tarball.slice(upstreamPrefix.length)}`;
    }
  }

  return cloned;
}

/**
 * Extract the upstream tarball URL for a specific version from a
 * packument. Used when a client requests a tarball — we look up
 * the version's `dist.tarball` to know where to fetch from
 * upstream. Returns the ORIGINAL upstream URL, not the rewritten
 * one (we cache packuments-as-rewritten for clients but need the
 * upstream URL for our own fetch).
 *
 * Returns null if the version isn't in the packument. Caller
 * should then 404.
 */
export function originalTarballUrl(
  packument: unknown,
  version: string,
): string | null {
  if (!packument || typeof packument !== 'object') return null;
  const versions = (packument as Record<string, unknown>).versions;
  if (!versions || typeof versions !== 'object') return null;
  const versionObj = (versions as Record<string, unknown>)[version];
  if (!versionObj || typeof versionObj !== 'object') return null;
  const dist = (versionObj as Record<string, unknown>).dist;
  if (!dist || typeof dist !== 'object') return null;
  const tarball = (dist as Record<string, unknown>).tarball;
  return typeof tarball === 'string' ? tarball : null;
}

/**
 * Extract the expected sha-512 integrity for a specific version
 * from a packument. Used when caching a tarball — we verify the
 * downloaded bytes match. Returns null if upstream didn't include
 * integrity (very old packages, or packages re-published without
 * integrity).
 */
export function expectedIntegrity(
  packument: unknown,
  version: string,
): string | null {
  if (!packument || typeof packument !== 'object') return null;
  const versions = (packument as Record<string, unknown>).versions;
  if (!versions || typeof versions !== 'object') return null;
  const versionObj = (versions as Record<string, unknown>)[version];
  if (!versionObj || typeof versionObj !== 'object') return null;
  const dist = (versionObj as Record<string, unknown>).dist;
  if (!dist || typeof dist !== 'object') return null;
  const integrity = (dist as Record<string, unknown>).integrity;
  return typeof integrity === 'string' ? integrity : null;
}
