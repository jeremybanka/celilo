import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import { createRegistryPublish, firstAdminToken } from './registry-publish-functions';

const apiUrl = 'http://registry:3000/registry';
const adminToken = 'admin-publish-token';

function ok(match: string, body: unknown, status = 200): MockFetchResponse {
  return { match, body, status };
}

function make(responses: MockFetchResponse[]) {
  const { fetch, calls } = createMockFetcher(responses);
  return { reg: createRegistryPublish({ fetchImpl: fetch, apiUrl, adminToken }), calls };
}

describe('createRegistryPublish.mintScopedToken (ISS-0140)', () => {
  test('POSTs repo+scope to the mint endpoint with the admin token and returns the token', async () => {
    const { reg, calls } = make([
      ok('/api/v1/modules/tokens/mint', { ok: true, token: 'cpt-minted', scope: 'lunacycle' }),
    ]);

    const result = await reg.mintScopedToken({ repo: 'celilo/lunacycle', scope: 'lunacycle' });

    expect(result.token).toBe('cpt-minted');
    const call = calls.find((c) => c.url.endsWith('/api/v1/modules/tokens/mint'));
    expect(call?.init?.method).toBe('POST');
    expect(JSON.parse(call?.init?.body as string)).toEqual({
      repo: 'celilo/lunacycle',
      scope: 'lunacycle',
    });
    expect((call?.init?.headers as Record<string, string>).Authorization).toBe(adminToken);
  });

  test('throws when the registry returns a non-2xx', async () => {
    const { reg } = make([ok('/api/v1/modules/tokens/mint', { error: 'nope' }, 401)]);
    await expect(
      reg.mintScopedToken({ repo: 'celilo/lunacycle', scope: 'lunacycle' }),
    ).rejects.toThrow(/failed: 401/);
  });

  test('throws when the registry returns no token', async () => {
    const { reg } = make([ok('/api/v1/modules/tokens/mint', { ok: true })]);
    await expect(
      reg.mintScopedToken({ repo: 'celilo/lunacycle', scope: 'lunacycle' }),
    ).rejects.toThrow(/no token/);
  });
});

describe('createRegistryPublish.revokeRepo', () => {
  test('POSTs the repo to the revoke endpoint', async () => {
    const { reg, calls } = make([ok('/api/v1/modules/tokens/revoke', { ok: true, revoked: 1 })]);
    await reg.revokeRepo({ repo: 'celilo/lunacycle' });
    const call = calls.find((c) => c.url.endsWith('/api/v1/modules/tokens/revoke'));
    expect(call?.init?.method).toBe('POST');
    expect(JSON.parse(call?.init?.body as string)).toEqual({ repo: 'celilo/lunacycle' });
  });
});

describe('firstAdminToken', () => {
  test('returns the first bare (unscoped) token', () => {
    expect(firstAdminToken('admin-tok\nluna-tok lunacycle')).toBe('admin-tok');
  });

  test('skips scoped tokens to find the admin token', () => {
    expect(firstAdminToken('luna-tok lunacycle\nadmin-tok')).toBe('admin-tok');
  });

  test('throws when there is no admin token', () => {
    expect(() => firstAdminToken('luna-tok lunacycle\ncaddy-tok caddy')).toThrow(/admin publish/);
  });
});
