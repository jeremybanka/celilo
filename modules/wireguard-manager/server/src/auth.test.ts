import { describe, expect, test } from 'bun:test';
import {
  type OidcConfig,
  type OidcEndpoints,
  bearerOf,
  createOidcRuntime,
  discover,
  exchangeCode,
  identityFrom,
} from './auth';

const ISSUER = 'https://auth.example.org/application/o/wireguard-manager/';

const CONFIG: OidcConfig = {
  issuer: ISSUER,
  clientId: 'wireguard-manager-web',
  clientSecret: 'client-secret-value',
  redirectUri: 'https://vpn.example.org/auth/callback',
};

const ENDPOINTS: OidcEndpoints = {
  authorization_endpoint: 'https://auth.example.org/application/o/authorize/',
  token_endpoint: 'https://auth.example.org/application/o/token/',
  jwks_uri: `${ISSUER}jwks/`,
};

/** A `fetch` that answers a fixed map of URLs and records what it was asked. */
function stubFetch(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; body?: string }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? String(init.body) : undefined });
    const route = routes[url];
    if (!route) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const DISCOVERY_URL = `${ISSUER.replace(/\/$/, '')}/.well-known/openid-configuration`;

describe('discover', () => {
  test('reads the endpoints from the provider rather than deriving them', async () => {
    const { impl } = stubFetch({ [DISCOVERY_URL]: { body: ENDPOINTS } });
    expect(await discover(ISSUER, impl)).toEqual(ENDPOINTS);
  });

  test('names the URL it could not read', async () => {
    const { impl } = stubFetch({ [DISCOVERY_URL]: { status: 500, body: {} } });
    expect(discover(ISSUER, impl)).rejects.toThrow(DISCOVERY_URL);
  });

  /**
   * A document missing `jwks_uri` would otherwise surface much later, as every
   * login failing signature verification for no stated reason.
   */
  test('refuses a document that is missing an endpoint this app needs', async () => {
    const { impl } = stubFetch({
      [DISCOVERY_URL]: { body: { authorization_endpoint: 'x', token_endpoint: 'y' } },
    });
    expect(discover(ISSUER, impl)).rejects.toThrow(/jwks_uri/);
  });

  /**
   * The sign-out button degrades to a local token wipe without this, and a
   * local wipe is indistinguishable from a working logout until someone
   * reloads and finds themselves still signed in.
   */
  test('carries `end_session_endpoint` through, so sign-out can end the idp session', async () => {
    const endSession = `${ISSUER}end-session/`;
    const { impl } = stubFetch({
      [DISCOVERY_URL]: { body: { ...ENDPOINTS, end_session_endpoint: endSession } },
    });
    expect((await discover(ISSUER, impl)).end_session_endpoint).toBe(endSession);
  });

  test('a provider that publishes no `end_session_endpoint` is not an error', async () => {
    const { impl } = stubFetch({ [DISCOVERY_URL]: { body: ENDPOINTS } });
    expect((await discover(ISSUER, impl)).end_session_endpoint).toBeUndefined();
  });
});

describe('identityFrom', () => {
  test('takes the person from `preferred_username`, not `sub`', () => {
    // authentik's `sub_mode` is `hashed_user_id`, so `sub` is a per-application
    // hash no operator can read back to a person.
    const identity = identityFrom({
      sub: 'e3b0c44298fc1c14',
      preferred_username: 'peba',
      groups: ['vpn-administrators', 'everyone'],
    });
    expect(identity).toEqual({ person: 'peba', groups: ['vpn-administrators', 'everyone'] });
  });

  test('refuses a token with no `preferred_username` — nobody to attribute a device to', () => {
    expect(() => identityFrom({ sub: 'x', groups: [] })).toThrow(/profile/);
  });

  /**
   * The dangerous reading. An absent `groups` claim means the client was
   * provisioned without the scope; treating it as "member of nothing" would
   * report a configuration fault as an ordinary refusal, and treating it as
   * "member of everything" would open the fleet.
   */
  test('refuses a token with no `groups` claim rather than assuming either way', () => {
    expect(() => identityFrom({ sub: 'x', preferred_username: 'peba' })).toThrow(/groups/);
  });

  test('drops non-string group entries rather than carrying them into the gate', () => {
    const identity = identityFrom({
      preferred_username: 'peba',
      groups: ['vpn-administrators', 42, null],
    });
    expect(identity.groups).toEqual(['vpn-administrators']);
  });
});

