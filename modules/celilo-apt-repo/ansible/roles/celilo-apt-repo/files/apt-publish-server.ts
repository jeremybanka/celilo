// @ts-nocheck — this file is copied to the apt-repo target host by
// Ansible and run there by Bun. It is intentionally not part of the
// workspace's tsconfig (Bun's runtime types resolve fine at run
// time; editor diagnostics from the workspace's tsconfig are noise
// for a standalone deployment artifact).
/**
 * apt-publish-server.ts — runs on the celilo-apt-repo target host.
 *
 * Single Bun HTTP server that serves both:
 *
 *   GET  /...                  → static files under APT_REPO_ROOT
 *                                (pool/, dists/, gpg/, etc.)
 *
 *   POST /-/publish            → authenticated upload (Bearer token).
 *                                Writes the .deb to incoming/, then
 *                                runs `reprepro processincoming default`.
 *
 *   GET  /-/health             → 200 OK; trivial readiness probe.
 *
 * Caddy reverse-proxies https://apt.celilo.computer/ to this server,
 * which means we only need plain HTTP locally (TLS terminates at
 * Caddy). The server binds to 0.0.0.0:$INTERNAL_PORT.
 *
 * Auth: Bearer token from $APT_PUBLISH_TOKEN. Constant-time compare
 * to defeat timing-based extraction. Token rotation is a service
 * restart with a new env var.
 */

import { spawn } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, normalize, relative } from 'node:path';

// --- config (env-driven) ---------------------------------------------------

const APT_REPO_ROOT = process.env.APT_REPO_ROOT || '/var/celilo-apt-repo';
const INTERNAL_PORT = Number.parseInt(process.env.INTERNAL_PORT || '8080', 10);
const PUBLISH_TOKEN = process.env.APT_PUBLISH_TOKEN || '';
const INCOMING_DIR = join(APT_REPO_ROOT, 'incoming');

/**
 * Startup preconditions, and the serve() at the bottom, run only when this file
 * is EXECUTED — not when it is imported.
 *
 * Without the guard, importing the module to unit-test anything in it runs the
 * preconditions, finds no `/var/celilo-apt-repo` on a developer machine, and
 * calls `process.exit(1)` — killing the test runner rather than failing a test.
 * A file that does work at import time is untestable by construction, which is
 * why the filename rule (celilo#434) had no coverage despite being the only
 * thing standing between an HTTP header and the filesystem.
 */
if (import.meta.main) {
  if (!PUBLISH_TOKEN) {
    console.error('apt-publish-server: APT_PUBLISH_TOKEN env var is required');
    process.exit(1);
  }
  if (!existsSync(APT_REPO_ROOT)) {
    console.error(`apt-publish-server: APT_REPO_ROOT=${APT_REPO_ROOT} does not exist`);
    process.exit(1);
  }
}

// --- helpers ---------------------------------------------------------------

/**
 * Constant-time bearer-token compare. Returns false for any
 * length-mismatch (which itself takes constant time relative to the
 * stored token's length).
 */
function checkAuth(authHeader: string | null): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const presented = authHeader.slice('Bearer '.length);
  const a = Buffer.from(presented);
  const b = Buffer.from(PUBLISH_TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Run a shell command, capture output, resolve to { exitCode, stdout,
 * stderr }. Used for reprepro invocations.
 */
function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string } = {},
): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: 'pipe' });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on('data', (c) => stdoutChunks.push(c));
    child.stderr.on('data', (c) => stderrChunks.push(c));
    child.on('close', (code) => {
      resolve({
        exitCode: code ?? -1,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    });
  });
}

/**
 * Resolve a request path against the apt repo root, guarding against
 * traversal. Returns the absolute path on disk, or null if the path
 * escapes APT_REPO_ROOT.
 */
function resolveStaticPath(urlPath: string): string | null {
  // Strip leading slash, normalize, drop any leading ../ segments.
  const clean = normalize(urlPath.replace(/^\/+/, ''));
  if (clean.startsWith('..') || clean === '..') return null;
  const abs = join(APT_REPO_ROOT, clean);
  // Final paranoia: confirm abs is inside APT_REPO_ROOT.
  const rel = relative(APT_REPO_ROOT, abs);
  if (rel.startsWith('..') || rel === '..') return null;
  return abs;
}

// --- handlers --------------------------------------------------------------

/**
 * Names this server will accept for an uploaded `.deb`.
 *
 * ⚠️ This is the ONLY thing standing between the header and the filesystem:
 * the name is passed straight to `join(INCOMING_DIR, filename)`, so the pattern
 * has to carry the traversal guarantee by itself.
 *
 * It does, structurally rather than by convention:
 *   - the character class contains no `/` or `\`, so no path separator survives
 *   - it must START with an alphanumeric, so a leading `.` — and therefore `..`
 *     — cannot appear at all
 *   - it must END `.deb`
 *
 * `~` (pre-release, `0.5.0~alpha.4`) and `:` (epoch, `1:0.5.0`) are permitted
 * because both are valid in Debian versions and do appear in real filenames.
 *
 * There is deliberately NO `celilo` prefix requirement (celilo#434). `apt_publish`
 * is a general-purpose capability — any module may ship a `.deb` through the
 * fleet's own repo — and anchoring on `^celilo` meant only celilo's own packages
 * were accepted. It was never load-bearing for safety either: the three
 * properties above are what make the name safe, and reprepro reads the real
 * package identity out of the `.deb` control block, so the on-disk name only has
 * to be unique. The workaround it forced — renaming `libsignal-jni_…deb` to
 * `celilo-libsignal-jni_…deb` — produced a correct pool entry under a filename
 * that described nothing.
 */
