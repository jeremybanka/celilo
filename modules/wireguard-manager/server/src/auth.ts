/**
 * Who is calling, decided by the app itself.
 *
 * This module used to trust an `X-Forwarded-User` header set by an
 * authenticating ingress. No such ingress was ever built: `caddy-internal`
 * renders a bare `reverse_proxy`, so the header was both absent (nobody could
 * log in) and forgeable (anyone who could reach the host could claim to be
 * anyone). Design `wireguard-manager-app-oidc` D1/D5 replaces it with the app
 * running the OIDC authorization-code + PKCE flow and verifying the resulting
 * ACCESS token against the issuer's JWKS.
 *
 * ⚠️ The bearer must be a signed JWT, never an authentik API token. An API
 * token is opaque, `jwtVerify` rejects it, and lunacycle's smoke handler "had
 * never once succeeded as a result" — recorded in D5 so this module does not
 * rediscover it.
 *
 * No cookie and no server-side session: the page is self-contained client-side
 * JS, so the token can live in the tab and every `/api/*` call carries it. A
 * session store on the box that hands out fleet access is state we would rather
 * not have.
 */

import { type JWTPayload, createRemoteJWKSet, jwtVerify } from 'jose';

export interface OidcConfig {
  /**
   * The issuer, exactly as it appears in the `iss` claim — for authentik,
   * `https://auth.<domain>/application/o/<application-slug>/`.
   */
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Must match a redirect URI registered on the OIDC client. */
  redirectUri: string;
}

/** The subset of the discovery document this app acts on. */
export interface OidcEndpoints {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  /**
   * RP-initiated logout. OPTIONAL because it is optional in the spec — a
   * provider that omits it leaves the page with a local sign-out only, which
   * the page says out loud rather than pretending otherwise.
   */
  end_session_endpoint?: string;
}

/** An authenticated caller. `groups` drives the D3 enrollment gate. */
export interface Identity {
  person: string;
  groups: string[];
}

/**
 * Discovery rather than string surgery on the issuer.
 *
 * authentik serves the authorize and token endpoints at `/application/o/...`,
 * one level ABOVE the per-application issuer, so deriving them by trimming the
 * issuer means encoding one provider's URL layout in this app. The well-known
 * document is the provider telling us, and it is the same URL forgejo's setup
 * hook already builds.
 */
