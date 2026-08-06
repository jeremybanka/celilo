/**
 * npm-cache-node — Phase 1 entrypoint.
 *
 * Routes:
 *   GET /-/ping                          → 200 (health probe)
 *   GET /<scope>/<name>                  → packument JSON (proxied from upstream, dist URLs rewritten)
 *   GET /<name>                          → packument (unscoped)
 *   GET /<scope>/<name>/-/<filename>     → tarball bytes (cached on first request)
 *   GET /<name>/-/<filename>             → tarball (unscoped)
 *
 * Anything else returns 404.
 *
 * Environment:
 *   DATA_DIR              — where tarballs + metadata live (default /var/lib/npm-cache)
 *   PORT                  — HTTP port (default 3000)
 *   UPSTREAM_REGISTRY     — upstream URL (default https://registry.npmjs.org)
 *   SELF_BASE_URL         — base URL clients use to reach US — used to rewrite
 *                           the packument's tarball URLs. Default
 *                           http://localhost:<PORT>; production sets this to
 *                           https://npm.<fqdn> so dist URLs in the served
 *                           packument resolve back to this cache.
 */

import { PublishAuth } from './auth';
import { buildLocalPackument, mergeLocalOverUpstream } from './local-packument';
import { parsePath, tarballStoragePath, versionFromFilename } from './parse-path';
import { PublishBodyError, parsePublishBody } from './publish-body';
import { TarballStore } from './storage';
import {
  RealUpstream,
  type UpstreamClient,
  UpstreamNotFoundError,
  UpstreamUnavailableError,
  expectedIntegrity,
  originalTarballUrl,
  rewritePackumentTarballUrls,
} from './upstream';

export interface ServerDeps {
  dataDir: string;
  port: number;
  upstreamUrl: string;
  selfBaseUrl: string;
  /** Injectable for tests; defaults to real fetch via RealUpstream. */
  upstream?: UpstreamClient;
  /**
   * Newline-separated raw publish tokens (PUBLISH_TOKENS format). Gates PUT.
   * Empty/absent → publish is fail-closed (every write 401s).
   */
  publishTokens?: string;
  /** Quiet console output during tests. */
  log?: (msg: string) => void;
}

export function startServer(deps: ServerDeps): ReturnType<typeof Bun.serve> {
  const store = new TarballStore(deps.dataDir);
  const upstream = deps.upstream ?? new RealUpstream({ upstreamUrl: deps.upstreamUrl });
  const auth = new PublishAuth(deps.publishTokens);
  const log = deps.log ?? ((m) => console.log(m));

  log(
    `[npm-cache] starting on :${deps.port} (data=${deps.dataDir}, upstream=${deps.upstreamUrl}, self=${deps.selfBaseUrl}, publish=${auth.hasTokens() ? 'token-gated' : 'disabled (PUT always 401)'})`,
  );

  return Bun.serve({
    port: deps.port,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);

      // Health
      if (url.pathname === '/-/ping') {
        return new Response('pong', { status: 200, headers: { 'content-type': 'text/plain' } });
      }
      if (url.pathname === '/' || url.pathname === '') {
        return new Response('npm-cache-node\n', {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }

      // npm protocol
      const parsed = parsePath(url.pathname);
      if (!parsed) {
        return new Response('not found', { status: 404 });
      }

      // Publish (npm publish PUTs the packument+tarball to /<pkg>).
      if (req.method === 'PUT') {
        if (!auth.authorize(req.headers.get('Authorization'))) {
          return jsonError(
            401,
            'unauthorized',
            'publish requires a valid token in the Authorization header',
          );
        }
        if (parsed.file) {
          return new Response('not found', { status: 404 });
        }
        return handlePublish({ name: parsed.name, req, store, log });
      }

      // Tarball request
      if (parsed.file) {
        return handleTarballRequest({
          name: parsed.name,
          filename: parsed.file,
          store,
          upstream,
          log,
        });
      }

      // Packument request
      return handlePackumentRequest({
        name: parsed.name,
        store,
        upstream,
        selfBaseUrl: deps.selfBaseUrl,
        upstreamUrl: deps.upstreamUrl,
        log,
      });
    },
  });
}

