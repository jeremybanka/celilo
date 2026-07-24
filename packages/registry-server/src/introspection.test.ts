import { afterEach, describe, expect, test } from 'bun:test';
import { ADMIN_SCOPE } from './auth';
import {
  IntrospectionVerifier,
  claimToScope,
  introspectionConfigFromEnv,
} from './introspection';

const CONFIG = {
  endpoint: 'https://idp.test/application/o/introspect/',
  clientId: 'celilo-registry',
  clientSecret: 'super-secret',
  adminGroup: 'celilo-admins',
  publisherGroup: 'celilo-authors',
};

/** Replace global fetch with a stub returning `body` at `status`; restore after. */
function stubFetch(handler: (url: string, init: RequestInit) => Response): void {
  // @ts-expect-error - overriding the global for the duration of a test
  globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) =>
    handler(String(url), init ?? {});
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function introspectResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('claimToScope', () => {
  test('admin-group member → ADMIN_SCOPE', () => {
    expect(claimToScope({ active: true, groups: ['celilo-admins'] }, 'celilo-admins')).toBe(
      ADMIN_SCOPE,
    );
  });

  test('non-admin identity → null (owner table is ce-1ch)', () => {
    expect(claimToScope({ active: true, groups: ['users'] }, 'celilo-admins')).toBeNull();
    expect(claimToScope({ active: true }, 'celilo-admins')).toBeNull();
  });
});

describe('introspectionConfigFromEnv', () => {
  const KEYS = [
    'OIDC_INTROSPECTION_ENDPOINT',
    'OIDC_CLIENT_ID',
    'OIDC_CLIENT_SECRET',
    'REGISTRY_ADMIN_GROUP',
    'REGISTRY_PUBLISHER_GROUP',
  ];
  afterEach(() => {
    for (const k of KEYS) delete process.env[k];
  });

  test('null when any required var is missing', () => {
    expect(introspectionConfigFromEnv()).toBeNull();
    process.env.OIDC_INTROSPECTION_ENDPOINT = 'https://idp.test/introspect/';
    process.env.OIDC_CLIENT_ID = 'cid';
    // secret still missing
    expect(introspectionConfigFromEnv()).toBeNull();
  });

  test('config when all required vars present; admin group defaults', () => {
    process.env.OIDC_INTROSPECTION_ENDPOINT = 'https://idp.test/introspect/';
    process.env.OIDC_CLIENT_ID = 'cid';
    process.env.OIDC_CLIENT_SECRET = 'sec';
    expect(introspectionConfigFromEnv()).toEqual({
      endpoint: 'https://idp.test/introspect/',
      clientId: 'cid',
      clientSecret: 'sec',
      adminGroup: 'celilo-admins',
      publisherGroup: 'celilo-authors',
    });
    process.env.REGISTRY_ADMIN_GROUP = 'ops';
    expect(introspectionConfigFromEnv()?.adminGroup).toBe('ops');
    process.env.REGISTRY_PUBLISHER_GROUP = 'authors';
    expect(introspectionConfigFromEnv()?.publisherGroup).toBe('authors');
  });
});

