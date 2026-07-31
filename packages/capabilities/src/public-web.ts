/**
 * @celilo/capabilities - public_web capability implementation
 *
 * Framework-owned implementation of route registration, static asset
 * upload, and Caddyfile generation. Modules declare they provide
 * public_web but the implementation lives here.
 *
 * DB access is via injected RouteOps — no direct database imports.
 */

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DnsInternalCapability } from './dns-internal';
import type { DnsRegistrarCapability } from './dns-registrar';
import { MissingProviderInputError } from './errors';
import { wrapWithLogging } from './logging';
import type { HookLogger, RouteOps, WebRoute } from './types';
import { isHostnameInAnyDomain, resolveDomain, shellEscape } from './utils';

// --- Route validation ---

/**
 * Derive a deterministic slug from the (moduleId, path) pair.
 *
 * Why this exists (HOOK_API_V2 Phase 5 / D5): the `slug` column on
 * `web_routes` is what the Caddyfile generator uses for `/srv/www/<slug>`,
 * but we no longer want it in the public API. We pick a slug per route by
 * deriving it from the path: `/lunacycle` → `lunacycle`,
 * `/lunacycle/admin` → `lunacycle-admin`. The root path falls back to the
 * module ID. Cross-module path conflicts are caught by path-uniqueness
 * checks before this function ever produces a duplicate slug.
 */
