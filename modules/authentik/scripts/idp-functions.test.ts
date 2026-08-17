import { describe, expect, test } from 'bun:test';
import { createMockFetcher } from '@celilo/capabilities';
import type { MockFetchResponse } from '@celilo/capabilities';
import { createAuthentikIdp } from './idp-functions';

// `find` is typed as possibly-undefined; in these assertions an absent call IS
// the failure, so surface it as one instead of a non-null assertion.
function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`expected ${what}, but it was never made`);
  return value;
}

const apiUrl = 'http://authentik:9000';
const token = 'TOK';

function emptyResults(matchSubstr: string, once = false): MockFetchResponse {
  return { match: matchSubstr, body: { results: [] }, once };
}
function results(matchSubstr: string, items: unknown[], once = false): MockFetchResponse {
  return { match: matchSubstr, body: { results: items }, once };
}
function success(matchSubstr: string, body: unknown = { pk: 1 }): MockFetchResponse {
  return { match: matchSubstr, body };
}

describe('createAuthentikIdp.create_oidc_client — new client flow', () => {
  test('creates provider + application when no existing provider matches', async () => {
    const { fetch, calls } = createMockFetcher([
      emptyResults('/api/v3/providers/oauth2/?name=', true), // pre-check: no provider
      results('/api/v3/flows/instances/?slug=default-provider-authorization-implicit-consent', [
        { pk: 'flow-auth' },
      ]),
      results('/api/v3/flows/instances/?slug=default-invalidation-flow', [{ pk: 'flow-inv' }]),
      results('/api/v3/crypto/certificatekeypairs/?name=authentik+Self-signed+Certificate', [
        { pk: 'cert1' },
      ]),
      results('/api/v3/propertymappings/scope/?scope_name=groups', [{ pk: 'grp-scope' }]),
      results('/api/v3/propertymappings/scope/?ordering=scope_name', [
        { pk: 'pk-openid', scope_name: 'openid' },
        { pk: 'pk-email', scope_name: 'email' },
        { pk: 'pk-profile', scope_name: 'profile' },
      ]),
      success('/api/v3/providers/oauth2/', {
        pk: 99,
        client_id: 'app-web',
        client_secret: 'sekret',
      }),
      success('/api/v3/core/applications/', { pk: 'app1' }),
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.create_oidc_client({
      client_name: 'App',
      redirect_uris: ['https://x/cb'],
    });

    expect(result.client_id).toBe('app-web');
    expect(result.client_secret).toBe('sekret');
    expect(result.application_slug).toBe('app');

    const providerCreate = must(
      calls.find((c) => c.url.endsWith('/api/v3/providers/oauth2/') && c.init?.method === 'POST'),
      'a provider-create POST',
    );
    expect(providerCreate).toBeDefined();
    const body = JSON.parse(providerCreate.init?.body as string);
    expect(body.name).toBe('App-oauth');
    expect(body.client_type).toBe('public');
    expect(body.redirect_uris).toBe('https://x/cb');
    // scopes openid, email, profile, groups → 4 PKs
    expect(body.property_mappings).toEqual(['pk-openid', 'pk-email', 'pk-profile', 'grp-scope']);
    expect(body.signing_key).toBe('cert1');
  });

  test('slug normalizes client_name (lowercase, non-alphanumerics → dash)', async () => {
    const { fetch, calls } = createMockFetcher([
      emptyResults('/api/v3/providers/oauth2/?name=', true),
      results('/api/v3/flows/instances/?slug=default-provider-authorization-implicit-consent', [
        { pk: 'f1' },
      ]),
      results('/api/v3/flows/instances/?slug=default-invalidation-flow', [{ pk: 'f2' }]),
      results('/api/v3/crypto/certificatekeypairs/?name=authentik', [{ pk: 'c1' }]),
      results('/api/v3/propertymappings/scope/?scope_name=groups', [{ pk: 'gs' }]),
      results('/api/v3/propertymappings/scope/?ordering=scope_name', [
        { pk: 'po', scope_name: 'openid' },
      ]),
      success('/api/v3/providers/oauth2/', { pk: 1, client_id: 'x', client_secret: '' }),
      success('/api/v3/core/applications/', { pk: 'a' }),
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.create_oidc_client({
      client_name: 'My Cool App!',
      redirect_uris: ['https://x/cb'],
      scopes: ['openid'],
    });

    expect(result.application_slug).toBe('my-cool-app-');
    const appCall = must(
      calls.find((c) => c.url.endsWith('/api/v3/core/applications/') && c.init?.method === 'POST'),
      'an application-create POST',
    );
    expect(JSON.parse(appCall.init?.body as string).slug).toBe('my-cool-app-');
  });
});

describe('createAuthentikIdp.create_oidc_client — idempotent flow', () => {
  test('reuses existing provider, patches redirect URIs, does not recreate', async () => {
    const { fetch, calls } = createMockFetcher([
      results(
        '/api/v3/providers/oauth2/?name=',
        [{ pk: 42, client_id: 'existing', client_secret: 'old' }],
        true,
      ),
      { match: '/api/v3/providers/oauth2/42/', body: null }, // PATCH
      results('/api/v3/core/applications/?slug=', [{ slug: 'app' }], true),
      { match: '/api/v3/core/applications/app/', body: null }, // ownership re-stamp
    ]);
    const idp = createAuthentikIdp({
      fetchImpl: fetch,
      apiUrl,
      token,
      consumerModuleId: 'lunacycle',
    });

    const result = await idp.create_oidc_client({
      client_name: 'App',
      redirect_uris: ['https://new/cb'],
    });

    expect(result.client_id).toBe('existing');

    // An application created before ownership was recorded is otherwise
    // unattributable forever, and `on_consumer_removed` could never find it. A
    // redeploy is the one moment we can say whose it is
    // (openspec/changes/consumer-removal-cleanup, D2).
    const stamp = must(
      calls.find(
        (c) => c.url.includes('/api/v3/core/applications/app/') && c.init?.method === 'PATCH',
      ),
      'an ownership re-stamp',
    );
    expect(JSON.parse(stamp.init?.body as string).meta_publisher).toBe('celilo:lunacycle');

    const patchCall = must(
      calls.find(
        (c) => c.url.includes('/api/v3/providers/oauth2/42/') && c.init?.method === 'PATCH',
      ),
      'a provider PATCH',
    );
    expect(JSON.parse(patchCall.init?.body as string).redirect_uris).toBe('https://new/cb');
    // No POST to create another provider
    expect(
      calls.filter((c) => c.url.endsWith('/api/v3/providers/oauth2/') && c.init?.method === 'POST'),
    ).toHaveLength(0);
  });
});

describe('createAuthentikIdp.revoke_oidc_client', () => {
  test('deletes associated applications then the provider', async () => {
    const { fetch, calls } = createMockFetcher([
      results('/api/v3/providers/oauth2/?client_id=', [{ pk: 7 }], true),
      results('/api/v3/core/applications/?provider=7', [{ slug: 'app1' }, { slug: 'app2' }]),
      { match: '/api/v3/core/applications/app1/', body: null },
      { match: '/api/v3/core/applications/app2/', body: null },
      { match: '/api/v3/providers/oauth2/7/', body: null },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    await idp.revoke_oidc_client({ client_id: 'app-web' });

    const deletes = calls.filter((c) => c.init?.method === 'DELETE');
    expect(deletes.map((c) => c.url)).toEqual([
      'http://authentik:9000/api/v3/core/applications/app1/',
      'http://authentik:9000/api/v3/core/applications/app2/',
      'http://authentik:9000/api/v3/providers/oauth2/7/',
    ]);
  });

  test('is a no-op when provider not found', async () => {
    const { fetch, calls } = createMockFetcher([
      results('/api/v3/providers/oauth2/?client_id=', []),
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    await idp.revoke_oidc_client({ client_id: 'missing' });

    expect(calls).toHaveLength(1);
  });
});

describe('createAuthentikIdp.create_user', () => {
  test('creates user, sets password, and assigns groups', async () => {
    const { fetch, calls } = createMockFetcher([
      emptyResults('/api/v3/core/users/?username=', true),
      { match: 'POST', once: false }, // filler not matched; we'll rely on URL
      { match: 'http://authentik:9000/api/v3/core/users/', body: { pk: 55 }, once: true },
      {
        match: 'http://authentik:9000/api/v3/core/users/55/set_password/',
        body: null,
        once: true,
      },
      results('/api/v3/core/groups/?name=', [{ pk: 'g-admins' }], true),
      { match: '/api/v3/core/groups/g-admins/add_user/', body: null },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.create_user({
      username: 'alice',
      email: 'alice@x.org',
      password: 'pw',
      groups: ['admins'],
    });

    expect(result).toEqual({ user_id: 55, created: true });

    const postBodies = calls
      .filter((c) => c.init?.method === 'POST' && typeof c.init?.body === 'string')
      .map((c) => JSON.parse(c.init?.body as string));
    expect(postBodies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ username: 'alice', email: 'alice@x.org' }),
        expect.objectContaining({ password: 'pw' }),
        expect.objectContaining({ pk: 55 }),
      ]),
    );
  });

  test('skips password reset for existing user but still adds to groups', async () => {
    const { fetch, calls } = createMockFetcher([
      results('/api/v3/core/users/?username=', [{ pk: 99 }], true),
      results('/api/v3/core/groups/?name=', [{ pk: 'g-admins' }], true),
      { match: '/api/v3/core/groups/g-admins/add_user/', body: null },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.create_user({
      username: 'alice',
      email: 'alice@x.org',
      password: 'pw',
      groups: ['admins'],
    });

    expect(result).toEqual({ user_id: 99, created: false });
    // No set_password call
    expect(calls.some((c) => c.url.includes('/set_password/'))).toBe(false);
  });

  test('add_user returning 400 (already in group) is tolerated', async () => {
    const { fetch } = createMockFetcher([
      results('/api/v3/core/users/?username=', [{ pk: 99 }], true),
      results('/api/v3/core/groups/?name=', [{ pk: 'g-admins' }], true),
      { match: '/api/v3/core/groups/g-admins/add_user/', status: 400, body: 'already member' },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.create_user({
      username: 'alice',
      email: 'alice@x.org',
      password: 'pw',
      groups: ['admins'],
    });
    expect(result.created).toBe(false);
  });

  test('add_user returning non-400 error throws', async () => {
    const { fetch } = createMockFetcher([
      results('/api/v3/core/users/?username=', [{ pk: 99 }], true),
      results('/api/v3/core/groups/?name=', [{ pk: 'g-admins' }], true),
      { match: '/api/v3/core/groups/g-admins/add_user/', status: 500, body: 'boom' },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    await expect(
      idp.create_user({
        username: 'alice',
        email: 'alice@x.org',
        password: 'pw',
        groups: ['admins'],
      }),
    ).rejects.toThrow(/Failed to add user to group admins: 500/);
  });
});

describe('createAuthentikIdp.create_token', () => {
  test('mints a new token when none with the identifier exists', async () => {
    const { fetch, calls } = createMockFetcher([
      // 1. Resolve username -> pk
      results('/api/v3/core/users/?username=smoketest_bot', [{ pk: 77 }], true),
      // 2. Token list by identifier — empty, so we create
      emptyResults('/api/v3/core/tokens/?identifier=lunacycle-smoketest', true),
      // 3. POST creates the token. `once: true` and matching the trailing
      // slash specifically avoids the substring also matching `view_key`.
      { match: 'http://authentik:9000/api/v3/core/tokens/', body: { pk: 'tok-pk-1' }, once: true },
      // 4. view_key returns the actual bearer string. Note: keyed by
      // `identifier`, not `pk` — see comment in idp-functions.ts.
      {
        match: '/api/v3/core/tokens/lunacycle-smoketest/view_key/',
        body: { key: 'BEARER-KEY-AAA' },
      },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.create_token({
      username: 'smoketest_bot',
      identifier: 'lunacycle-smoketest',
      description: 'Production smoke test',
    });

    expect(result).toEqual({ token: 'BEARER-KEY-AAA', created: true });

    // POST body carries the user pk and intent: 'api'
    const postCalls = calls.filter(
      (c) => c.init?.method === 'POST' && c.url.endsWith('/api/v3/core/tokens/'),
    );
    expect(postCalls).toHaveLength(1);
    const body = JSON.parse(postCalls[0].init?.body as string);
    expect(body).toMatchObject({
      identifier: 'lunacycle-smoketest',
      user: 77,
      intent: 'api',
      expiring: false,
    });
  });

  test('returns existing token via view_key when identifier already exists', async () => {
    const { fetch, calls } = createMockFetcher([
      results('/api/v3/core/users/?username=smoketest_bot', [{ pk: 77 }], true),
      results(
        '/api/v3/core/tokens/?identifier=lunacycle-smoketest',
        [{ identifier: 'lunacycle-smoketest' }],
        true,
      ),
      success('/api/v3/core/tokens/lunacycle-smoketest/view_key/', {
        key: 'BEARER-KEY-EXISTING',
      }),
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.create_token({
      username: 'smoketest_bot',
      identifier: 'lunacycle-smoketest',
    });

    expect(result).toEqual({ token: 'BEARER-KEY-EXISTING', created: false });
    // No POST to /tokens/ — we re-used the existing one
    expect(calls.some((c) => c.init?.method === 'POST' && c.url.endsWith('/tokens/'))).toBe(false);
  });

  test('throws if the user does not exist', async () => {
    const { fetch } = createMockFetcher([emptyResults('/api/v3/core/users/?username=ghost', true)]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    await expect(idp.create_token({ username: 'ghost', identifier: 'whatever' })).rejects.toThrow(
      /user 'ghost' not found/,
    );
  });
});

describe('createAuthentikIdp.list_tokens', () => {
  test('returns only api-intent tokens as metadata (no bearer string)', async () => {
    const { fetch } = createMockFetcher([
      results('/api/v3/core/users/?username=alice', [{ pk: 12 }], true),
      results('/api/v3/core/tokens/?user=12', [
        {
          identifier: 'celilo-publish-alice',
          description: 'publish token',
          expiring: false,
          expires: null,
          intent: 'api',
        },
        // session token — filtered out
        { identifier: 'sess-xyz', description: '', expiring: true, intent: 'app_password' },
      ]),
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const tokens = await idp.list_tokens({ username: 'alice' });

    expect(tokens).toEqual([
      {
        identifier: 'celilo-publish-alice',
        description: 'publish token',
        expiring: false,
        expires: null,
      },
    ]);
  });

  test('throws if the user does not exist', async () => {
    const { fetch } = createMockFetcher([emptyResults('/api/v3/core/users/?username=ghost', true)]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    await expect(idp.list_tokens({ username: 'ghost' })).rejects.toThrow(/user 'ghost' not found/);
  });
});

describe('createAuthentikIdp.revoke_token', () => {
  test('deletes the token by identifier and reports revoked', async () => {
    const { fetch, calls } = createMockFetcher([
      { match: '/api/v3/core/tokens/celilo-publish-alice/', body: null },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    const result = await idp.revoke_token({ identifier: 'celilo-publish-alice' });

    expect(result).toEqual({ revoked: true });
    const del = must(
      calls.find((c) => c.init?.method === 'DELETE'),
      'a DELETE call',
    );
    expect(del.url).toBe('http://authentik:9000/api/v3/core/tokens/celilo-publish-alice/');
  });

  test('is an idempotent no-op when the identifier is unknown (404)', async () => {
    const { fetch } = createMockFetcher([
      { match: '/api/v3/core/tokens/missing/', status: 404, body: '' },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    expect(await idp.revoke_token({ identifier: 'missing' })).toEqual({ revoked: false });
  });

  test('throws on a non-404 API error', async () => {
    const { fetch } = createMockFetcher([
      { match: '/api/v3/core/tokens/boom/', status: 500, body: 'kaboom' },
    ]);
    const idp = createAuthentikIdp({ fetchImpl: fetch, apiUrl, token });

    await expect(idp.revoke_token({ identifier: 'boom' })).rejects.toThrow(
      /Failed to revoke token 'boom': 500/,
    );
  });
});
