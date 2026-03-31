/**
 * public_web Capability Functions
 *
 * Provides route registration and static asset upload for modules
 * that require the public_web capability. Caddy (the provider) retains
 * full control of its filesystem and validates all inputs.
 */

import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { eq, and } from 'drizzle-orm';
import { getDb } from '../../../backend/src/db/client';
import { webRoutes } from '../../../backend/src/db/schema';
import {
  validateRouteRequest,
  checkPathUniqueness,
  type RegisterRouteRequest,
  type UploadStaticAssetsRequest,
} from '../../../backend/src/capabilities/route-validation';
import { generateCaddyfile, type CaddyfileConfig } from './caddyfile-generator';
import { shellEscape } from '../../../backend/src/utils/shell';

export interface RegisterRouteResult {
  success: boolean;
  caddyPath?: string;
}

export interface UploadStaticAssetsResult {
  success: boolean;
  filesUploaded: number;
  contentHash: string;
}

interface PublicWebCredentials {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
}

export function createPublicWeb({ config }: PublicWebCredentials) {
  const caddyIp = String(config.container_ip || '').split('/')[0];
  const hostname = String(config.hostname || '');
  const primaryDomain = String(config.primary_domain || '');
  const email = String(config.email || '');
  const acmeCa = String(config.acme_ca || '') || undefined;

  return {
    async register_route(
      request: RegisterRouteRequest & { moduleId: string },
    ): Promise<RegisterRouteResult> {
      const validation = validateRouteRequest(request);
      if (!validation.valid) {
        throw new Error(`Invalid route: ${validation.errors.join(', ')}`);
      }

      const db = getDb();
      const uniqueness = await checkPathUniqueness(request.path, db, request.moduleId);
      if (!uniqueness.unique) {
        throw new Error(
          `Path "${request.path}" is already registered by module "${uniqueness.conflictingModule}"`,
        );
      }

      // Upsert: delete existing route for this path from this module, then insert
      db.delete(webRoutes)
        .where(and(eq(webRoutes.path, request.path), eq(webRoutes.moduleId, request.moduleId)))
        .run();

      db.insert(webRoutes)
        .values({
          slug: request.slug,
          moduleId: request.moduleId,
          type: request.type,
          path: request.path,
          targetHost: request.targetHost ?? null,
          targetPort: request.targetPort ?? null,
          websocket: request.websocket ?? false,
        })
        .run();

      // Regenerate and deploy Caddyfile
      await regenerateAndDeploy(caddyIp, { hostname, primaryDomain, email, acmeCa });

      return {
        success: true,
        caddyPath: request.type === 'static' ? `/srv/www/${request.slug}` : undefined,
      };
    },

    async upload_static_assets(request: UploadStaticAssetsRequest): Promise<UploadStaticAssetsResult> {
      const db = getDb();

      // Verify a static route exists for this slug
      const route = db
        .select()
        .from(webRoutes)
        .where(and(eq(webRoutes.slug, request.slug), eq(webRoutes.type, 'static')))
        .get();

      if (!route) {
        throw new Error(
          `No static route registered for slug "${request.slug}". Call register_route first.`,
        );
      }

      const destDir = `/srv/www/${request.slug}`;
      const escapedDest = shellEscape(destDir);
      const escapedSource = shellEscape(request.sourceDir.endsWith('/') ? request.sourceDir : `${request.sourceDir}/`);

      // Create destination directory on Caddy host
      execSync(
        `ssh -o StrictHostKeyChecking=no root@${caddyIp} "mkdir -p ${escapedDest} && chown caddy:caddy ${escapedDest}"`,
        { timeout: 30000 },
      );

      // Sync files to Caddy host
      execSync(
        `rsync -az --delete ${escapedSource} root@${caddyIp}:${escapedDest}/`,
        { timeout: 120000 },
      );

      // Set ownership
      execSync(
        `ssh -o StrictHostKeyChecking=no root@${caddyIp} "chown -R caddy:caddy ${escapedDest}"`,
        { timeout: 30000 },
      );

      // Compute content hash locally
      const { filesCount, hash } = hashDirectory(request.sourceDir);

      // Store content hash
      db.update(webRoutes)
        .set({ contentHash: hash, updatedAt: new Date() })
        .where(eq(webRoutes.id, route.id))
        .run();

      return {
        success: true,
        filesUploaded: filesCount,
        contentHash: hash,
      };
    },

    async unregister_routes(request: { slug: string }): Promise<void> {
      const db = getDb();

      // Check if there are static routes (need to clean up files)
      const staticRoutes = db
        .select()
        .from(webRoutes)
        .where(and(eq(webRoutes.slug, request.slug), eq(webRoutes.type, 'static')))
        .all();

      // Delete all routes for this slug
      db.delete(webRoutes).where(eq(webRoutes.slug, request.slug)).run();

      // Remove static asset directory from Caddy host
      if (staticRoutes.length > 0 && caddyIp) {
        const escapedDir = shellEscape(`/srv/www/${request.slug}`);
        try {
          execSync(
            `ssh -o StrictHostKeyChecking=no root@${caddyIp} "rm -rf ${escapedDir}"`,
            { timeout: 30000 },
          );
        } catch {
          // Best-effort cleanup -- log but don't fail
        }
      }

      // Regenerate Caddyfile without the removed routes
      await regenerateAndDeploy(caddyIp, { hostname, primaryDomain, email, acmeCa });
    },
  };
}

async function regenerateAndDeploy(caddyIp: string, config: CaddyfileConfig): Promise<void> {
  const db = getDb();
  const allRoutes = db.select().from(webRoutes).all();

  const caddyfileContent = generateCaddyfile(allRoutes, config);

  // Write Caddyfile to Caddy host
  const escapedContent = shellEscape(caddyfileContent);
  execSync(
    `ssh -o StrictHostKeyChecking=no root@${caddyIp} "cat > /etc/caddy/Caddyfile" <<'CADDYFILE_EOF'\n${caddyfileContent}\nCADDYFILE_EOF`,
    { timeout: 30000 },
  );

  // Reload Caddy
  execSync(
    `ssh -o StrictHostKeyChecking=no root@${caddyIp} "systemctl reload caddy"`,
    { timeout: 30000 },
  );
}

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
