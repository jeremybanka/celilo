/**
 * @conductor/capabilities - public_web capability implementation
 *
 * Framework-owned implementation of route registration, static asset
 * upload, and Caddyfile generation. Modules declare they provide
 * public_web but the implementation lives here.
 *
 * DB access is via injected RouteOps — no direct database imports.
 */

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteOps, WebRoute } from './types';
import { shellEscape } from './utils';

// --- Route validation ---

const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export interface RegisterRouteRequest {
  slug: string;
  type: 'static' | 'reverse_proxy';
  path: string;
  moduleId: string;
  targetHost?: string;
  targetPort?: number;
  subdomain?: string;
  websocket?: boolean;
}

export interface UploadStaticAssetsRequest {
  slug: string;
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

/**
 * Public interface exposed by the `public_web` capability to consuming modules.
 *
 * This is the shape that `context.capabilities.public_web` has in a hook
 * script. Consumers import this type via `@conductor/capabilities` rather
 * than redeclaring it locally.
 *
 * Future phases (see `design/TECHNICAL_DESIGN_HOOK_API_V2.md`) add
 * higher-level operations like `publishStaticSite` and
 * `registerReverseProxy`, and remove the `moduleId`/`slug` parameters from
 * the primitive methods. For now this interface reflects the current
 * runtime shape so Phase 1 is non-breaking.
 */
export interface PublicWebCapability {
  register_route(request: RegisterRouteRequest): Promise<RegisterRouteResult>;
  upload_static_assets(request: UploadStaticAssetsRequest): Promise<UploadStaticAssetsResult>;
  unregister_routes(request: { slug: string }): Promise<void>;
}

interface ValidationResult {
  valid: boolean;
  errors: string[];
}

function validateRouteRequest(request: RegisterRouteRequest): ValidationResult {
  const errors: string[] = [];

  if (!request.slug) {
    errors.push('Slug is required');
  } else if (!SLUG_PATTERN.test(request.slug)) {
    errors.push(`Slug "${request.slug}" must be kebab-case`);
  }

  if (!request.path) {
    errors.push('Path is required');
  } else {
    if (!request.path.startsWith('/')) errors.push('Path must start with /');
    if (request.path.length > 1 && request.path.endsWith('/')) errors.push('Path must not have a trailing slash');
    if (request.path.includes('//')) errors.push('Path must not contain double slashes');
  }

  if (request.type === 'reverse_proxy') {
    if (!request.targetHost) errors.push('reverse_proxy route requires targetHost');
    if (request.targetPort === undefined || request.targetPort === null) {
      errors.push('reverse_proxy route requires targetPort');
    } else if (request.targetPort < 1 || request.targetPort > 65535) {
      errors.push('targetPort must be between 1 and 65535');
    }
  }

  return { valid: errors.length === 0, errors };
}

// --- Caddyfile generation ---

export interface CaddyfileConfig {
  hostname: string;
  primaryDomain: string;
  email: string;
  acmeCa?: string;
}

export function generateCaddyfile(routes: WebRoute[], config: CaddyfileConfig): string {
  // Separate routes into main domain vs subdomain routes
  const mainRoutes = routes.filter((r) => !r.subdomain);
  const subdomainRoutes = routes.filter((r) => r.subdomain);
  const sortedMainRoutes = [...mainRoutes].sort((a, b) => b.path.length - a.path.length);

  const globalLines = [`    email ${config.email}`];
  if (config.acmeCa) {
    globalLines.push(`    acme_ca ${config.acmeCa}`);
  }

  const lines = ['{', ...globalLines, '}', ''];

  // Main domain site block
  lines.push(`${config.hostname}.${config.primaryDomain} {`);

  for (const route of sortedMainRoutes) {
    lines.push('');
    const block = route.type === 'static' ? generateStaticBlock(route) : generateReverseProxyBlock(route);
    lines.push(...block.map((line) => `    ${line}`));
  }

  lines.push('');
  lines.push('    # Default handler');
  lines.push('    respond "Caddy reverse proxy is running"');
  lines.push('}');

  // Subdomain site blocks (each gets its own TLS certificate)
  for (const route of subdomainRoutes) {
    const fqdn = `${route.subdomain}.${config.primaryDomain}`;
    lines.push('');
    lines.push(`${fqdn} {`);
    lines.push(`    reverse_proxy ${route.targetHost}:${route.targetPort}`);
    lines.push('}');
  }

  lines.push('');
  lines.push('# Admin API (localhost only)');
  lines.push(':2019 {');
  lines.push('    bind 127.0.0.1');
  lines.push('}');
  lines.push('');

  return lines.join('\n');
}

function generateStaticBlock(route: WebRoute): string[] {
  return [
    `# ${route.slug} static assets`,
    `handle_path ${route.path}/* {`,
    `    root * /srv/www/${route.slug}`,
    '    try_files {path} /index.html',
    '    file_server',
    '}',
  ];
}

function generateReverseProxyBlock(route: WebRoute): string[] {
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

// --- Caddyfile deployment ---

async function regenerateAndDeploy(
  caddyIp: string,
  config: CaddyfileConfig,
  routeOps: RouteOps,
): Promise<void> {
  const allRoutes = routeOps.getAllRoutes();
  const caddyfileContent = generateCaddyfile(allRoutes, config);

  execSync(
    `ssh -o StrictHostKeyChecking=no root@${caddyIp} "cat > /etc/caddy/Caddyfile" <<'CADDYFILE_EOF'\n${caddyfileContent}\nCADDYFILE_EOF`,
    { timeout: 30000 },
  );

  execSync(`ssh -o StrictHostKeyChecking=no root@${caddyIp} "systemctl reload caddy"`, {
    timeout: 30000,
  });
}

// --- Main factory ---

interface PublicWebCredentials {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  routeOps: RouteOps;
}

export function createPublicWeb({ config, routeOps }: PublicWebCredentials) {
  const caddyIp = String(config.container_ip || '').split('/')[0];
  const hostname = String(config.hostname || '');
  const primaryDomain = String(config.primary_domain || '');
  const email = String(config.email || '');
  const acmeCa = String(config.acme_ca || '') || undefined;

  return {
    async register_route(request: RegisterRouteRequest): Promise<RegisterRouteResult> {
      const validation = validateRouteRequest(request);
      if (!validation.valid) {
        throw new Error(`Invalid route: ${validation.errors.join(', ')}`);
      }

      // Check path uniqueness
      const existingRoutes = routeOps.getAllRoutes();
      const conflict = existingRoutes.find(
        (r) => r.path === request.path && r.moduleId !== request.moduleId,
      );
      if (conflict) {
        throw new Error(
          `Path "${request.path}" is already registered by module "${conflict.moduleId}"`,
        );
      }

      routeOps.upsertRoute({
        slug: request.slug,
        moduleId: request.moduleId,
        type: request.type,
        path: request.path,
        targetHost: request.targetHost,
        targetPort: request.targetPort,
        subdomain: request.subdomain,
        websocket: request.websocket,
      });

      await regenerateAndDeploy(caddyIp, { hostname, primaryDomain, email, acmeCa }, routeOps);

      return {
        success: true,
        caddyPath: request.type === 'static' ? `/srv/www/${request.slug}` : undefined,
      };
    },

    async upload_static_assets(request: UploadStaticAssetsRequest): Promise<UploadStaticAssetsResult> {
      const routes = routeOps.getAllRoutes();
      const route = routes.find((r) => r.slug === request.slug && r.type === 'static');

      if (!route) {
        throw new Error(
          `No static route registered for slug "${request.slug}". Call register_route first.`,
        );
      }

      const destDir = `/srv/www/${request.slug}`;
      const escapedDest = shellEscape(destDir);
      const escapedSource = shellEscape(
        request.sourceDir.endsWith('/') ? request.sourceDir : `${request.sourceDir}/`,
      );

      // Create dest, clear old content, upload new content via tar over SSH
      execSync(
        `ssh -o StrictHostKeyChecking=no root@${caddyIp} "rm -rf ${escapedDest} && mkdir -p ${escapedDest}"`,
        { timeout: 30000 },
      );

      execSync(
        `tar -cf - -C ${escapedSource} . | ssh -o StrictHostKeyChecking=no root@${caddyIp} "tar -xf - -C ${escapedDest}"`,
        { timeout: 120000 },
      );

      execSync(
        `ssh -o StrictHostKeyChecking=no root@${caddyIp} "chown -R caddy:caddy ${escapedDest}"`,
        { timeout: 30000 },
      );

      const { filesCount, hash } = hashDirectory(request.sourceDir);

      // Update content hash via upsert
      routeOps.upsertRoute({
        slug: route.slug,
        moduleId: route.moduleId,
        type: route.type,
        path: route.path,
        targetHost: route.targetHost ?? undefined,
        targetPort: route.targetPort ?? undefined,
        websocket: route.websocket,
        contentHash: hash,
      });

      return { success: true, filesUploaded: filesCount, contentHash: hash };
    },

    async unregister_routes(request: { slug: string }): Promise<void> {
      const routes = routeOps.getAllRoutes();
      const hasStatic = routes.some((r) => r.slug === request.slug && r.type === 'static');

      routeOps.deleteRoutesBySlug(request.slug);

      if (hasStatic && caddyIp) {
        const escapedDir = shellEscape(`/srv/www/${request.slug}`);
        try {
          execSync(
            `ssh -o StrictHostKeyChecking=no root@${caddyIp} "rm -rf ${escapedDir}"`,
            { timeout: 30000 },
          );
        } catch {
          // Best-effort cleanup
        }
      }

      await regenerateAndDeploy(caddyIp, { hostname, primaryDomain, email, acmeCa }, routeOps);
    },
  };
}