async function handlePackumentRequest(opts: {
  name: string;
  store: TarballStore;
  upstream: UpstreamClient;
  selfBaseUrl: string;
  upstreamUrl: string;
  log: (msg: string) => void;
}): Promise<Response> {
  const { name, store, upstream, selfBaseUrl, upstreamUrl, log } = opts;

  const local = await store.readLocalVersions(name);
  const hasLocal = Object.keys(local.versions).length > 0;

  // Fetch upstream. When we have local versions we tolerate upstream
  // being absent (404) or unreachable (network error) — a local-only
  // package must still resolve — but for unknown packages we preserve
  // the existing pass-through error semantics (404 / 502).
  let upstreamPackument: unknown = null;
  try {
    upstreamPackument = await upstream.fetchPackument(name);
  } catch (err) {
    if (err instanceof UpstreamNotFoundError) {
      if (!hasLocal) {
        return jsonResponse(404, { error: 'Not found' });
      }
      // local-only — fall through and serve just the local packument.
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      if (!hasLocal) {
        log(`[npm-cache] packument ${name} upstream failed: ${msg}`);
        return jsonResponse(502, { error: 'upstream unavailable', detail: msg });
      }
      log(`[npm-cache] packument ${name} upstream unavailable (${msg}) — serving local only`);
    }
  }

  if (!hasLocal) {
    // Unknown locally: existing behavior — rewrite upstream dist URLs
    // so clients fetch (and we cache) tarballs through us.
    const rewritten = rewritePackumentTarballUrls(upstreamPackument, selfBaseUrl, upstreamUrl);
    log(`[npm-cache] packument ${name} → upstream (rewritten dist URLs)`);
    return jsonResponse(200, rewritten);
  }

  if (upstreamPackument) {
    // Hybrid: merge local OVER upstream (local wins on version + tag
    // collisions). Rewrite upstream tarball URLs first so its versions
    // are still fetchable through us.
    const rewritten = rewritePackumentTarballUrls(upstreamPackument, selfBaseUrl, upstreamUrl);
    const merged = mergeLocalOverUpstream(name, rewritten, local, selfBaseUrl);
    log(`[npm-cache] packument ${name} → hybrid (local over upstream)`);
    return jsonResponse(200, merged);
  }

  // Local-only.
  log(`[npm-cache] packument ${name} → local-only`);
  return jsonResponse(200, buildLocalPackument(name, local, selfBaseUrl));
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function handlePublish(opts: {
  name: string;
  req: Request;
  store: TarballStore;
  log: (msg: string) => void;
}): Promise<Response> {
  const { name, req, store, log } = opts;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError(400, 'invalid_json', 'publish body is not valid JSON');
  }

  let parsed: ReturnType<typeof parsePublishBody>;
  try {
    parsed = parsePublishBody(name, body);
  } catch (err) {
    if (err instanceof PublishBodyError) {
      return jsonError(400, 'invalid_publish', err.message);
    }
    throw err;
  }

  try {
    await store.storeLocal({
      name,
      version: parsed.version,
      bytes: parsed.tarball,
      declaredIntegrity: parsed.declaredIntegrity,
      manifest: parsed.manifest,
      distTags: parsed.distTags,
    });
  } catch (err) {
    // Declared-integrity mismatch = corrupt upload.
    const msg = err instanceof Error ? err.message : String(err);
    log(`[npm-cache] publish ${name}@${parsed.version} rejected: ${msg}`);
    return jsonError(400, 'integrity_mismatch', msg);
  }

  log(
    `[npm-cache] publish ${name}@${parsed.version} → stored LOCAL (${parsed.tarball.byteLength} bytes)`,
  );
  return new Response(JSON.stringify({ ok: true, id: `${name}@${parsed.version}` }), {
    status: 201,
    headers: { 'content-type': 'application/json' },
  });
}

