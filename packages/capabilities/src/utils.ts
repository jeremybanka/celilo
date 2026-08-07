/**
 * @celilo/capabilities - Utilities
 *
 * Shell escaping and other utilities available to module scripts.
 */

import { registrableDomain } from './dns-internal';

/**
 * Escapes a path or argument for safe shell usage.
 * Wraps in single quotes, escapes internal single quotes.
 */
export function shellEscape(path: string): string {
  if (!path) {
    throw new Error('Cannot escape empty or null path');
  }
  const escaped = path.replace(/'/g, "'\\''");
  return `'${escaped}'`;
}

/**
 * Escapes an array of paths for shell usage.
 */
export function shellEscapeArray(paths: string[]): string[] {
  return paths.map((p) => shellEscape(p));
}

/**
 * Build a sibling FQDN of caddy's default hostname.
 *
 * Given `publicWeb.defaultHostname = "www.iamtheinternet.org"` and
 * `label = "auth"`, returns `"auth.iamtheinternet.org"`. Strips the
 * leading label of `defaultHostname` when it has 3+ parts (the common
 * "www.X.tld" case); when `defaultHostname` is the apex (2 parts,
 * e.g. "celilo.computer") the helper prepends the label directly to
 * the apex itself ("auth.celilo.computer").
 *
 * Pure function — does not call into the capability. Modules use it
 * to convert "I want a route on the auth subdomain" into a concrete
 * FQDN before passing it to `register_route`.
 *
 * @param publicWeb - The `public_web` capability (any object with a
 *   `defaultHostname` string is accepted, so tests can pass a fixture).
 * @param label - The leftmost label of the desired FQDN (e.g. "auth").
 * @returns The full FQDN ("auth.<base>").
 *
 * @example
 * ```ts
 * await capabilities.public_web.register_route({
 *   type: 'reverse_proxy',
 *   path: '/',
 *   hostname: subdomainOf(capabilities.public_web, 'auth'),
 * });
 * ```
 */
export function subdomainOf(publicWeb: { defaultHostname: string }, label: string): string {
  if (!label || label.includes('.')) {
    throw new Error(`subdomainOf label must be a single DNS label (got "${label}")`);
  }
  const fqdn = publicWeb.defaultHostname;
  if (!fqdn) {
    throw new Error('subdomainOf called with empty defaultHostname');
  }
  const parts = fqdn.split('.');
  // 3+ parts: assume www-style — strip the first label.
  // 2 parts: assume the apex (example.com) — prepend directly.
  // 1 part: invalid, but treat as apex for graceful degradation.
  const base = parts.length >= 3 ? parts.slice(1).join('.') : fqdn;
  return `${label}.${base}`;
}

/**
 * Resolve which domain (from a list) an FQDN belongs to, by
 * longest-suffix match. Returns the matched domain, or `null` if
 * the FQDN is not at or under any domain in the list.
 *
 * Used by:
 *   - dns_registrar implementations to find which DDNS zone a
 *     hostname maps to (and which password to use for it).
 *   - public_web's pre-route validation (via `isHostnameInAnyDomain`)
 *     to ensure every registered route is in a zone the registrar
 *     manages — otherwise the cert won't validate.
 *
 * Longest-suffix preference matters when domains overlap, e.g.
 * managing both `example.com` and `sub.example.com`: the FQDN
 * `foo.sub.example.com` should match `sub.example.com` (more
 * specific), not `example.com`.
 *
 * Pure function. No I/O.
 */
export function resolveDomain(fqdn: string, domains: string[]): string | null {
  let best: string | null = null;
  for (const domain of domains) {
    if (fqdn === domain || fqdn.endsWith(`.${domain}`)) {
      if (best === null || domain.length > best.length) best = domain;
    }
  }
  return best;
}

/**
 * The other half of the `www.<domain>` ↔ `<domain>` pair, or `null` when the
 * name is not half of one.
 *
 * Nobody is surprised that `www.foo.com` and `foo.com` reach the same place —
 * that is simply what a domain does. Treating them as unrelated is how four
 * apex domains this fleet serves ended up with `www` pointing at registrar
 * parking placeholders: a decision nobody made rather than a bug. A module may
 * declare either form and celilo claims the other, so the invariant is that
 * the two names never disagree, not that one spelling is forbidden.
 *
 * `registrableDomain` is public-suffix-backed, so `www.example.co.uk` pairs
 * with `example.co.uk` rather than with a label-count guess.
 *
 * Lives here rather than in either consumer because it is ONE behaviour with
 * two callers: the registrar decides which companion to claim, and the web
 * provider decides which companion to serve a redirect for. They must agree,
 * and the only way to guarantee that is a single implementation.
 *
 * Pure function. No I/O.
 */
export function companionHostname(fqdn: string): string | null {
  const apex = registrableDomain(fqdn);
  if (fqdn === apex) return `www.${apex}`;
  if (fqdn === `www.${apex}`) return apex;
  return null;
}

/**
 * Whether `hostname` is at or under any of the given `domains`.
 * Thin wrapper over {@link resolveDomain} — keeps a boolean-returning
 * form for call sites that only care whether a match exists.
 */
export function isHostnameInAnyDomain(hostname: string, domains: string[]): boolean {
  return resolveDomain(hostname, domains) !== null;
}
