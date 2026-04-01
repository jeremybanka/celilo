import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { moduleIntegrity, modules } from '../../db/schema';
import { computeFileChecksum } from './checksum';
import type { IntegrityViolation } from './extract';

/**
 * Audit result for a module
 */
export interface AuditResult {
  success: boolean;
  moduleId: string;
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
 * Audit module integrity by verifying checksums
 *
 * @param moduleId - Module ID to audit
 * @param db - Database client (optional, for testing)
 * @returns Audit result with any violations found
 */
export async function auditModule(moduleId: string, db = getDb()): Promise<AuditResult> {
  const violations: IntegrityViolation[] = [];

  try {
    // Get module record
    const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();

    if (!module) {
      return {
        success: false,
        moduleId,
        violations: [],
        error: `Module '${moduleId}' not found`,
      };
    }

    // Get integrity data
    const integrity = db
      .select()
      .from(moduleIntegrity)
      .where(eq(moduleIntegrity.moduleId, moduleId))
      .get();

    if (!integrity) {
      return {
        success: false,
        moduleId,
        violations: [],
        error: `No integrity data found for module '${moduleId}'.`,
      };
    }

    const expectedChecksums: Record<string, string> = integrity.checksums;
    const moduleDir = module.sourcePath;

    // Check if module directory exists
    if (!existsSync(moduleDir)) {
      return {
        success: false,
        moduleId,
        violations: [],
        error: `Module directory not found: ${moduleDir}`,
      };
    }

    // Validate all expected files exist and have correct checksums
    for (const [filePath, expectedChecksum] of Object.entries(expectedChecksums)) {
      const fullPath = join(moduleDir, filePath);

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
    const actualFiles = await scanDirectory(moduleDir, moduleDir);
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
      moduleId,
      violations,
    };
  } catch (error) {
    return {
      success: false,
      moduleId,
      violations,
      error: `Failed to audit module: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  }
}
