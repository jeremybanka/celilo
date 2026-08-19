/**
 * wireguard-manager — entry point.
 *
 * Serves the enrollment UI and the API in front of a SQLite device store.
 *
 * Every value below is required and none has a fallback. A default token would
 * be a shared secret published in a git repository; a default pool would
 * allocate addresses out of a range the tunnel does not route; a default issuer
 * would point the login at nothing. Each of those fails silently and late, so
 * the process refuses to start instead.
 */

import { AUTH_CALLBACK, type TunnelParameters, handleRequest } from './api';
import { type OidcConfig, createOidcRuntime } from './auth';
import { poolBounds } from './pool';
import { DeviceStore } from './store';
// EMBEDDED, not read from disk. This ships as a single-file
// `bun build --compile` binary, and inside one `import.meta.url` resolves into
// the BUNDLED filesystem (`/$bunfs/root/`) rather than the directory the binary
// sits in. Reading the page at runtime therefore crash-looped on
// `ENOENT: /$bunfs/root/ui.html` even though Ansible had placed the file
// correctly beside the binary — the process could not see its own asset, and
// the only symptom upstream was a health check reporting the app unreachable.
// A text import resolves at BUILD time, so the page travels inside the binary
// and a dev run (`bun run src/index.ts`) still works unchanged.
//
// The file is `.txt` rather than `.html`, and the extension is doing real work:
// Bun types EVERY `*.html` import as `HTMLBundle` — its bundler entry-point
// type — regardless of `with { type: 'text' }`, so importing it as HTML gives
// `Argument of type 'HTMLBundle' is not assignable to parameter of type
// 'string'`. Renaming is the only fix here that needs no cast and no
// `@ts-expect-error`; the content is still HTML.
import ui from './ui.page.txt' with { type: 'text' };

export interface ServerConfig {
  port: number;
  dbPath: string;
  clientPool: string;
  reconcileToken: string;
  /** How the app authenticates people (design D1/D5). */
  oidc: OidcConfig;
  /** The idp group whose members may enroll (design D3). */
  adminGroup: string;
  /** Served to the browser so it can render the downloadable config. */
  endpoint: string;
  serverPublicKey: string;
  allowedIps: string[];
  dns?: string;
  persistentKeepalive?: number;
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `wireguard-manager: ${name} is not set. It has no default: a guessed value here fails at connection time, far from the cause.`,
    );
  }
  return value;
}

/**
 * A CIDR, checked AT STARTUP rather than when someone first clicks.
 *
 * `allocateAddress` would reject a malformed pool anyway, but at request time
 * and as a 507 — which reads as "the pool is full" when the pool is in fact
 * unparseable. Refusing to start says which variable is wrong, once, to whoever
 * deployed it, instead of once per user to people who cannot fix it.
 */
function requireCidr(name: string): string {
  const value = required(name);
  try {
    poolBounds(value);
  } catch (cause) {
    throw new Error(
      `wireguard-manager: ${name} is not a CIDR (got ${JSON.stringify(value)}). It must be the range the VPN provider reserved for this app to allocate from — \`celilo module config get wireguard client_pool\`.`,
      { cause },
    );
  }
  return value;
}

export function configFromEnvironment(): ServerConfig {
  return {
    port: Number(process.env.PORT ?? 3000),
    dbPath: process.env.DB_PATH ?? '/var/lib/wireguard-manager/devices.db',
    clientPool: requireCidr('CLIENT_POOL'),
    reconcileToken: required('RECONCILE_TOKEN'),
    oidc: {
      issuer: required('OIDC_ISSUER'),
      clientId: required('OIDC_CLIENT_ID'),
      clientSecret: required('OIDC_CLIENT_SECRET'),
      redirectUri: required('OIDC_REDIRECT_URI'),
    },
    adminGroup: required('ADMIN_GROUP'),
    endpoint: required('VPN_ENDPOINT'),
    serverPublicKey: required('VPN_SERVER_PUBLIC_KEY'),
    // The managed zones, never 0.0.0.0/0 — see `renderClientConfig`.
    allowedIps: required('VPN_ALLOWED_IPS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    dns: process.env.VPN_DNS || undefined,
    persistentKeepalive: process.env.VPN_KEEPALIVE ? Number(process.env.VPN_KEEPALIVE) : undefined,
  };
}

/** What the browser needs to assemble a config. No secrets: all of it is public. */
export function tunnelParameters(config: ServerConfig): TunnelParameters {
  return {
    endpoint: config.endpoint,
    serverPublicKey: config.serverPublicKey,
    allowedIps: config.allowedIps,
    dns: config.dns,
    persistentKeepalive: config.persistentKeepalive,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function startServer(config: ServerConfig, ui: string): ReturnType<typeof Bun.serve> {
  const store = new DeviceStore(config.dbPath);
  const oidc = createOidcRuntime(config.oidc);

  return Bun.serve({
    port: config.port,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);

      // The page itself is served to ANYONE, and `/auth/callback` serves the
      // same page — it carries no secrets, only markup and the JS that runs the
      // login. Requiring a token to fetch the thing that obtains a token is the
      // circle this app spent its first release stuck in.
      if (
        url.pathname === '/' ||
        url.pathname === '/index.html' ||
        url.pathname === AUTH_CALLBACK
      ) {
        return new Response(ui, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }

      // Where to send the browser to sign in. Public by necessity and by
      // nature: an authorization endpoint, a client id and a redirect URI are
      // all visible in the address bar the moment a login starts.
      if (url.pathname === '/auth/config' && req.method === 'GET') {
        try {
          return json(await oidc.loginConfig());
        } catch (error) {
          // 503 rather than 500: the app is fine, the identity provider is not
          // reachable, and that is a state that resolves on its own.
          return json({ error: error instanceof Error ? error.message : String(error) }, 503);
        }
      }

      // The code-for-token swap. It lives here rather than in the page because
      // the OIDC client is confidential: the client secret is on this box and
      // must not be shipped to a browser. PKCE still runs — the verifier is
      // generated in the tab and presented here.
      if (url.pathname === '/auth/token' && req.method === 'POST') {
        const body = (await req.json().catch(() => null)) as {
          code?: string;
          codeVerifier?: string;
        } | null;
        if (!body?.code || !body.codeVerifier) {
          return json({ error: 'code and codeVerifier are required' }, 400);
        }
        try {
          const { accessToken, expiresIn } = await oidc.exchange({
            code: body.code,
            codeVerifier: body.codeVerifier,
          });
          return json({ accessToken, expiresIn });
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : String(error) }, 502);
        }
      }

      return handleRequest(
        {
          store,
          clientPool: config.clientPool,
          reconcileToken: config.reconcileToken,
          authenticate: oidc.authenticate,
          adminGroup: config.adminGroup,
          tunnel: tunnelParameters(config),
        },
        req,
      );
    },
  });
}

if (import.meta.main) {
  const config = configFromEnvironment();
  startServer(config, ui);
  console.log(`wireguard-manager listening on :${config.port}`);
}