export function deriveSlugFromPath(moduleId: string, path: string): string {
  if (!path || path === '/') return moduleId;
  return path.replace(/^\//, '').replace(/\//g, '-');
}

// `isHostnameInAnyDomain` lives in `./utils.ts` now alongside the
// shared `resolveDomain` helper. We re-export to keep existing
// import paths working.
export { isHostnameInAnyDomain, resolveDomain };

export interface RegisterRouteRequest {
  type: 'static' | 'reverse_proxy';
  path: string;
  /**
   * FQDN to serve this route under (e.g. "auth.iamtheinternet.org" or
   * "celilo.computer"). Must be one of caddy's configured hostnames —
   * a hostname caddy doesn't yet serve triggers the cross-module
   * ensure interview against caddy. Defaults to caddy's first
   * configured hostname when omitted.
   */
  hostname?: string;
  targetHost?: string;
  targetPort?: number;
  websocket?: boolean;
}

export interface UploadStaticAssetsRequest {
  /** Path that was registered via register_route — used to find the route. */
  path: string;
  sourceDir: string;
}

export interface RegisterRouteResult {
  success: boolean;
  caddyPath?: string;
}

export interface UploadStaticAssetsResult {
  success: boolean;
  filesUploaded: number;
  contentHash: string;
}

// --- Higher-level operations (HOOK_API_V2 Phase 4 / D4) ---
//
// These compose the primitives above into single calls that match how
// modules actually publish web assets. The motivation: lunacycle's
// `setup-web.ts` was eight lines of plumbing for each route — register,
// hand-write a config.js, upload, repeat. The high-level form collapses
// that into one call per logical site.
//
// `moduleId` and `slug` are still on the request types here — Phase 5
// removes them by capturing `moduleId` in a closure at factory time.

/**
 * Build-time configuration injected into a static site as
 * `window.__MODULE_CONFIG__`. Values must be JSON-serializable
 * primitives so the framework can write a tiny `config.js` file into
 * the upload directory before tarring it up.
 *
 * The frontend reads it via:
 *
 * ```typescript
 * declare global {
 *   interface Window {
 *     __MODULE_CONFIG__: { AUTHENTIK_URL: string; CLIENT_ID: string };
 *   }
 * }
 * ```
 */
export type ClientConfig = Record<string, string | number | boolean>;

export interface PublishStaticSiteRequest {
  /** The URL path where the site is served, e.g. "/lunacycle" */
  path: string;
  /** Absolute path on the Celilo host to the directory to upload */
  sourceDir: string;
  /**
   * Build-time config to inject into the site as `window.__MODULE_CONFIG__`.
   * If provided, the framework writes a `config.js` file into `sourceDir`
   * before uploading. Omit if your site serves its config differently or
   * if you want to write your own file before calling.
   */
  clientConfig?: ClientConfig;
  /**
   * FQDN to serve this site under (e.g. "celilo.computer"). Must be
   * one of caddy's configured hostnames; defaults to the first one
   * when omitted.
   */
  hostname?: string;
  /**
   * Accepted and IGNORED by Caddy. It exists here so a consumer written as
   * `(capabilities.external_web ?? capabilities.public_web).publishStaticSite({…})`
   * type-checks against an object literal — `external_web` honours it by
   * writing a route-scoped SPA fallback (see `external-web.ts`), and caddy's
   * generated `try_files` already falls back to `/index.html`. A future Caddy
   * change could make the flag switch that fallback off.
   */
  spaFallback?: boolean;
}

export interface PublishStaticSiteResult {
  success: boolean;
  path: string;
  filesUploaded: number;
  contentHash: string;
}

export interface RegisterReverseProxyRequest {
  /** The URL path that proxies to the backend, e.g. "/lunacycle/api" */
  path: string;
  /** Backend host (typically the consuming module's target_ip) */
  targetHost: string;
  /** Backend port */
  targetPort: number;
  /** Pass true if the backend speaks WebSockets on this path */
  websocket?: boolean;
  /**
   * FQDN to serve this proxy under (e.g. "auth.iamtheinternet.org").
   * Must be one of caddy's configured hostnames; defaults to the
   * first one when omitted.
   */
  hostname?: string;
}

export interface RegisterReverseProxyResult {
  success: boolean;
  path: string;
}

/**
 * Public interface exposed by the `public_web` capability to consuming modules.
 *
 * This is the shape that `context.capabilities.public_web` has in a hook
 * script. Consumers import this type via `@celilo/capabilities` rather
 * than redeclaring it locally.
 *
 * `public_web` OWNS public reachability for the routes it registers (#328):
 * registering a route on a new hostname makes it served AND publicly
 * resolvable (public A record via the deployed `dns_registrar`, pointed at
 * caddy's firewall external IP) AND internally resolvable (via `dns_internal`
 * when a resolver is deployed) — from one deploy. Consumers therefore need
 * only `requires: public_web`; you do NOT `requires: dns_registrar` just to
 * reach clients (public_web reaches the registrar itself). This DNS wiring is
 * AUTHORITATIVE and LOUD (#328 / ce-phz): if a route's hostname can't be made
 * reachable, the registering call THROWS and fails the deploy — it never
 * reports a success that didn't reach clients ("served but silently
 * unreachable" is the anti-pattern it closes).
 */
export interface PublicWebCapability {
  /**
   * The first entry of caddy's configured hostnames — the canonical
   * default. Helpers like `subdomainOf` use this to construct
   * sibling FQDNs (e.g. `auth.<parent of defaultHostname>`).
   */
  readonly defaultHostname: string;
  /**
   * Higher-level: register a static site route + inject optional
   * `config.js` + upload assets, all in one call. Prefer this over
   * `register_route` + `upload_static_assets` for new modules.
   */
  publishStaticSite(request: PublishStaticSiteRequest): Promise<PublishStaticSiteResult>;
  /**
   * Higher-level: register a reverse-proxy route to a backend service.
   * Prefer this over `register_route` for new modules.
   */
  registerReverseProxy(request: RegisterReverseProxyRequest): Promise<RegisterReverseProxyResult>;
  /**
   * Primitive: register a single route. For a new hostname this also wires
   * public + internal DNS authoritatively (see the interface note above):
   * it throws and fails the deploy if the hostname can't be made reachable.
   */
  register_route(request: RegisterRouteRequest): Promise<RegisterRouteResult>;
  /** Primitive: upload static assets for an already-registered route. */
  upload_static_assets(request: UploadStaticAssetsRequest): Promise<UploadStaticAssetsResult>;
  /** Unregister every route owned by THIS module (the one captured at factory time). */
  unregister_routes(): Promise<void>;
  /** Returns the IP address of the Caddy server (for SSH-based health checks). */
  getServerIp(): Promise<string>;
}

interface ValidationResult {
  valid: boolean;
  errors: string[];
}

function validatePathString(path: string): string[] {
  const errors: string[] = [];
  if (!path) {
    errors.push('Path is required');
    return errors;
  }
  if (!path.startsWith('/')) errors.push('Path must start with /');
  if (path.length > 1 && path.endsWith('/')) errors.push('Path must not have a trailing slash');
  if (path.includes('//')) errors.push('Path must not contain double slashes');
  return errors;
}

function validatePortNumber(port: number | undefined | null): string[] {
  if (port === undefined || port === null) {
    return ['targetPort is required'];
  }
  if (port < 1 || port > 65535) {
    return ['targetPort must be between 1 and 65535'];
  }
  return [];
}

/**
 * Reject unknown properties on capability requests. TypeScript's
 * excess-property check fires only at the literal-object boundary, so
 * once a request crosses any indirection (helper builder, spread, cross-
 * package call) typo'd keys like `customDomain` slip through structural
 * typing and get silently ignored at runtime — leading to subtle bugs
 * (a route landing on the wrong hostname, etc.). Validators run on
 * every public-web request, so this is the natural place to enforce
 * "no extras". Returns an error list so it composes with the existing
 * field-by-field checks.
 */
function rejectUnknownKeys(
  request: Record<string, unknown>,
  allowed: readonly string[],
  contextLabel: string,
): string[] {
  const allowedSet = new Set<string>(allowed);
  const unknownKeys = Object.keys(request).filter((k) => !allowedSet.has(k));
  if (unknownKeys.length === 0) return [];
  return [
    `${contextLabel} has unknown ${unknownKeys.length === 1 ? 'field' : 'fields'}: ` +
      `${unknownKeys.join(', ')}. Valid fields: ${[...allowed].sort().join(', ')}.`,
  ];
}

const REGISTER_ROUTE_REQUEST_FIELDS = [
  'type',
  'path',
  'hostname',
  'targetHost',
  'targetPort',
  'websocket',
] as const;

const PUBLISH_STATIC_SITE_REQUEST_FIELDS = [
  'path',
  'sourceDir',
  'clientConfig',
  'hostname',
  'spaFallback',
] as const;

const REGISTER_REVERSE_PROXY_REQUEST_FIELDS = [
  'path',
  'targetHost',
  'targetPort',
  'websocket',
  'hostname',
] as const;

function validateRouteRequest(request: RegisterRouteRequest): ValidationResult {
  const errors: string[] = [];

  errors.push(
    ...rejectUnknownKeys(
      request as unknown as Record<string, unknown>,
      REGISTER_ROUTE_REQUEST_FIELDS,
      'register_route',
    ),
  );
  errors.push(...validatePathString(request.path));

  if (request.type === 'reverse_proxy') {
    if (!request.targetHost) errors.push('reverse_proxy route requires targetHost');
    errors.push(
      ...validatePortNumber(request.targetPort).map((m) =>
        m === 'targetPort is required' ? 'reverse_proxy route requires targetPort' : m,
      ),
    );
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a `publishStaticSite` request. Pure function — no side
 * effects, no filesystem checks (those happen at call time).
 */
export function validatePublishStaticSiteRequest(
  request: PublishStaticSiteRequest,
): ValidationResult {
  const errors: string[] = [];

  errors.push(
    ...rejectUnknownKeys(
      request as unknown as Record<string, unknown>,
      PUBLISH_STATIC_SITE_REQUEST_FIELDS,
      'publishStaticSite',
    ),
  );
  errors.push(...validatePathString(request.path));
  if (!request.sourceDir) errors.push('sourceDir is required');

  return { valid: errors.length === 0, errors };
}

/**
 * Validate a `registerReverseProxy` request. Pure function — no side
 * effects.
 */
export function validateRegisterReverseProxyRequest(
  request: RegisterReverseProxyRequest,
): ValidationResult {
  const errors: string[] = [];

  errors.push(
    ...rejectUnknownKeys(
      request as unknown as Record<string, unknown>,
      REGISTER_REVERSE_PROXY_REQUEST_FIELDS,
      'registerReverseProxy',
    ),
  );
  errors.push(...validatePathString(request.path));

  if (!request.targetHost) errors.push('targetHost is required');
  errors.push(...validatePortNumber(request.targetPort));

  return { valid: errors.length === 0, errors };
}

/**
 * Render a `ClientConfig` map as a `config.js` file body that assigns
 * `window.__MODULE_CONFIG__`. Pure function.
 *
 * Strings are JSON-escaped (handles quotes, backslashes, control chars).
 * Numbers and booleans round-trip via `JSON.stringify`. The output is
 * valid JavaScript regardless of value contents.
 *
 * The frontend reads it via:
 *
 * ```typescript
 * declare global {
 *   interface Window {
 *     __MODULE_CONFIG__: { ... };
 *   }
 * }
 * ```
 */
export function generateClientConfigJs(config: ClientConfig): string {
  const banner = '// Generated by Celilo publishStaticSite — do not edit.';
  const body = `window.__MODULE_CONFIG__ = ${JSON.stringify(config)};`;
  return `${banner}\n${body}\n`;
}

// --- Caddyfile generation ---

export interface CaddyfileConfig {
  /**
   * FQDNs this Caddy instance serves, in order. The first entry is the
   * canonical default — routes whose `hostname` is missing or null
   * attach to it. Each FQDN gets its own site block in the Caddyfile,
   * with its own TLS certificate.
   */
  hostnames: string[];
  email: string;
  acmeCa?: string;
}

/**
 * Render the full Caddyfile from the route table and caddy's hostname
 * list. One site block per hostname, longest-path-first within each
 * block. Hostnames with no routes still get a site block with a
 * "Caddy is running" default handler so health checks reaching the
 * raw FQDN don't 404.
 */
export function generateCaddyfile(routes: WebRoute[], config: CaddyfileConfig): string {
  // Zero hostnames is a legitimate state, not an error: it's what you get
  // after the last consumer is removed from a caddy with no extra_hostnames.
  // We render the global options block with no site blocks — caddy validates
  // and reloads that fine and simply serves nothing. Throwing here instead
  // left the PREVIOUS Caddyfile live, so an operator who removed their last
  // site would still be serving it.
  const defaultHostname = config.hostnames[0] ?? '';

  const routesByHostname = new Map<string, WebRoute[]>();
  for (const hostname of config.hostnames) {
    routesByHostname.set(hostname, []);
  }
  for (const route of routes) {
    const host = route.hostname || defaultHostname;
    const existing = routesByHostname.get(host);
    if (existing) {
      existing.push(route);
    } else {
      // Route's hostname isn't in the configured list. The capability
      // rejects this at register time; surfacing it here too keeps the
      // generator honest if a stale row sneaks through.
      routesByHostname.set(host, [route]);
    }
  }

  const globalLines = [`    email ${config.email}`];
  if (config.acmeCa) {
    globalLines.push(`    acme_ca ${config.acmeCa}`);
  }

  const lines = ['{', ...globalLines, '}', ''];

  for (const hostname of config.hostnames) {
    const hostRoutes = (routesByHostname.get(hostname) ?? []).slice().sort(
      (a, b) => b.path.length - a.path.length,
    );
    lines.push(...generateHostnameBlock(hostname, hostRoutes));
    lines.push('');
  }

  // Note: we deliberately do NOT emit a `:2019 { bind 127.0.0.1 }` block
  // here. Caddy's admin endpoint already listens on `localhost:2019` by
  // default and only accepts localhost-origin requests. Adding an empty
  // `:2019` server block creates a *second* TCP listener on 127.0.0.1:2019
  // via SO_REUSEPORT — admin API POSTs (e.g. from `caddy reload` /
  // `systemctl reload caddy`) then race between the admin handler and the
  // empty server, and "lost" connections silently no-op the reload while
  // exit codes still report success. Caused the long ACME-timeout chase
  // in the e2e suite.

  return lines.join('\n');
}

/**
 * Emit one Caddy site block for a hostname plus its routes. Empty
 * hostname (no routes) gets a default handler so the FQDN still
 * responds — useful for health probes and for catching misrouted
 * requests during development.
 */
function generateHostnameBlock(hostname: string, routes: WebRoute[]): string[] {
  const lines = [`${hostname} {`];

  for (const route of routes) {
    lines.push('');
    const block =
      route.type === 'static' ? generateStaticBlock(route) : generateReverseProxyBlock(route);
    lines.push(...block.map((line) => `    ${line}`));
  }

  if (routes.length === 0) {
    lines.push('');
    lines.push('    # Default handler');
    lines.push('    respond "Caddy reverse proxy is running"');
  }

  lines.push('}');
  return lines;
}

/**
 * Static site/asset block. Handles both root ("/" — e.g. a static site
 * that owns the entire hostname) and subpath ("/admin" — e.g. one
 * static asset bundle among several on the same hostname).
 */
function generateStaticBlock(route: WebRoute): string[] {
  // try_files order matters:
  //   1. {path}                — exact-file match (CSS, JS, image, etc.)
  //   2. {path}/index.html    — directory-with-index match (Astro's
  //                              `format: 'directory'` produces
  //                              `/docs/index.html` for a `/docs` route)
  //   3. /index.html           — SPA fallback (React/Vue/etc. that
  //                              hand off routing to client-side JS)
  // The earlier-shipped pattern was `{path} /index.html`, which
  // skipped step 2 and made every multi-page Astro route render the
  // root page (e.g., `celilo.computer/docs` served the homepage).
  // Cache-Control (ISS-0102): content-hashed bundles under /assets/* are
  // immutable (the hash changes every rebuild → safe to cache forever), but
  // index.html and the SPA fallback MUST be no-cache so a browser always
  // revalidates and never serves a stale index referencing deleted chunk
  // hashes — which throws "Importing a module script failed" in the SPA. The
  // two matchers are mutually exclusive so every response gets exactly one.
  const cacheLines = [
    '    @assets path /assets/*',
    '    @html not path /assets/*',
    '    header @assets Cache-Control "public, max-age=31536000, immutable"',
    '    header @html Cache-Control "no-cache"',
  ];
  if (route.path === '/') {
    return [
      `# ${route.slug} static site`,
      'handle {',
      `    root * /srv/www/${route.slug}`,
      ...cacheLines,
      '    try_files {path} {path}/index.html /index.html',
      '    file_server',
      '}',
    ];
  }
  return [
    `# ${route.slug} static assets`,
    `handle_path ${route.path}/* {`,
    `    root * /srv/www/${route.slug}`,
    ...cacheLines,
    '    try_files {path} {path}/index.html /index.html',
    '    file_server',
    '}',
  ];
}

/**
 * Reverse-proxy block. At root ("/") we just forward — backend sees
 * the request unmodified. At subpaths we strip the module's prefix
 * (e.g. `/lunacycle/api` → `/api`) so the backend doesn't have to
 * know about its mount point.
 */
function generateReverseProxyBlock(route: WebRoute): string[] {
  if (route.path === '/') {
    return [
      `# ${route.slug} reverse proxy`,
      'handle {',
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
    ];
  }

  const lastSlash = route.path.lastIndexOf('/');
  const backendPrefix = lastSlash > 0 ? route.path.slice(lastSlash) : route.path;
  const stripPrefix = lastSlash > 0 ? route.path.slice(0, lastSlash) : '';

  const lines = [`# ${route.slug} reverse proxy`];

  if (stripPrefix) {
    // For subpath routes (e.g., /lunacycle/api), we need to strip the module prefix
    // (/lunacycle) so the backend sees /api/...
    // Use handle_path for requests with trailing path segments, and a rewrite+handle
    // for exact path matches (needed for WebSocket connections to /lunacycle/api).
    lines.push(
      `handle_path ${route.path}/* {`,
      `    rewrite * ${backendPrefix}{uri}`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
      `handle ${route.path} {`,
      `    rewrite * ${backendPrefix}`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
    );
  } else {
    lines.push(
      `handle ${route.path}/* {`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
      `handle ${route.path} {`,
      `    reverse_proxy ${route.targetHost}:${route.targetPort}`,
      '}',
    );
  }

  return lines;
}

// --- File hashing ---

function hashDirectory(dirPath: string): { filesCount: number; hash: string } {
  const hasher = createHash('sha256');
  let count = 0;

  function walkDir(dir: string) {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walkDir(fullPath);
      } else if (entry.isFile()) {
        const content = readFileSync(fullPath);
        hasher.update(entry.name);
        hasher.update(content);
        count++;
      }
    }
  }

  walkDir(dirPath);
  return { filesCount: count, hash: hasher.digest('hex') };
}

// --- Main factory ---

interface PublicWebCredentials {
  /**
   * The consuming module's ID. HOOK_API_V2 Phase 5 captures this in
   * the closure so request types no longer carry it as a parameter.
   * The capability-loader passes the module that's calling the hook.
   */
  moduleId: string;
  /**
   * Hook logger used by the framework's auto-logging wrapper
   * (HOOK_API_V2 Phase 6 / D6) to emit `→`/`✓`/`✗` markers around
   * every capability method call. Captured at factory time so every
   * call from the hook produces consistent log lines.
   */
  logger: HookLogger;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  routeOps: RouteOps;
  /**
   * Optional split-horizon DNS capability. When present, registering a
   * route also creates an A record for that hostname in the internal
   * zone so internal-zone clients resolve it without hairpin NAT.
   */
  dnsInternal?: DnsInternalCapability;
  /**
   * The iptables firewall's internal-facing NAT IP (e.g. 192.168.0.253).
   * When present, split-horizon A records point here instead of Caddy's
   * container IP so users in the internal zone can actually reach the
   * service through the firewall's DNAT rules.
   */
  firewallNatIp?: string;
  /**
   * Public DNS registrar (D1 / #328). When present, register_route
   * registers the route hostname's PUBLIC A record pointing at
   * `externalIp` so a new hostname is reachable from a single deploy —
   * symmetric with the internal `dnsInternal.registerRecord` above.
   */
  dnsRegistrar?: DnsRegistrarCapability;
  /**
   * FQDNs caddy is configured to serve. A `register_route` whose
   * hostname isn't in this list throws `MissingProviderInputError`
   * targeting caddy's `managed_hostname` ensure block — the framework
   * runs the cross-module interview against caddy to extend its config.
   * The first entry is the default for routes that omit `hostname`.
   */
  hostnames: string[];
  /**
   * Module ID of the caddy / public_web provider. Used as the target
   * of `MissingProviderInputError` when a route names a hostname caddy
   * doesn't yet serve. Required — the capability has no fallback.
   */
  caddyModuleId: string;
  /**
   * All domains managed by some dns_registrar (primary + additional).
   * Every hostname in `hostnames` must appear here too — otherwise the
   * A record won't be kept current and TLS will eventually break. Caddy
   * validates this at register time and throws a structured error
   * targeting the registrar when a hostname isn't covered.
   */
  dnsManagedDomains?: string[];
  /**
   * Module ID of the dns_registrar provider. When a hostname isn't in
   * `dnsManagedDomains`, the capability throws
   * `MissingProviderInputError` targeting this module. When absent
   * (no registrar deployed yet), the capability falls back to a
   * plain Error.
   */
  dnsRegistrarModuleId?: string;
  /**
   * Signal the provider to reconcile its config from web_routes (ISS-0035).
   * register_route / unregister_routes `await` this AFTER mutating the route
   * table, instead of SSHing the provider directly. The framework wires it to
   * emit `public_web.routes_changed` AND block until the provider's reconcile
   * has landed — so register_route returns only once the route is actually
   * live, the same synchronous guarantee the old SSH path gave. That ordering
   * matters because a consuming module's own `health_check` runs immediately
   * after it registers its route and would otherwise race the async reconcile.
   * Optional so unit tests that don't care about the signal can omit it.
   */
  onRoutesChanged?: () => void | Promise<void>;
}

export function createPublicWeb({
  moduleId,
  logger,
  config,
  routeOps,
  dnsInternal,
  firewallNatIp,
  dnsRegistrar,
  hostnames,
  dnsManagedDomains = [],
  dnsRegistrarModuleId,
  onRoutesChanged,
}: PublicWebCredentials): PublicWebCapability {
  if (hostnames.length === 0) {
    throw new Error('public_web requires at least one configured hostname');
  }
  const defaultHostname = hostnames[0];

  // caddyIp is still used by the static-asset file ops (upload_static_assets /
  // unregister_routes cleanup) — those move to the provider under ISS-0041.
  const caddyIp = String(config.target_ip || '').split('/')[0];
  // For internal DNS: use the firewall's internal-facing IP so users in the
  // internal zone reach the service via DNAT, not Caddy's unreachable DMZ IP.
  const internalDnsIp = firewallNatIp || caddyIp;

  const capability: PublicWebCapability = {
    defaultHostname,
    async register_route(request: RegisterRouteRequest): Promise<RegisterRouteResult> {
      const validation = validateRouteRequest(request);
      if (!validation.valid) {
        throw new Error(`Invalid route: ${validation.errors.join(', ')}`);
      }

      const requestHostname = request.hostname || defaultHostname;

      // No "is this hostname pre-configured on caddy?" precheck anymore
      // (ISS-0035): web_routes is the source of truth, so a route's hostname is
      // served by construction — the provider's reconcile derives the served
      // set from the routes ∪ extra_hostnames. The old managed_hostname ensure
      // that back-filled config.hostnames is gone.

      // The hostname must still resolve in DNS — otherwise the cert
      // will never validate and clients won't reach Caddy. Some
      // dns_registrar must claim a zone that contains this hostname
      // (the registrar's managed_domains list holds *zones*; any host
      // at or under a zone is implicitly managed since DNS records
      // for it can be created with the zone's credentials).
      // When we know the registrar, throw a structured error so the
      // framework runs that registrar's `managed_domain` ensure.
      if (!isHostnameInAnyDomain(requestHostname, dnsManagedDomains)) {
        if (dnsRegistrarModuleId) {
          throw new MissingProviderInputError({
            providerModuleId: dnsRegistrarModuleId,
            ensureId: 'managed_domain',
            value: requestHostname,
            humanContext: `register_route hostname="${requestHostname}"`,
          });
        }
        throw new Error(
          `Hostname "${requestHostname}" is not in any zone managed by a dns_registrar.\n` +
            `Deploy a dns_registrar module (e.g. namecheap) first.`,
        );
      }

      // Path uniqueness is scoped to (hostname, path). Two modules can
      // both own "/" as long as they're on different hostnames. Same
      // module re-registering the same (hostname, path) is an upsert.
      const existingRoutes = routeOps.getAllRoutes();
      const conflict = existingRoutes.find(
        (r) =>
          r.moduleId !== moduleId &&
          r.path === request.path &&
          r.hostname === requestHostname,
      );
      if (conflict) {
        throw new Error(
          `Path "${request.path}" on hostname "${requestHostname}" ` +
            `is already registered by module "${conflict.moduleId}"`,
        );
      }

      const slug = deriveSlugFromPath(moduleId, request.path);

      routeOps.upsertRoute({
        slug,
        moduleId,
        type: request.type,
        path: request.path,
        hostname: requestHostname,
        targetHost: request.targetHost,
        targetPort: request.targetPort,
        websocket: request.websocket,
      });

      // Register the PUBLIC A record for a NEW hostname (D1 / #328) BEFORE we
      // reconcile caddy — caddy reloads on reconcile and starts ACME, whose
      // HTTP-01 challenge must resolve this hostname to the firewall's external
      // IP. registerHost is a DDNS upsert, so this is idempotent and overwrites
      // a stale/placeholder record (e.g. 1.2.3.4).
      //
      // "NEW" means "not one caddy already registered", which is EVERY name in
      // its configured `hostnames` -- caddy's on_install registers them all and
      // obtains a certificate for each. Comparing against `defaultHostname`
      // alone (hostnames[0]) mistook the 2nd..Nth configured hostname for a new
      // one: registering a route on `celilo.computer` failed with "caddy has no
      // known external IP" purely because `lunacycle.net` happened to sort
      // first, even though celilo.computer was already served, already public
      // and already holding a cert. That took the module registry offline.
      //
      // This wiring is AUTHORITATIVE and LOUD (D2 / ce-phz): if the public
      // path can't be wired (no dns_registrar, no external IP, or a write
      // error) the deploy FAILS with an actionable error rather than reporting
      // a success that never reached clients. "Served but silently unreachable"
      // is the exact anti-pattern this closes -- so a hostname OUTSIDE the
      // configured set still fails loudly.
      const alreadyRegisteredByProvider = new Set(hostnames);
      if (!alreadyRegisteredByProvider.has(requestHostname)) {
        if (!dnsRegistrar) {
          throw new Error(
            `Cannot make "${requestHostname}" publicly reachable: no dns_registrar capability is available.\n` +
              `Deploy a dns_registrar module (e.g. namecheap) so register_route can create the public A record.`,
          );
        }
        // Omitting `ip` means "use the source IP of this request". The registrar
        // (Namecheap and every DDNS protocol modelled on it) reads the address
        // the update arrives FROM and publishes that. Since the update leaves
        // the fleet through the same SNAT the inbound traffic returns to, the
        // observed source IP is BY CONSTRUCTION the address the internet must
        // dial — so it is correct even when the external address changes, and
        // there is nothing to store, refresh, or let go stale.
        //
        // This replaces a stored copy of caddy's external IP that was never
        // populated (the `public_ip` hook output was produced, undeclared, and
        // discarded — #464), which made this path throw "caddy has no known
        // external IP" on a fleet whose public DNS was in fact correct.
        const result = await dnsRegistrar.registerHost({ fqdn: requestHostname });
        if (!result.success) {
          throw new Error(
            `Public DNS registration for ${requestHostname} failed: ${result.error ?? 'unknown error'}.\n` +
              `The hostname will not be publicly reachable and its TLS certificate cannot validate. Fix the dns_registrar and redeploy.`,
          );
        }
      }

      // The route is persisted; signal the provider to reconcile its config
      // from web_routes (ISS-0035) instead of SSHing it from here, and wait
      // for that reconcile to land so the route is live before we return —
      // the caller's health_check depends on it.
      await onRoutesChanged?.();

      // Register A record in internal DNS when a resolver is deployed
      // (split-horizon). Uses the firewall NAT IP (not Caddy's DMZ IP) so
      // internal-zone users can reach the service via the iptables DNAT rules.
      // We register every hostname — the consumer's `register_route`
      // invocation is the trigger, but each hostname needs to resolve
      // internally regardless of which route prompted us.
      //
      // Like the public path, this is AUTHORITATIVE and LOUD (D2 / ce-phz):
      // when an internal resolver is present (dnsInternal) the record MUST be
      // wired — a missing target IP or a write error FAILS the deploy instead
      // of being swallowed as a warning. (No dnsInternal at all means there is
      // no internal zone to register in — legitimately nothing to wire.)
      if (dnsInternal && requestHostname !== defaultHostname) {
        if (!internalDnsIp) {
          throw new Error(
            `Cannot make "${requestHostname}" internally resolvable: no internal DNS target IP.\n` +
              `Expected the firewall NAT IP or caddy's container IP (config.target_ip), but neither is set. Check caddy/firewall configuration and redeploy.`,
          );
        }
        // Source-based split-horizon (ISS-0156): when the default answer is the
        // natIp, in-zone clients (who can't route to it) need caddy's zone IP.
        // Carry it so the provider materializes per-zone view overrides; omit
        // it on a flat network where natIp == caddyIp (no override needed).
        const zoneRoutableValue = caddyIp && internalDnsIp !== caddyIp ? caddyIp : undefined;
        await dnsInternal.registerRecord({
          host: requestHostname,
          type: 'A',
          value: internalDnsIp,
          zoneRoutableValue,
        });
      }

      return {
        success: true,
        caddyPath: request.type === 'static' ? `/srv/www/${slug}` : undefined,
      };
    },

    async upload_static_assets(
      request: UploadStaticAssetsRequest,
    ): Promise<UploadStaticAssetsResult> {
      // Look up the route by (moduleId, path) — Phase 5 made path the
      // public identifier. The DB still stores `slug`, but we derive
      // it the same way every time for /srv/www/<slug>.
      const routes = routeOps.getAllRoutes();
      const route = routes.find(
        (r) => r.moduleId === moduleId && r.path === request.path && r.type === 'static',
      );

      if (!route) {
        throw new Error(
          `No static route registered for path "${request.path}" in module "${moduleId}". Call register_route first.`,
        );
      }

      const destDir = `/srv/www/${route.slug}`;
      const escapedDest = shellEscape(destDir);
      const escapedSource = shellEscape(
        request.sourceDir.endsWith('/') ? request.sourceDir : `${request.sourceDir}/`,
      );

      // ADDITIVE upload (ISS-0102): do NOT wipe the dest. The build artifacts are
      // content-hashed (index-<hash>.js, <Route>-<hash>.js) so a new release
      // produces NEW filenames; the tar extract below overwrites index.html and
      // adds the new chunks while LEAVING the old chunks in place. That way a
      // browser still holding a stale index.html (HTTP cache, or an open tab
      // mid-session) can still fetch the chunks it references — instead of 404ing
      // and throwing "Importing a module script failed". Wiping the dir on every
      // deploy is exactly what broke that. (Growth is bounded by content-hashing —
      // unchanged files keep their name; a periodic prune of long-untouched files
      // can bound it further, tracked in ISS-0102.)
      //
      // stdio:'pipe' captures stderr so macOS tar's "Ignoring unknown extended
      // header keyword 'LIBARCHIVE.xattr.com.apple.provenance'" warnings don't
      // leak into the parent terminal. On non-zero exit, execSync throws with
      // the captured stderr in the error.
      execSync(
        `ssh -o StrictHostKeyChecking=no root@${caddyIp} "mkdir -p ${escapedDest}"`,
        { timeout: 30000, stdio: 'pipe' },
      );

      execSync(
        `tar -cf - -C ${escapedSource} . | ssh -o StrictHostKeyChecking=no root@${caddyIp} "tar -xf - -C ${escapedDest}"`,
        { timeout: 120000, stdio: 'pipe' },
      );

      execSync(
        `ssh -o StrictHostKeyChecking=no root@${caddyIp} "chown -R caddy:caddy ${escapedDest}"`,
        { timeout: 30000, stdio: 'pipe' },
      );

      const { filesCount, hash } = hashDirectory(request.sourceDir);

      // Update content hash via upsert
      routeOps.upsertRoute({
        slug: route.slug,
        moduleId: route.moduleId,
        type: route.type,
        path: route.path,
        hostname: route.hostname,
        targetHost: route.targetHost ?? undefined,
        targetPort: route.targetPort ?? undefined,
        websocket: route.websocket,
        contentHash: hash,
      });

      return { success: true, filesUploaded: filesCount, contentHash: hash };
    },

    async unregister_routes(): Promise<void> {
      // Delete every route owned by THIS module. The captured moduleId
      // makes this safe — no caller can accidentally unregister another
      // module's routes.
      const ownedRoutes = routeOps.getAllRoutes().filter((r) => r.moduleId === moduleId);
      const staticSlugs = ownedRoutes.filter((r) => r.type === 'static').map((r) => r.slug);

      // No routes belonging to this module → nothing to clean up. Skip
      // the SSH'd Caddyfile regeneration so we don't hang for ~30s
      // trying to reach a caddy host that may not even exist (matters
      // for `module remove` against a module that was imported but
      // never deployed — its on_uninstall calls unregister_routes
      // unconditionally).
      if (ownedRoutes.length === 0) {
        return;
      }

      routeOps.deleteRoutesByModule(moduleId);

      // Best-effort cleanup of static asset directories on the caddy host.
      if (caddyIp && staticSlugs.length > 0) {
        for (const slug of staticSlugs) {
          const escapedDir = shellEscape(`/srv/www/${slug}`);
          try {
            // stdio:'pipe' captures stderr so any ssh chatter doesn't
            // leak into the deploy output during static-site cleanup.
            execSync(`ssh -o StrictHostKeyChecking=no root@${caddyIp} "rm -rf ${escapedDir}"`, {
              timeout: 30000,
              stdio: 'pipe',
            });
          } catch {
            // Best-effort cleanup — keep going
          }
        }
      }

      // Routes removed; signal the provider to reconcile (ISS-0035) and wait
      // for it to land before returning.
      await onRoutesChanged?.();
    },

    // --- Higher-level operations (HOOK_API_V2 D4) ---
    //
    // These compose the primitives above. They live as methods on the
    // same object so the runtime cost is just an extra function call;
    // there is no separate decoration layer.

    async publishStaticSite(request: PublishStaticSiteRequest): Promise<PublishStaticSiteResult> {
      const validation = validatePublishStaticSiteRequest(request);
      if (!validation.valid) {
        throw new Error(`Invalid publishStaticSite request: ${validation.errors.join(', ')}`);
      }

      // Fail early if sourceDir is missing — upload_static_assets would
      // fail later anyway, but this gives a clearer error and avoids the
      // route registration / Caddyfile redeploy round-trip on a doomed call.
      if (!existsSync(request.sourceDir)) {
        throw new Error(`sourceDir does not exist: ${request.sourceDir}`);
      }

      // Inject config.js BEFORE upload, so it ends up in the tarball.
      // The framework owns this filename — modules that need a different
      // convention should drop down to register_route + upload_static_assets.
      if (request.clientConfig) {
        const configPath = join(request.sourceDir, 'config.js');
        writeFileSync(configPath, generateClientConfigJs(request.clientConfig), 'utf-8');
      }

      await capability.register_route({
        type: 'static',
        path: request.path,
        hostname: request.hostname,
      });

      const uploadResult = await capability.upload_static_assets({
        path: request.path,
        sourceDir: request.sourceDir,
      });

      return {
        success: true,
        path: request.path,
        filesUploaded: uploadResult.filesUploaded,
        contentHash: uploadResult.contentHash,
      };
    },

    async registerReverseProxy(
      request: RegisterReverseProxyRequest,
    ): Promise<RegisterReverseProxyResult> {
      const validation = validateRegisterReverseProxyRequest(request);
      if (!validation.valid) {
        throw new Error(`Invalid registerReverseProxy request: ${validation.errors.join(', ')}`);
      }

      await capability.register_route({
        type: 'reverse_proxy',
        path: request.path,
        targetHost: request.targetHost,
        targetPort: request.targetPort,
        websocket: request.websocket,
        hostname: request.hostname,
      });

      return { success: true, path: request.path };
    },

    async getServerIp(): Promise<string> {
      return caddyIp;
    },
  };

  // Wrap every method with the auto-logging decorator (HOOK_API_V2
  // Phase 6 / D6). The wrapped object preserves the same shape but
  // every call now emits `→ public_web.<method>` / `✓` / `✗` lines
  // through the captured hook logger.
  //
  // Note: the high-level methods (publishStaticSite, registerReverseProxy)
  // call sibling primitives (capability.register_route, etc.) — those
  // sibling calls go through the *unwrapped* `capability` reference,
  // so each high-level call produces a single arrow pair plus one pair
  // per primitive it composes. That's the intended layered behavior.
  return wrapWithLogging(capability, logger, 'public_web');
}
