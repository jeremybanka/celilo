/**
 * @celilo/capabilities - Utilities
 *
 * Shell escaping and other utilities available to module scripts.
 */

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
export function subdomainOf(
  publicWeb: { defaultHostname: string },
  label: string,
): string {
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