describe('bearerOf', () => {
  test.each([
    ['Bearer abc.def.ghi', 'abc.def.ghi'],
    ['bearer abc.def.ghi', 'abc.def.ghi'],
  ])('reads %s', (header, expected) => {
    expect(bearerOf(new Request('http://app/', { headers: { authorization: header } }))).toBe(
      expected,
    );
  });

  test.each([['Basic abc'], [''], ['Bearer']])('rejects %s', (header) => {
    const req = new Request('http://app/', header ? { headers: { authorization: header } } : {});
    expect(bearerOf(req)).toBeNull();
  });
});

describe('exchangeCode', () => {
  test('presents the client secret and the PKCE verifier', async () => {
    const { impl, calls } = stubFetch({
      [ENDPOINTS.token_endpoint]: { body: { access_token: 'jwt-value', expires_in: 3600 } },
    });
    const result = await exchangeCode(
      CONFIG,
      ENDPOINTS,
      { code: 'the-code', codeVerifier: 'the-verifier' },
      impl,
    );
    expect(result).toEqual({ accessToken: 'jwt-value', expiresIn: 3600 });

    const sent = new URLSearchParams(calls[0].body ?? '');
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('code')).toBe('the-code');
    expect(sent.get('code_verifier')).toBe('the-verifier');
    expect(sent.get('client_secret')).toBe(CONFIG.clientSecret);
    expect(sent.get('redirect_uri')).toBe(CONFIG.redirectUri);
  });

  test("reports the provider's own reason rather than a bare status", async () => {
    const { impl } = stubFetch({
      [ENDPOINTS.token_endpoint]: {
        status: 400,
        body: { error: 'invalid_grant', error_description: 'the code has expired' },
      },
    });
    expect(
      exchangeCode(CONFIG, ENDPOINTS, { code: 'stale', codeVerifier: 'v' }, impl),
    ).rejects.toThrow(/the code has expired/);
  });
});

describe('createOidcRuntime', () => {
  test('discovers once and reuses it', async () => {
    const { impl, calls } = stubFetch({ [DISCOVERY_URL]: { body: ENDPOINTS } });
    const runtime = createOidcRuntime(CONFIG, impl);
    await runtime.loginConfig();
    const login = await runtime.loginConfig();

    expect(calls.filter((c) => c.url === DISCOVERY_URL)).toHaveLength(1);
    expect(login).toEqual({
      authorizationEndpoint: ENDPOINTS.authorization_endpoint,
      clientId: CONFIG.clientId,
      redirectUri: CONFIG.redirectUri,
      scope: 'openid profile groups',
    });
  });

  /** What the page's sign-out button reads to decide it can end the session. */
  test('publishes the logout endpoint to the page when the provider has one', async () => {
    const endSession = `${ISSUER}end-session/`;
    const { impl } = stubFetch({
      [DISCOVERY_URL]: { body: { ...ENDPOINTS, end_session_endpoint: endSession } },
    });
    const login = await createOidcRuntime(CONFIG, impl).loginConfig();
    expect(login.endSessionEndpoint).toBe(endSession);
  });

  /**
   * `on_install` restarts this unit the moment it has written the credentials,
   * which is exactly when authentik may still be settling. A promise memoised
   * without clearing on failure would make one bad moment permanent.
   */
  test('retries discovery after a failure instead of caching it forever', async () => {
    let attempts = 0;
    const impl = (async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(DISCOVERY_URL);
      attempts++;
      if (attempts === 1) return new Response('down', { status: 503 });
      return new Response(JSON.stringify(ENDPOINTS), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const runtime = createOidcRuntime(CONFIG, impl);
    await expect(runtime.loginConfig()).rejects.toThrow(/discovery failed/);
    expect((await runtime.loginConfig()).authorizationEndpoint).toBe(
      ENDPOINTS.authorization_endpoint,
    );
    expect(attempts).toBe(2);
  });

  test('a request with no bearer is nobody, without reaching the idp at all', async () => {
    const { impl, calls } = stubFetch({});
    const runtime = createOidcRuntime(CONFIG, impl);
    expect(await runtime.authenticate(new Request('http://app/api/me/devices'))).toBeNull();
    expect(calls).toHaveLength(0);
  });

  /**
   * The trap D5 records: an authentik API token is opaque, carries no
   * signature, and lunacycle's smoke handler "had never once succeeded as a
   * result". It must be refused, not treated as an identity.
   */
  test('refuses an opaque API token rather than believing it', async () => {
    const { impl } = stubFetch({ [DISCOVERY_URL]: { body: ENDPOINTS } });
    const runtime = createOidcRuntime(CONFIG, impl);
    const req = new Request('http://app/api/me/devices', {
      headers: { authorization: 'Bearer AnOpaqueAuthentikApiTokenWithNoSignature' },
    });
    expect(await runtime.authenticate(req)).toBeNull();
  });
});