describe('IntrospectionVerifier.scopeOf', () => {
  const verifier = new IntrospectionVerifier(CONFIG);

  test('active admin-group token → ADMIN_SCOPE', async () => {
    stubFetch(() =>
      introspectResponse({ active: true, sub: 'alice', groups: ['celilo-admins'] }),
    );
    expect(await verifier.scopeOf('Bearer idp-token')).toBe(ADMIN_SCOPE);
  });

  test('active non-admin token → null', async () => {
    stubFetch(() => introspectResponse({ active: true, sub: 'bob', groups: ['users'] }));
    expect(await verifier.scopeOf('idp-token')).toBeNull();
  });

  test('active:false → null (revoked at idp)', async () => {
    stubFetch(() => introspectResponse({ active: false }));
    expect(await verifier.scopeOf('idp-token')).toBeNull();
  });

  test('expired exp → null even if active', async () => {
    const pastSec = Math.floor(Date.now() / 1000) - 60;
    stubFetch(() =>
      introspectResponse({ active: true, groups: ['celilo-admins'], exp: pastSec }),
    );
    expect(await verifier.scopeOf('idp-token')).toBeNull();
  });

  test('future exp → honored', async () => {
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    stubFetch(() =>
      introspectResponse({ active: true, groups: ['celilo-admins'], exp: futureSec }),
    );
    expect(await verifier.scopeOf('idp-token')).toBe(ADMIN_SCOPE);
  });

  test('non-2xx response → null (fail closed)', async () => {
    stubFetch(() => introspectResponse({ error: 'boom' }, 500));
    expect(await verifier.scopeOf('idp-token')).toBeNull();
  });

  test('fetch throws → null (fail closed)', async () => {
    stubFetch(() => {
      throw new Error('connection refused');
    });
    expect(await verifier.scopeOf('idp-token')).toBeNull();
  });

  test('malformed body (no active field) → null', async () => {
    stubFetch(() => introspectResponse({ sub: 'alice' }));
    expect(await verifier.scopeOf('idp-token')).toBeNull();
  });

  test('empty header → null without calling the idp', async () => {
    let called = false;
    stubFetch(() => {
      called = true;
      return introspectResponse({ active: true, groups: ['celilo-admins'] });
    });
    expect(await verifier.scopeOf('')).toBeNull();
    expect(called).toBe(false);
  });

  test('authenticates with HTTP Basic client creds; sends the token in the body', async () => {
    let seenAuth = '';
    let seenBody = '';
    stubFetch((_url, init) => {
      seenAuth = new Headers(init.headers).get('Authorization') ?? '';
      seenBody = String(init.body ?? '');
      return introspectResponse({ active: true, groups: ['celilo-admins'] });
    });
    await verifier.scopeOf('Bearer the-token');
    const expected = `Basic ${Buffer.from('celilo-registry:super-secret').toString('base64')}`;
    expect(seenAuth).toBe(expected);
    expect(seenBody).toContain('token=the-token');
  });

  test('does not log the token or client secret on failure', async () => {
    const logs: string[] = [];
    const realErr = console.error;
    console.error = (...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    };
    try {
      stubFetch(() => {
        throw new Error('boom');
      });
      await verifier.scopeOf('Bearer top-secret-token');
    } finally {
      console.error = realErr;
    }
    const joined = logs.join('\n');
    expect(joined).not.toContain('top-secret-token');
    expect(joined).not.toContain('super-secret');
  });
});

describe('IntrospectionVerifier.identify (ce-1ch)', () => {
  const verifier = new IntrospectionVerifier(CONFIG);

  test('admin-group member → isAdmin, group=adminGroup', async () => {
    stubFetch(() => introspectResponse({ active: true, sub: 'alice', groups: ['celilo-admins'] }));
    expect(await verifier.identify('Bearer t')).toEqual({
      sub: 'alice',
      isAdmin: true,
      isPublisher: false,
      group: 'celilo-admins',
    });
  });

  test('publisher-group member → isPublisher, group=publisherGroup', async () => {
    stubFetch(() => introspectResponse({ active: true, sub: 'bob', groups: ['celilo-authors'] }));
    expect(await verifier.identify('Bearer t')).toEqual({
      sub: 'bob',
      isAdmin: false,
      isPublisher: true,
      group: 'celilo-authors',
    });
  });

  test('member of neither publish group → verified but no group', async () => {
    stubFetch(() => introspectResponse({ active: true, sub: 'carol', groups: ['users'] }));
    expect(await verifier.identify('Bearer t')).toEqual({
      sub: 'carol',
      isAdmin: false,
      isPublisher: false,
      group: undefined,
    });
  });

  test('admin with no sub → identified (admins publish without an ownership anchor)', async () => {
    stubFetch(() => introspectResponse({ active: true, groups: ['celilo-admins'] }));
    expect(await verifier.identify('Bearer t')).toEqual({
      sub: undefined,
      isAdmin: true,
      isPublisher: false,
      group: 'celilo-admins',
    });
  });

  test('active:false → null (fail closed)', async () => {
    stubFetch(() => introspectResponse({ active: false }));
    expect(await verifier.identify('Bearer t')).toBeNull();
  });

  test('expired exp → null even if active', async () => {
    const pastSec = Math.floor(Date.now() / 1000) - 60;
    stubFetch(() =>
      introspectResponse({ active: true, sub: 'alice', groups: ['celilo-admins'], exp: pastSec }),
    );
    expect(await verifier.identify('Bearer t')).toBeNull();
  });

  test('admin group is configurable, not a literal', async () => {
    const custom = new IntrospectionVerifier({ ...CONFIG, adminGroup: 'ops', publisherGroup: 'devs' });
    stubFetch(() => introspectResponse({ active: true, sub: 'dan', groups: ['ops'] }));
    const id = await custom.identify('Bearer t');
    expect(id?.isAdmin).toBe(true);
    expect(id?.group).toBe('ops');
  });
});
