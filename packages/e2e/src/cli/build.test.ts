import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageNetappsFromRegistry } from './build';

let dir: string;
const realFetch = globalThis.fetch;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'netapps-'));
  process.env.CELILO_REGISTRY_URL = 'https://example.test/registry/';
});

afterEach(() => {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
  process.env.CELILO_REGISTRY_URL = undefined;
});

test('fetches each module latest version to <name>.netapp via the download endpoint', async () => {
  const seen: string[] = [];
  // @ts-expect-error — minimal fetch stub for the two shapes we call.
  globalThis.fetch = async (url: string) => {
    seen.push(url);
    if (url.includes('/api/v1/modules?')) {
      return new Response(
        JSON.stringify({
          modules: [
            { name: 'caddy', max_version: '1.2.3' },
            { name: 'namecheap', max_version: '0.4.0' },
          ],
        }),
      );
    }
    return new Response(new Uint8Array([1, 2, 3]));
  };

  await stageNetappsFromRegistry(dir);

  expect(readdirSync(dir).sort()).toEqual(['caddy.netapp', 'namecheap.netapp']);
  expect(existsSync(join(dir, 'caddy.netapp'))).toBe(true);
  expect([...readFileSync(join(dir, 'caddy.netapp'))]).toEqual([1, 2, 3]);
  // Trailing slash stripped; download hits the module's max_version.
  expect(seen).toContain('https://example.test/registry/api/v1/modules/caddy/1.2.3/download');
  expect(seen).toContain('https://example.test/registry/api/v1/modules/namecheap/0.4.0/download');
});
