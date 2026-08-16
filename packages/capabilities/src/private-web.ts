/**
 * @celilo/capabilities - private web ingress capability interface
 *
 * Serves an HTTP service to the FLEET and to nothing else. A sibling of
 * `public_web`, not a flag on it.
 *
 * WHY A SIBLING. `public_web` cannot express "no public ingress", and that is
 * not an oversight — it is the capability's central invariant. `register_route`
 * on a hostname caddy does not already serve REQUIRES a `dns_registrar` and
 * publishes a public A record, throwing when it cannot: the contract is
 * deliberately "AUTHORITATIVE and LOUD" (#328), because a route that is served
 * but silently unreachable is the failure it exists to prevent. Its provider
 * also declares `acme: provider: http`, and HTTP-01 structurally needs inbound
 * :80. A `private: true` flag would invert all of that — the thing the
 * capability treats as a deploy failure would become the requested outcome — so
 * this is a separate capability the way `external_web` is (design D10).
 *
 * WHAT A PROVIDER MUST NOT DO. A `private_web` provider SHALL NOT call
 * `firewall.exposeService` and SHALL NOT register a public DNS name. Names go
 * into the fleet's internal view via `dns_internal`, and the certificate comes
 * from an internal CA rather than ACME — there is no inbound :80 to validate
 * against, and asking for one would give back exactly what this buys.
 *
 * THE CERTIFICATE PROBLEM, AND WHY IT IS TOLERABLE HERE. An internally-issued
 * certificate means clients must trust a CA celilo runs. That is usually a
 * distribution headache; for the case this exists to serve it is nearly free,
 * because the people who must trust the CA are the same people who just
 * downloaded a VPN configuration from the service behind it — so the CA
 * certificate ships in the same bundle. `getCaCertificate` is what makes that
 * possible, and it is why this contract has a method `public_web` has no need
 * for.
 *
 * The request types are `public_web`'s own, deliberately. A consumer that does
 * not care which ingress it gets should be able to write
 *
 * ```typescript
 * const web = capabilities.private_web ?? capabilities.public_web;
 * await web.publishStaticSite({ path: '/vpn', sourceDir: dist });
 * ```
 *
 * and have it type-check against either. Defining a parallel set of near-
 * identical request types would break that for no gain and drift from them
 * later; `external_web` pays for its own types with a genuinely different shape
 * (an off-fleet host it does not govern), and this does not.
 */

import type {
  PublishStaticSiteRequest,
  PublishStaticSiteResult,
  RegisterReverseProxyRequest,
  RegisterReverseProxyResult,
} from './public-web';

export interface PrivateWebCapability {
  /**
   * The first entry of the private ingress's configured hostnames — the
   * canonical default a consumer builds sibling FQDNs from.
   *
   * This name resolves in the fleet's INTERNAL view only. It does not resolve
   * from the public internet, and that is the point rather than a limitation to
   * work around.
   */
  readonly defaultHostname: string;

  /**
   * Publish a static site, served privately.
   *
   * Same request shape as `public_web.publishStaticSite`, with `hostname`
   * naming one of the PRIVATE ingress's hostnames rather than a public one.
   */
  publishStaticSite(request: PublishStaticSiteRequest): Promise<PublishStaticSiteResult>;

  /**
   * Register a reverse-proxy route to a backend, served privately.
   *
   * Same request shape as `public_web.registerReverseProxy`.
   */
  registerReverseProxy(request: RegisterReverseProxyRequest): Promise<RegisterReverseProxyResult>;

  /** Unregister every route owned by THIS module (the one captured at factory time). */
  unregisterRoutes(): Promise<void>;

  /**
   * The internal CA's certificate, PEM-encoded, so a consumer can hand it to
   * whoever must trust this ingress.
   *
   * A consumer that serves a downloadable bundle SHOULD include this; a client
   * that does not trust the CA gets a certificate warning on a page whose whole
   * purpose is to be trusted with credentials.
   */
  getCaCertificate(): Promise<string>;
}

export interface PrivateWebValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validate a private reverse-proxy registration. Pure — no filesystem, no
 * network — so a provider can re-check it as defence in depth and a consumer
 * can check before it deploys.
 *
 * The rejection worth having is the LOOPBACK one. A private ingress and its
 * backend are ordinarily different hosts, and a route pointing at 127.0.0.1
 * resolves on the PROXY rather than on the backend — so it either serves the
 * proxy's own port or nothing, and the symptom is a working deploy serving the
 * wrong thing. It is an easy value to reach for when testing locally and a
 * silent defect once deployed.
 */
export function validateRegisterPrivateProxyRequest(
  request: RegisterReverseProxyRequest,
): PrivateWebValidationResult {
  const errors: string[] = [];
  const { path, targetHost, targetPort } = request;

  if (!path) {
    errors.push('path is required');
  } else {
    if (!path.startsWith('/')) errors.push('path must start with /');
    if (path.length > 1 && path.endsWith('/')) errors.push('path must not have a trailing slash');
    if (path.includes('//')) errors.push('path must not contain double slashes');
  }

  if (!targetHost) {
    errors.push('targetHost is required');
  } else if (targetHost === 'localhost' || targetHost.startsWith('127.')) {
    errors.push(
      `targetHost must be an address the ingress can reach, not ${targetHost}: a loopback address resolves on the proxy, so the route would serve the proxy's own port rather than the backend`,
    );
  }

  if (targetPort === undefined || targetPort === null) {
    errors.push('targetPort is required');
  } else if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    errors.push('targetPort must be a port number between 1 and 65535');
  }

  return { valid: errors.length === 0, errors };
}
