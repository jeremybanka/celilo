/**
 * Module registry server — runs inside the e2e registry container.
 *
 * Serves modules from /modules (volume-mounted from the repo's modules/ dir).
 * Third-party modules can be uploaded via PUT /upload.
 *
 * Endpoints:
 *   GET /index.json              → {"caddy":"1.0.0","iptables":"0.1.0",...}
 *   GET /<moduleId>.netapp       → gzip tarball of the module directory
 *   PUT /upload                  → accept a .netapp upload (third-party modules)
 *     Header: Content-Disposition: attachment; filename="<moduleId>.netapp"
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const MODULES_DIR = '/modules';
const UPLOADS_DIR = '/uploads';
const CACHE_DIR = '/cache';

mkdirSync(UPLOADS_DIR, { recursive: true });
mkdirSync(CACHE_DIR, { recursive: true });

type ModuleEntry = {
  version: string;
  path: string;
  isPackage: boolean;
};

/** Extract id and version from a YAML manifest via simple regex */
function parseManifestInfo(yaml: string): { id?: string; version?: string } {
  const idMatch = yaml.match(/^id:\s*['"]?([^\s'"#]+)['"]?/m);
  const versionMatch = yaml.match(/^version:\s*['"]?([^\s'"#]+)['"]?/m);
  return {
    id: idMatch?.[1]?.trim(),
    version: versionMatch?.[1]?.trim(),
  };
}

function buildIndex(): Record<string, ModuleEntry> {
  const index: Record<string, ModuleEntry> = {};

  if (existsSync(MODULES_DIR)) {
    for (const entry of readdirSync(MODULES_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(MODULES_DIR, entry.name, 'manifest.yml');
      if (!existsSync(manifestPath)) continue;
      try {
        const info = parseManifestInfo(readFileSync(manifestPath, 'utf-8'));
        const moduleId = info.id ?? entry.name;
        index[moduleId] = {
          version: info.version ?? '0.0.0',
          path: join(MODULES_DIR, entry.name),
          isPackage: false,
        };
      } catch {
        // skip malformed manifests
      }
    }
  }

  if (existsSync(UPLOADS_DIR)) {
    for (const file of readdirSync(UPLOADS_DIR)) {
      if (!file.endsWith('.netapp')) continue;
      const moduleId = file.slice(0, -7);
      index[moduleId] = {
        version: 'uploaded',
        path: join(UPLOADS_DIR, file),
        isPackage: true,
      };
    }
  }

  return index;
}

/** Walk a directory, skipping hidden entries and node_modules, return relative paths */
function walkDir(dir: string, base = dir): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkDir(fullPath, base));
    } else {
      results.push(relative(base, fullPath));
    }
  }
  return results;
}

/** Package a module directory into a .netapp tarball (no signature) */
async function packageModule(moduleId: string, srcDir: string): Promise<string> {
  const cachePath = join(CACHE_DIR, `${moduleId}.netapp`);
  if (existsSync(cachePath)) return cachePath;

  // Compute SHA-256 checksums for all module files
  const filePaths = walkDir(srcDir);
  const fileHashes: Record<string, string> = {};
  for (const relPath of filePaths) {
    const data = readFileSync(join(srcDir, relPath));
    fileHashes[relPath] = createHash('sha256').update(data).digest('hex');
  }

  const checksumsJson = JSON.stringify(
    { version: '1', generated: new Date().toISOString(), files: fileHashes },
    null,
    2,
  );

  // srcDir is mounted read-only, so stage files in /tmp before tarballing
  const stagingDir = join('/tmp', `celilo-${moduleId}-${Date.now()}`);
  mkdirSync(stagingDir, { recursive: true });
  try {
    for (const relPath of filePaths) {
      mkdirSync(dirname(join(stagingDir, relPath)), { recursive: true });
      writeFileSync(join(stagingDir, relPath), readFileSync(join(srcDir, relPath)));
    }
    writeFileSync(join(stagingDir, 'checksums.json'), checksumsJson);

    const proc = Bun.spawn(
      ['tar', '-czf', cachePath, '-C', stagingDir, '.'],
      { stderr: 'inherit' },
    );
    const exitCode = await proc.exited;
    if (exitCode !== 0) throw new Error(`tar exited with code ${exitCode}`);
  } finally {
    try { Bun.spawnSync(['rm', '-rf', stagingDir]); } catch {}
  }

  return cachePath;
}

console.log(`Registry started. Available modules: ${Object.keys(buildIndex()).join(', ') || '(none)'}`);

Bun.serve({
  port: 80,

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Rebuild index on every request so files dropped into /uploads via
    // `docker compose cp` are immediately visible without an HTTP upload step.
    const moduleIndex = buildIndex();

    // GET /index.json
    if (request.method === 'GET' && path === '/index.json') {
      const index: Record<string, string> = {};
      for (const [id, entry] of Object.entries(moduleIndex)) {
        index[id] = entry.version;
      }
      return Response.json(index);
    }

    // GET /<moduleId>.netapp
    if (request.method === 'GET' && path.endsWith('.netapp')) {
      const moduleId = path.slice(1, -7);
      const entry = moduleIndex[moduleId];
      if (!entry) {
        return new Response(`Module '${moduleId}' not found`, { status: 404 });
      }
      try {
        const netappPath = entry.isPackage
          ? entry.path
          : await packageModule(moduleId, entry.path);
        const file = Bun.file(netappPath);
        return new Response(file, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${moduleId}.netapp"`,
          },
        });
      } catch (err) {
        console.error(`Failed to serve ${moduleId}:`, err);
        return new Response('Failed to package module', { status: 500 });
      }
    }

    // PUT /upload — still supported for compatibility, but prefer docker compose cp
    if (request.method === 'PUT' && path === '/upload') {
      const disposition = request.headers.get('Content-Disposition') ?? '';
      const filenameMatch = disposition.match(/filename="([^"]+)"/);
      const filename = filenameMatch?.[1] ?? `upload-${Date.now()}.netapp`;

      if (!filename.endsWith('.netapp')) {
        return new Response('Only .netapp files accepted', { status: 400 });
      }

      const uploadPath = join(UPLOADS_DIR, filename);
      await Bun.write(uploadPath, request.body!);

      const moduleId = filename.slice(0, -7);
      console.log(`Module uploaded via HTTP: ${moduleId}`);
      return new Response(`Module ${moduleId} uploaded`, { status: 201 });
    }

    return new Response('Not found', { status: 404 });
  },
});

console.log('Registry HTTP server listening on port 80');
