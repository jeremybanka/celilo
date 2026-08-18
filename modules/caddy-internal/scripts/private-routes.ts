/**
 * The private route table, and the Caddyfile it renders to.
 *
 * Pure — no filesystem, no network, no celilo — so both the capability and the
 * deploy hook drive the same functions and the unit tests can assert the
 * rendered text directly.
 *
 * WHERE THESE ROUTES LIVE, and why it matters. They are stored in
 * caddy-internal's OWN module config under `routes`, never in celilo's
 * `web_routes` table (celilo#846). That is not a preference about layering: the
 * public caddy DERIVES its served hostname set from every row of `web_routes`
 * (`servedHostnames(getAllRoutes(), extras)` in `modules/caddy/scripts/reconcile.ts`),
 * so a private route written there would be picked up and SERVED publicly by
 * caddy on its next reconcile. The privacy this module exists to provide would
 * be undone by the storage choice alone.
 */

/** A route registered by a consumer through `private_web`. */
export interface PrivateRoute {
  /** The CONSUMER that registered it — what scopes `withdrawConsumer()`. */
  module_id: string;
  /** Directory name under /srv/www for a static route. Derived, never supplied. */
  slug: string;
  type: 'static' | 'reverse_proxy';
  path: string;
  hostname: string;
  target_host?: string;
  target_port?: number;
  websocket?: boolean;
}

/** Where caddy-internal reads its config. */
export const CADDYFILE_PATH = '/etc/caddy/Caddyfile';

/** Where a static route's files land on the ingress host. */
export function webRoot(slug: string): string {
  return `/srv/www/${slug}`;
}

/**
 * The on-disk directory name for a (consumer, path) pair.
 *
 * Includes the module id so two consumers mounting the same path under
 * different hostnames cannot land in the same directory and overwrite each
 * other's files.
 */
export function slugFor(moduleId: string, path: string): string {
  const suffix = path === '/' ? '' : path.replace(/\//g, '-');
  return `${moduleId}${suffix}`;
}

/**
 * Parse the stored `routes` config value.
 *
 * Module config round-trips through JSON, and a hand-edited or partially
 * written value must not silently become "no routes" — that would render an
 * empty Caddyfile over a working ingress. Anything that is not an array of
 * route-shaped objects throws.
 */
export function parseRoutes(value: unknown): PrivateRoute[] {
  if (value === undefined || value === null) return [];
  const raw = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  if (!Array.isArray(raw)) {
    throw new Error(
      `caddy-internal: \`routes\` is ${typeof raw}, expected an array. celilo will not render an ingress from a config value it cannot read.`,
    );
  }
  return raw.map((entry, index) => {
    const r = entry as Partial<PrivateRoute>;
    if (!r || typeof r.module_id !== 'string' || typeof r.path !== 'string') {
      throw new Error(
        `caddy-internal: \`routes[${index}]\` is missing module_id or path: ${JSON.stringify(entry)}`,
      );
    }
    return {
      module_id: r.module_id,
      slug: r.slug ?? slugFor(r.module_id, r.path),
      type: r.type === 'reverse_proxy' ? 'reverse_proxy' : 'static',
      path: r.path,
      hostname: r.hostname ?? '',
      target_host: r.target_host,
      target_port: r.target_port,
      websocket: r.websocket,
    };
  });
}

/** The FQDNs to serve: the operator's configured list, in order. */
export function parseHostnames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((h): h is string => typeof h === 'string' && h.length > 0);
}

function staticBlock(route: PrivateRoute): string[] {
  const root = `    root * ${webRoot(route.slug)}`;
  const body = [root, '    try_files {path} {path}/index.html /index.html', '    file_server'];
  if (route.path === '/') {
    return [`# ${route.slug} (${route.module_id}) static site`, 'handle {', ...body, '}'];
  }
  return [
    `# ${route.slug} (${route.module_id}) static site`,
    `handle_path ${route.path}/* {`,
    ...body,
    '}',
    // The bare path with no trailing slash, so `/vpn` serves the same page as
    // `/vpn/` instead of 404ing — the first thing anyone types.
    `redir ${route.path} ${route.path}/`,
  ];
}

/**
 * The identity header a client must never be able to set.
 *
 * This ingress does NOT authenticate — it routes. A backend that believes
 * `X-Forwarded-User` therefore believes whatever the client sent, and
 * `wireguard-manager` shipped doing exactly that: anything able to reach this
 * ingress could claim to be anyone, which by that module's D9 is
 * fleet-administrator access. That module now verifies a signed token instead,
 * so this line protects the NEXT backend written against the same assumption
 * rather than the one that taught us (design wireguard-manager-app-oidc D6).
 *
 * Deliberately NOT an authenticating proxy: adding `forward_auth` to
 * `private_web` is a capability change and is explicitly not bundled here (D4).
 * Stripping costs one directive and closes the forgery.
 */