export const DEB_NAME_PATTERN = /^[a-z0-9][a-z0-9_.+~:-]*\.deb$/;

export function isPublishableDebName(name: string): boolean {
  return DEB_NAME_PATTERN.test(name);
}

async function handlePublish(req: Request): Promise<Response> {
  if (!checkAuth(req.headers.get('Authorization'))) {
    return new Response('Unauthorized\n', { status: 401 });
  }

  // Expect a .deb posted as raw body. The filename comes from the
  // X-Filename header (consumer sets it; reprepro reads the actual
  // version/arch out of the .deb so we just need a unique disk name).
  const filename = req.headers.get('X-Filename');
  if (!filename || !isPublishableDebName(filename)) {
    // Name the rule that was enforced. The old message said only "missing or
    // invalid X-Filename", so a caller rejected for the SERVER's prefix rule
    // concluded they had built the header wrong and went looking in the wrong
    // place (celilo#434).
    return new Response(
      `Bad Request: X-Filename must be a .deb name matching ${DEB_NAME_PATTERN}\n` +
        `  got: ${filename ?? '(header absent)'}\n`,
      { status: 400 },
    );
  }

  const body = await req.arrayBuffer();
  if (body.byteLength === 0) {
    return new Response('Bad Request: empty body\n', { status: 400 });
  }

  await mkdir(INCOMING_DIR, { recursive: true });
  const dest = join(INCOMING_DIR, filename);
  await writeFile(dest, new Uint8Array(body));

  // SHA-256 for the response (so the caller can verify what landed).
  const hash = createHash('sha256').update(new Uint8Array(body)).digest('hex');

  // Include the .deb directly via `reprepro includedeb`. Why not
  // `processincoming`? processincoming expects a Debian-style upload
  // bundle (a .changes manifest pointing at .deb + .dsc + ...);
  // we're shipping bare .debs from CI/nfpm and don't have a .changes.
  // includedeb takes a single .deb and registers it under the named
  // distribution. Idempotent: repeat-include of the same version is
  // an error reprepro returns gracefully.
  const result = await run('reprepro', ['-b', APT_REPO_ROOT, 'includedeb', 'stable', dest]);

  if (result.exitCode !== 0) {
    return new Response(
      `reprepro failed (exit ${result.exitCode}):\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}\n`,
      { status: 500 },
    );
  }

  // includedeb copies the .deb into pool/; the source in incoming/
  // is no longer needed. Remove it so re-publishes of the same
  // version don't see "already in incoming" noise.
  try {
    await unlink(dest);
  } catch {
    /* file may not exist if reprepro already moved it */
  }

  return Response.json({
    accepted: filename,
    size_bytes: body.byteLength,
    sha256: hash,
    reprepro: result.stdout.trim(),
  });
}

function handleStatic(urlPath: string): Response {
  const abs = resolveStaticPath(urlPath);
  if (!abs) return new Response('Not Found\n', { status: 404 });
  if (!existsSync(abs)) return new Response('Not Found\n', { status: 404 });

  const stat = statSync(abs);
  if (stat.isDirectory()) {
    // No directory listings — keep the surface minimal.
    return new Response('Not Found\n', { status: 404 });
  }

  // Bun.file streams; apt clients are happy with default content-type
  // guessing.
  return new Response(Bun.file(abs));
}

// --- server ----------------------------------------------------------------

if (import.meta.main) {
  Bun.serve({
    port: INTERNAL_PORT,
    hostname: '0.0.0.0',
    async fetch(req): Promise<Response> {
      const url = new URL(req.url);

      if (url.pathname === '/-/health') {
        return new Response('ok\n');
      }
      if (url.pathname === '/-/publish' && req.method === 'POST') {
        return await handlePublish(req);
      }
      if (req.method === 'GET') {
        // Decode percent-encoding before resolving on disk: apt URL-encodes the
        // `~` in prerelease pool filenames as `%7e` (e.g.
        // `celilo_0.5.0%7ealpha.2_arm64.deb`), and `URL.pathname` leaves it
        // encoded — so the un-decoded path missed the real `~` file and 404'd.
        // decodeURI leaves reserved chars (`/`) encoded, and resolveStaticPath
        // still normalizes + confirms the result stays under APT_REPO_ROOT.
        return handleStatic(decodeURI(url.pathname));
      }
      return new Response('Method Not Allowed\n', { status: 405 });
    },
  });

  console.log(`apt-publish-server listening on :${INTERNAL_PORT}, serving ${APT_REPO_ROOT}`);
}