export async function discover(
  issuer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OidcEndpoints> {
  const url = `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(
      `wireguard-manager: OIDC discovery failed at ${url} (HTTP ${response.status}). OIDC_ISSUER must be the per-application issuer the idp published.`,
    );
  }
  const document = (await response.json()) as Partial<OidcEndpoints>;
  if (!document.authorization_endpoint || !document.token_endpoint || !document.jwks_uri) {
    throw new Error(
      `wireguard-manager: the discovery document at ${url} is missing an endpoint this app needs (authorization_endpoint, token_endpoint, jwks_uri).`,
    );
  }
  return {
    authorization_endpoint: document.authorization_endpoint,
    token_endpoint: document.token_endpoint,
    jwks_uri: document.jwks_uri,
    end_session_endpoint: document.end_session_endpoint,
  };
}

/**
 * The identity in a verified token.
 *
 * `preferred_username` and not `sub`: authentik's `sub_mode` is
 * `hashed_user_id`, so `sub` is a per-application hash that no operator can
 * read back to a person — and this app's device list is something a person has
 * to recognise as theirs.
 */
export function identityFrom(payload: JWTPayload): Identity {
  const person = payload.preferred_username;
  if (typeof person !== 'string' || !person) {
    throw new Error(
      'the token carries no `preferred_username` claim, so there is nobody to attribute a device to. The OIDC client needs the `profile` scope.',
    );
  }
  const raw = payload.groups;
  // An absent `groups` claim is NOT an empty group list: it means the client
  // was provisioned without the `groups` scope, and treating it as "member of
  // nothing" would report a configuration fault as an ordinary refusal.
  if (!Array.isArray(raw)) {
    throw new Error(
      'the token carries no `groups` claim, so membership of the enrollment group cannot be checked. The OIDC client needs the `groups` scope.',
    );
  }
  return { person, groups: raw.filter((g): g is string => typeof g === 'string') };
}

/** Reads `Authorization: Bearer <token>`, or null. */
export function bearerOf(req: Request): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '');
  return match ? match[1] : null;
}

/** Verifies a bearer token and says who it belongs to, or null. */
export type Authenticator = (req: Request) => Promise<Identity | null>;

/** What the page needs to start a login. All of it is public. */
export interface LoginConfig {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  /** Absent when the provider published no `end_session_endpoint`. */
  endSessionEndpoint?: string;
}

/**
 * `groups` is what the D3 gate reads and `profile` is what carries
 * `preferred_username`; neither is optional for this app.
 */
const SCOPE = 'openid profile groups';

export interface OidcRuntime {
  loginConfig(): Promise<LoginConfig>;
  authenticate: Authenticator;
  exchange(exchange: TokenExchange): Promise<{ accessToken: string; expiresIn?: number }>;
}

/**
 * The live OIDC side of the app, with discovery done LAZILY.
 *
 * Discovering at startup would couple this process's ability to bind a port to
 * the idp being up at that instant — and `on_install` restarts this unit the
 * moment it has written the credentials, which is exactly when authentik may
 * still be settling. Deferring it means the app starts, serves its page, and
 * answers the health probe; only a login needs the idp, which is honest.
 *
 * A failed discovery clears the cache so the next request retries. A promise
 * memoised without that would make one bad moment permanent.
 */
export function createOidcRuntime(
  config: OidcConfig,
  fetchImpl: typeof fetch = fetch,
): OidcRuntime {
  let discovered: Promise<OidcEndpoints> | undefined;
  const endpoints = (): Promise<OidcEndpoints> => {
    if (!discovered) {
      discovered = discover(config.issuer, fetchImpl).catch((error) => {
        discovered = undefined;
        throw error;
      });
    }
    return discovered;
  };

  // Built once per jwks_uri: `createRemoteJWKSet` does its own caching and
  // rate-limiting of key fetches, which a per-request instance would discard.
  let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

  return {
    async loginConfig(): Promise<LoginConfig> {
      const { authorization_endpoint, end_session_endpoint } = await endpoints();
      return {
        authorizationEndpoint: authorization_endpoint,
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        scope: SCOPE,
        endSessionEndpoint: end_session_endpoint,
      };
    },

    async authenticate(req: Request): Promise<Identity | null> {
      const token = bearerOf(req);
      if (!token) return null;
      try {
        const resolved = await endpoints();
        if (!jwks) jwks = createRemoteJWKSet(new URL(resolved.jwks_uri));
        // ISSUER is checked; AUDIENCE deliberately is not. The issuer here is
        // PER-APPLICATION (`.../application/o/<slug>/`), so a token minted for
        // another application on the same provider already fails this check —
        // an `aud` check would add nothing and would silently reject every
        // login if the provider populated `aud` differently than assumed.
        // Expiry and signature are jwtVerify's own defaults.
        const { payload } = await jwtVerify(token, jwks, { issuer: config.issuer });
        return identityFrom(payload);
      } catch {
        // An expired or malformed token is the ordinary state of a tab left
        // open overnight; the caller turns null into a 401 the page logs in
        // from again.
        return null;
      }
    },

    async exchange(exchange: TokenExchange) {
      return exchangeCode(config, await endpoints(), exchange, fetchImpl);
    },
  };
}

export interface TokenExchange {
  code: string;
  codeVerifier: string;
}

/**
 * Swap an authorization code for an access token, SERVER-side.
 *
 * The OIDC client is confidential, so the exchange needs `client_secret` —
 * which is why this hop exists at all rather than the page finishing the flow
 * itself. PKCE still applies: the verifier never leaves the browser until it is
 * presented here, so a stolen code alone is not enough.
 */
export async function exchangeCode(
  config: OidcConfig,
  endpoints: OidcEndpoints,
  exchange: TokenExchange,
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; expiresIn?: number }> {
  const response = await fetchImpl(endpoints.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: exchange.code,
      redirect_uri: config.redirectUri,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code_verifier: exchange.codeVerifier,
    }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };
  if (!body.access_token) {
    throw new Error(
      `token exchange failed (HTTP ${response.status}): ${body.error_description ?? body.error ?? 'no access_token in the response'}`,
    );
  }
  return { accessToken: body.access_token, expiresIn: body.expires_in };
}