function jsonError(status: number, error: string, detail: string): Response {
  return new Response(JSON.stringify({ error, detail }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function handleTarballRequest(opts: {
  name: string;
  filename: string;
  store: TarballStore;
  upstream: UpstreamClient;
  log: (msg: string) => void;
}): Promise<Response> {
  const { name, filename, store, upstream, log } = opts;
  const version = versionFromFilename(filename, name);
  if (!version) {
    return new Response('Invalid tarball filename', { status: 400 });
  }

  // 1. Serve from cache if we have it.
  if (await store.has(name, version)) {
    const bytes = await store.read(name, version);
    log(`[npm-cache] tarball ${name}@${version} → HIT (${bytes.byteLength} bytes)`);
    return new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
    });
  }

  // 2. Fetch upstream, store, serve. We need the upstream URL —
  //    fetch the packument first to look up the canonical URL +
  //    expected integrity hash. (We could be cleverer and
  //    construct the URL from convention, but registries don't
  //    guarantee that; the packument's `dist.tarball` is
  //    authoritative.)
  let packument: unknown;
  try {
    packument = await upstream.fetchPackument(name);
  } catch (err) {
    if (err instanceof UpstreamNotFoundError) {
      return new Response('not found', { status: 404 });
    }
    const msg = err instanceof Error ? err.message : String(err);
    log(`[npm-cache] tarball ${name}@${version} MISS but packument fetch failed: ${msg}`);
    return new Response('upstream unavailable', { status: 502 });
  }

  const tarballUrl = originalTarballUrl(packument, version);
  if (!tarballUrl) {
    log(`[npm-cache] tarball ${name}@${version} not in packument`);
    return new Response('version not found', { status: 404 });
  }
  const expectInt = expectedIntegrity(packument, version);

  let bytes: Uint8Array;
  try {
    bytes = await upstream.fetchTarball(tarballUrl);
  } catch (err) {
    if (err instanceof UpstreamNotFoundError) {
      return new Response('not found', { status: 404 });
    }
    const msg = err instanceof Error ? err.message : String(err);
    log(`[npm-cache] tarball ${name}@${version} upstream fetch failed: ${msg}`);
    return new Response('upstream unavailable', { status: 502 });
  }

  try {
    await store.store({
      name,
      version,
      bytes,
      upstreamUrl: tarballUrl,
      expectedIntegrity: expectInt ?? undefined,
    });
  } catch (err) {
    // Integrity mismatch is loud — refuse to serve corrupted bytes.
    const msg = err instanceof Error ? err.message : String(err);
    log(`[npm-cache] tarball ${name}@${version} integrity FAIL: ${msg}`);
    return new Response(JSON.stringify({ error: 'integrity_mismatch', detail: msg }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }

  log(`[npm-cache] tarball ${name}@${version} → MISS, cached (${bytes.byteLength} bytes)`);
  // Reference unused imports for the linter — they're useful re-exports
  // for the test surface but tree-shaken from the actual binary.
  void tarballStoragePath;
  void UpstreamUnavailableError;
  return new Response(bytes, {
    status: 200,
    headers: { 'content-type': 'application/octet-stream' },
  });
}

if (import.meta.main) {
  const dataDir = process.env.DATA_DIR ?? '/var/lib/npm-cache';
  const port = Number(process.env.PORT ?? 3000);
  const upstreamUrl = process.env.UPSTREAM_REGISTRY ?? 'https://registry.npmjs.org';
  const selfBaseUrl = process.env.SELF_BASE_URL ?? `http://localhost:${port}`;
  const publishTokens = process.env.PUBLISH_TOKENS ?? '';
  startServer({ dataDir, port, upstreamUrl, selfBaseUrl, publishTokens });
}