const STRIPPED_IDENTITY_HEADER = 'X-Forwarded-User';

/** `reverse_proxy` plus the one thing a client is not allowed to say. */
function proxyDirective(upstream: string): string[] {
  return [`reverse_proxy ${upstream} {`, `    header_up -${STRIPPED_IDENTITY_HEADER}`, '}'];
}

function reverseProxyBlock(route: PrivateRoute): string[] {
  const upstream = `${route.target_host}:${route.target_port}`;
  const proxy = proxyDirective(upstream).map((line) => `    ${line}`);
  if (route.path === '/') {
    return [`# ${route.slug} (${route.module_id}) reverse proxy`, 'handle {', ...proxy, '}'];
  }
  // Strip the mount prefix so the backend sees the path it was written for.
  return [
    `# ${route.slug} (${route.module_id}) reverse proxy`,
    `handle_path ${route.path}/* {`,
    ...proxy,
    '}',
    `handle ${route.path} {`,
    ...proxy,
    '}',
  ];
}

/**
 * Render the whole Caddyfile.
 *
 * `tls internal` on every site block is the load-bearing line: it tells Caddy
 * to issue the certificate from its own local CA instead of reaching for ACME.
 * Without it Caddy would try HTTP-01 against a name with no public record and
 * no inbound :80 — retrying, failing, and serving nothing, which is what a
 * "private caddy" built by copying the public one actually does.
 *
 * There is no `email` and no `acme_ca` in the global block for the same reason:
 * nothing here talks to an ACME server at all.
 */
export function renderCaddyfile(routes: PrivateRoute[], hostnames: string[]): string {
  const defaultHostname = hostnames[0] ?? '';
  const byHostname = new Map<string, PrivateRoute[]>();
  for (const hostname of hostnames) byHostname.set(hostname, []);
  for (const route of routes) {
    const host = route.hostname || defaultHostname;
    byHostname.get(host)?.push(route);
  }

  const lines: string[] = [];
  for (const hostname of hostnames) {
    // Longest path first, so /vpn/api is matched before /vpn.
    const hostRoutes = (byHostname.get(hostname) ?? [])
      .slice()
      .sort((a, b) => b.path.length - a.path.length);
    lines.push(`${hostname} {`, '    tls internal');
    for (const route of hostRoutes) {
      lines.push('');
      const block = route.type === 'static' ? staticBlock(route) : reverseProxyBlock(route);
      lines.push(...block.map((l) => `    ${l}`));
    }
    if (hostRoutes.length === 0) {
      lines.push('', '    respond "Caddy private ingress is running"');
    }
    lines.push('}', '');
  }
  return lines.join('\n');
}

/**
 * Replace a consumer's route at `path`, or add it. Returns a NEW array.
 *
 * Keyed on (module_id, path) so a redeploy that re-registers the same route is
 * a no-op rather than a duplicate site block.
 */
export function upsertRoute(routes: PrivateRoute[], route: PrivateRoute): PrivateRoute[] {
  const rest = routes.filter((r) => !(r.module_id === route.module_id && r.path === route.path));
  return [...rest, route];
}

/** Drop every route owned by one consumer, leaving every other consumer's. */
export function removeRoutesOf(routes: PrivateRoute[], moduleId: string): PrivateRoute[] {
  return routes.filter((r) => r.module_id !== moduleId);
}

/**
 * A PEM certificate, or a refusal.
 *
 * A consumer ships this to people as a trust anchor — it is the thing that
 * makes their browser accept the ingress. Passing through whatever the host
 * printed would let a `cat: No such file` message, or an empty file, be
 * bundled and distributed as a CA certificate; the failure would then surface
 * on a stranger's laptop rather than in the deploy that caused it.
 */
export function requirePem(text: string): string {
  const pem = text.trim();
  if (
    !pem.startsWith('-----BEGIN CERTIFICATE-----') ||
    !pem.endsWith('-----END CERTIFICATE-----')
  ) {
    throw new Error(
      `caddy-internal: the internal CA certificate read from the ingress host is not PEM-encoded, so it will not be handed out as a trust anchor. Got: ${JSON.stringify(pem.slice(0, 120))}`,
    );
  }
  return `${pem}\n`;
}
