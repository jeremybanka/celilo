import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { pluginIntegrity, plugins } from '../../db/schema';
import { computeFileChecksum } from './checksum';
import type { IntegrityViolation } from './extract';

/**
 * Audit result for a plugin
 */
export interface AuditResult {
  success: boolean;
  pluginId: string;
  violations: IntegrityViolation[];
  error?: string;
}

/**
 * Recursively scan directory and return all file paths
 */
async function scanDirectory(dir: string, baseDir: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    const relativePath = relative(baseDir, fullPath);

    if (entry.isDirectory()) {
      const subFiles = await scanDirectory(fullPath, baseDir);
      files.push(...subFiles);
    } else if (entry.isFile()) {
      files.push(relativePath);
    }
  }

  return files;
}

/**
 * Audit plugin integrity by verifying checksums
 *
 * @param pluginId - Plugin ID to audit
 * @param db - Database client (optional, for testing)
 * @returns Audit result with any violations found
 */
export async function auditPlugin(
  pluginId: string,
  db = getDb(),
): Promise<AuditResult> {
  const violations: IntegrityViolation[] = [];

  try {
    // Get plugin record
    const plugin = db
      .select()
      .from(plugins)
      .where(eq(plugins.id, pluginId))
      .get();

    if (!plugin) {
      return {
        success: false,
        pluginId,
        violations: [],
        error: `Plugin '${pluginId}' not found`,
      };
    }

    // Get integrity data
    const integrity = db
      .select()
      .from(pluginIntegrity)
      .where(eq(pluginIntegrity.pluginId, pluginId))
      .get();

    if (!integrity) {
      return {
        success: false,
        pluginId,
        violations: [],
        error: `No integrity data found for plugin '${pluginId}'. Plugin may have been imported from a directory instead of a .netapp package.`,
      };
    }

    const expectedChecksums: Record<string, string> = integrity.checksums;
    const pluginDir = plugin.sourcePath;

    // Check if plugin directory exists
    if (!existsSync(pluginDir)) {
      return {
        success: false,
        pluginId,
        violations: [],
        error: `Plugin directory not found: ${pluginDir}`,
      };
    }

    // Validate all expected files exist and have correct checksums
    for (const [filePath, expectedChecksum] of Object.entries(expectedChecksums)) {
      const fullPath = join(pluginDir, filePath);

      if (!existsSync(fullPath)) {
        violations.push({
          type: 'missing',
          path: filePath,
          message: `Missing file: ${filePath}`,
        });
        continue;
      }

      const actualChecksum = await computeFileChecksum(fullPath);
      if (actualChecksum !== expectedChecksum) {
        violations.push({
          type: 'modified',
          path: filePath,
          message: `Checksum mismatch: ${filePath}`,
        });
      }
    }

    // Check for extra files (not in checksums)
    const actualFiles = await scanDirectory(pluginDir, pluginDir);
    const expectedFiles = new Set(Object.keys(expectedChecksums));

    for (const file of actualFiles) {
      if (!expectedFiles.has(file)) {
        violations.push({
          type: 'extra',
          path: file,
          message: `Unexpected file: ${file}`,
        });
      }
    }

    return {
      success: violations.length === 0,
      pluginId,
      violations,
    };
  } catch (error) {
    return {
      success: false,
      pluginId,
      violations,
      error: `Failed to audit plugin: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  }
}
