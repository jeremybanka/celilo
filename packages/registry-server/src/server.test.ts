import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TokenAuth } from './auth';
import { startServer } from './server';

let dataDir: string;
let server: ReturnType<typeof startServer> | null = null;
let baseUrl: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'celilo-registry-server-test-'));
  server = startServer({
    dataDir,
    port: 0, // let Bun pick an ephemeral port
    pathPrefix: '',
    publicUrl: 'https://example.test',
    auth: new TokenAuth(['valid-token']),
  });
  baseUrl = `http://localhost:${server.port}`;
});

afterEach(() => {
  server?.stop();
  server = null;
  rmSync(dataDir, { recursive: true, force: true });
});

// ── sparse index config ──────────────────────────────────────────────────────

describe('GET /index/config.json', () => {
  test('returns dl + api pointing at publicUrl', async () => {
    const res = await fetch(`${baseUrl}/index/config.json`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { dl: string; api: string };
    expect(body.dl).toBe('https://example.test/api/v1/modules/{name}/{version}/download');
    expect(body.api).toBe('https://example.test');
  });
});

// ── sparse index path routing ─────────────────────────────────────────────────

describe('GET /index/{path}/{name}', () => {
  test('404 for unknown module', async () => {
    const res = await fetch(`${baseUrl}/index/ho/me/homebridge`);
    expect(res.status).toBe(404);
  });

  test('returns NDJSON for a published module', async () => {
    // Publish first so we have something in the index
    const publishRes = await publish('homebridge', '1.0.0+1', 'valid-token');
    expect(publishRes.status).toBe(200);

    const res = await fetch(`${baseUrl}/index/ho/me/homebridge`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const body = await res.text();
    const lines = body.trim().split('\n');
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]) as { name: string; vers: string; cksum: string };
    expect(entry.name).toBe('homebridge');
    expect(entry.vers).toBe('1.0.0+1');
    expect(entry.cksum).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});

// ── publish ──────────────────────────────────────────────────────────────────

describe('PUT /api/v1/modules/new', () => {
  test('401 without token', async () => {
    const res = await publish('homebridge', '1.0.0+1', '');
    expect(res.status).toBe(401);
  });

  test('401 with wrong token', async () => {
    const res = await publish('homebridge', '1.0.0+1', 'wrong');
    expect(res.status).toBe(401);
  });

  test('200 with valid token, stores + indexes', async () => {
    const res = await publish('homebridge', '1.0.0+1', 'valid-token');
    expect(res.status).toBe(200);

    const meta = (await fetch(`${baseUrl}/api/v1/modules/homebridge`).then((r) =>
      r.json(),
    )) as { name: string; versions: { num: string }[] };
    expect(meta.name).toBe('homebridge');
    expect(meta.versions).toHaveLength(1);
    expect(meta.versions[0].num).toBe('1.0.0+1');
  });

  test('409 on duplicate version', async () => {
    const first = await publish('homebridge', '1.0.0+1', 'valid-token');
    expect(first.status).toBe(200);
    const second = await publish('homebridge', '1.0.0+1', 'valid-token');
    expect(second.status).toBe(409);
  });

  test('400 on invalid module name (uppercase / underscore)', async () => {
    const res1 = await publish('MyModule', '1.0.0+1', 'valid-token');
    expect(res1.status).toBe(400);
    const res2 = await publish('my_module', '1.0.0+1', 'valid-token');
    expect(res2.status).toBe(400);
  });
});

// ── download ─────────────────────────────────────────────────────────────────

describe('GET /api/v1/modules/{name}/{version}/download', () => {
  test('returns stored bytes after publish', async () => {
    await publish('homebridge', '1.0.0+1', 'valid-token');
    const res = await fetch(`${baseUrl}/api/v1/modules/homebridge/1.0.0+1/download`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    const body = await res.arrayBuffer();
    expect(Buffer.from(body).toString()).toBe('fake netapp bytes');
  });

  test('404 for unknown version', async () => {
    const res = await fetch(`${baseUrl}/api/v1/modules/homebridge/9.9.9+1/download`);
    expect(res.status).toBe(404);
  });
});

// ── yank / unyank ────────────────────────────────────────────────────────────

describe('DELETE /yank, PUT /unyank', () => {
  test('yank requires auth and flips the yanked flag', async () => {
    await publish('homebridge', '1.0.0+1', 'valid-token');

    const unauth = await fetch(`${baseUrl}/api/v1/modules/homebridge/1.0.0+1/yank`, {
      method: 'DELETE',
    });
    expect(unauth.status).toBe(401);

    const res = await fetch(`${baseUrl}/api/v1/modules/homebridge/1.0.0+1/yank`, {
      method: 'DELETE',
      headers: { Authorization: 'valid-token' },
    });
    expect(res.status).toBe(200);

    const indexRes = await fetch(`${baseUrl}/index/ho/me/homebridge`);
    const entry = JSON.parse((await indexRes.text()).trim()) as { yanked: boolean };
    expect(entry.yanked).toBe(true);
  });
});

// ── path prefix ──────────────────────────────────────────────────────────────

describe('path prefix routing', () => {
  test('requests under /registry are accepted when pathPrefix is /registry', async () => {
    const prefixed = startServer({
      dataDir: mkdtempSync(join(tmpdir(), 'celilo-registry-prefix-')),
      port: 0,
      pathPrefix: '/registry',
      publicUrl: 'https://example.test/registry',
      auth: new TokenAuth(['valid-token']),
    });
    try {
      const base = `http://localhost:${prefixed.port}`;
      const res = await fetch(`${base}/registry/index/config.json`);
      expect(res.status).toBe(200);
      const nope = await fetch(`${base}/index/config.json`);
      expect(nope.status).toBe(404);
    } finally {
      prefixed.stop();
    }
  });
});

// ─── helpers ──────────────────────────────────────────────────────────────────

async function publish(name: string, vers: string, token: string): Promise<Response> {
  const meta = Buffer.from(JSON.stringify({ name, vers }), 'utf-8');
  const file = Buffer.from('fake netapp bytes');
  const metaLen = Buffer.alloc(4);
  metaLen.writeUInt32LE(meta.length, 0);
  const fileLen = Buffer.alloc(4);
  fileLen.writeUInt32LE(file.length, 0);
  const body = Buffer.concat([metaLen, meta, fileLen, file]);

  return fetch(`${baseUrl}/api/v1/modules/new`, {
    method: 'PUT',
    headers: token ? { Authorization: token } : {},
    body,
  });
}
