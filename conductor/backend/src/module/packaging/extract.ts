import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { extract as tarExtract } from 'tar';
import { z } from 'zod';
import { parseJsonWithValidation } from '../../validation/schemas';
import { computeFileChecksum } from './checksum';
import { verifySignature } from './signature';

/**
 * Integrity violation types
 */
export interface IntegrityViolation {
  type: 'missing' | 'modified' | 'extra';
  path: string;
  message: string;
}

/**
 * Package extraction result
 */
export interface ExtractResult {
  success: boolean;
  tempDir?: string;
  checksums?: Record<string, string>;
  violations?: IntegrityViolation[];
  error?: string;
}

/**
 * Package verification result
 */
export interface VerifyResult {
  success: boolean;
  violations: IntegrityViolation[];
  error?: string;
}

/**
 * Create temporary directory for extraction
 */
async function createTempDir(): Promise<string> {
  const tempDir = join(process.cwd(), '.tmp-module-extract', Date.now().toString());
  await mkdir(tempDir, { recursive: true });
  return tempDir;
}

/**
 * Extract .netapp package to temporary directory
 *
 * @param packagePath - Path to .netapp file
 * @returns Extraction result with temp directory
 */
export async function extractPackage(packagePath: string): Promise<ExtractResult> {
  if (!existsSync(packagePath)) {
    return { success: false, error: `Package file not found: ${packagePath}` };
  }

  const tempDir = await createTempDir();

  try {
    // Extract tarball
    await tarExtract({
      file: packagePath,
      cwd: tempDir,
    });

    return {
      success: true,
      tempDir,
    };
  } catch (error) {
    // Clean up on error
    await rm(tempDir, { recursive: true, force: true });
    return {
      success: false,
      error: `Failed to extract package: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  }
}

/**
 * Verify package integrity after extraction
 *
 * @param tempDir - Temporary directory with extracted files
 * @param masterKeyPath - Optional master key path
 * @returns Verification result
 */
export async function verifyPackageIntegrity(
  tempDir: string,
  masterKeyPath?: string,
): Promise<VerifyResult> {
  const violations: IntegrityViolation[] = [];

  try {
    // 1. Read signature.sig first
    const signaturePath = join(tempDir, 'signature.sig');
    if (!existsSync(signaturePath)) {
      return {
        success: false,
        violations: [],
        error: 'Missing signature.sig in package',
      };
    }
    const signature = await readFile(signaturePath, 'utf-8');

    // 2. Read checksums.json
    const checksumsPath = join(tempDir, 'checksums.json');
    if (!existsSync(checksumsPath)) {
      return {
        success: false,
        violations: [],
        error: 'Missing checksums.json in package',
      };
    }
    const checksumsJson = await readFile(checksumsPath, 'utf-8');

    // 3. Verify signature IMMEDIATELY - fail fast
    const isValid = await verifySignature(checksumsJson, signature.trim(), masterKeyPath);
    if (!isValid) {
      return {
        success: false,
        violations: [],
        error: 'Signature verification failed - package may be tampered',
      };
    }

    // 4. Parse checksums only after signature verified
    const ChecksumsFileSchema = z.object({
      files: z.record(z.string(), z.string()),
    });
    const checksumsData = parseJsonWithValidation(
      checksumsJson,
      ChecksumsFileSchema,
      'package checksums.json',
    );
    const expectedChecksums: Record<string, string> = checksumsData.files;

    // 5. Validate all expected files exist and have correct checksums
    for (const [filePath, expectedChecksum] of Object.entries(expectedChecksums)) {
      const fullPath = join(tempDir, filePath);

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

    // 6. Check for extra files (not in checksums.json)
    const actualFiles = await scanDirectory(tempDir, tempDir);
    const expectedFiles = new Set(Object.keys(expectedChecksums));

    for (const file of actualFiles) {
      // Skip checksums.json and signature.sig
      if (file === 'checksums.json' || file === 'signature.sig') {
        continue;
      }

      if (!expectedFiles.has(file)) {
        violations.push({
          type: 'extra',
          path: file,
          message: `Unexpected file: ${file}`,
        });
      }
    }

    // 7. Return result
    if (violations.length > 0) {
      return {
        success: false,
        violations,
        error: `Integrity violations found:\n${violations.map((v) => `  - ${v.message}`).join('\n')}`,
      };
    }

    return {
      success: true,
      violations: [],
    };
  } catch (error) {
    return {
      success: false,
      violations,
      error: `Failed to verify package: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  }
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
 * Clean up temporary extraction directory
 */
export async function cleanupTempDir(tempDir: string): Promise<void> {
  try {
    await rm(tempDir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}
