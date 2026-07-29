/**
 * @celilo/capabilities - external_web capability interface
 *
 * OFF-FLEET static publishing. `public_web` (caddy) serves sites celilo
 * GOVERNS: it allocates TLS, registers public + split-horizon DNS, opens
 * firewall ingress, and composes with `idp`/`firewall`/app-zone proxies.
 * `external_web` is the opposite end of that axis: the host — a cPanel/SSH
 * shared account, say — already owns the domain, its DNS, its TLS, its web
 * server and its uptime. celilo can place FILES there and nothing else.
 *
 * So a provider of this capability MUST NOT obtain certificates, register DNS,
 * open firewall ingress, place the site behind an idp, or reverse-proxy to
 * fleet app servers. The name carries the warning: the site is a leaf, not a
 * fleet citizen.
 *
 * The method signature deliberately mirrors the subset of `public_web` that
 * content modules actually call, so a consumer targets either provider with
 * one expression:
 *
 *   (capabilities.external_web ?? capabilities.public_web).publishStaticSite({…})
 */

/**
 * A publish request. Structurally a subset of `public_web`'s
 * `PublishStaticSiteRequest` (which also carries `clientConfig`), so the same
 * object literal type-checks against either capability.
 */
export interface PublishExternalSiteRequest {
  /**
   * Subfolder route under `hostname`, e.g. `/nexus`. NEVER `/` — the docroot
   * root belongs to the host's own site (WordPress and friends) and publishing
   * there would collide with it.
   */
  path: string;
  /** Absolute path on the celilo host to the built directory to upload. */
  sourceDir: string;
  /** FQDN the host already serves, e.g. `tangonexus.com`. */
  hostname?: string;
  /**
   * Opt in to a single-page-app deep-link fallback: the provider writes a
   * route-scoped rewrite so an unknown path UNDER the route boots the route's
   * `index.html` instead of falling through to the host's CMS. Off by default
   * because it converts a static site's genuine 404s into 200s.
   */
  spaFallback?: boolean;
}

export interface PublishExternalSiteResult {
  success: boolean;
  path: string;
  filesUploaded: number;
}

/**
 * The shape `context.capabilities.external_web` has in a hook script.
 *
 * `publishStaticSite` is AUTHORITATIVE (mirrors public_web #328): after writing
 * the files it GETs the published route and THROWS unless it serves. A wrong
 * docroot, or a host that doesn't pass the subfolder through, fails the deploy
 * loudly rather than reporting a publish that never reached clients.
 */
export interface ExternalWebCapability {
  publishStaticSite(request: PublishExternalSiteRequest): Promise<PublishExternalSiteResult>;
}

export interface ExternalWebValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validate a publish request. Pure — no filesystem, no network. The
 * root-path rejection is the guardrail that keeps a publish from clobbering
 * the host's existing site; providers re-check it as defense in depth.
 */
export function validatePublishExternalSiteRequest(
  request: PublishExternalSiteRequest,
): ExternalWebValidationResult {
  const errors: string[] = [];
  const { path, sourceDir } = request;

  if (!path) {
    errors.push('path is required');
  } else if (path === '/') {
    errors.push(
      'path must be a subfolder route (e.g. "/nexus"), never "/": the document ' +
        "root holds the host's own site and publishing there would collide with it",
    );
  } else {
    if (!path.startsWith('/')) errors.push('path must start with /');
    if (path.endsWith('/')) errors.push('path must not have a trailing slash');
    if (path.includes('//')) errors.push('path must not contain double slashes');
  }

  if (!sourceDir) errors.push('sourceDir is required');

  return { valid: errors.length === 0, errors };
}
