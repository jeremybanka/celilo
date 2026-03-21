import { existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getWellKnownCapability, isWellKnown } from '../capabilities/well-known';
import { getPluginStoragePath } from '../config/paths';
import { type DbClient, getDb } from '../db/client';
import { capabilities, pluginIntegrity, plugins } from '../db/schema';
import type { NewPlugin, NewPluginIntegrity } from '../db/schema';
import type { PluginManifest } from '../manifest/schema';
import { validateManifest, validateZoneRequirements } from '../manifest/validate';
import { parseJsonWithValidation } from '../validation/schemas';
import { cleanupTempDir, extractPackage, verifyPackageIntegrity } from './packaging/extract';

/**
 * Plugin import options
 */
export interface PluginImportOptions {
  sourcePath: string;
  targetBasePath?: string;
  db?: DbClient;
  flags?: Record<string, string | boolean>;
}

/**
 * Plugin import result
 */
export interface PluginImportSuccess {
  success: true;
  pluginId: string;
  targetPath: string;
}

export interface PluginImportError {
  success: false;
  error: string;
  details?: unknown;
}

export type PluginImportResult = PluginImportSuccess | PluginImportError;

/**
 * Get default target base path for plugin storage
 * Uses platform-specific defaults with environment variable overrides
 */
function getDefaultTargetBase(): string {
  return getPluginStoragePath();
}

/**
 * Validate plugin directory structure
 *
 * Policy function (Rule 10.1) - validates input only, no side effects
 *
 * @param sourcePath - Path to plugin directory
 * @returns Error message if invalid, null if valid
 */
export function validatePluginDirectory(sourcePath: string): string | null {
  // Check directory exists
  if (!existsSync(sourcePath)) {
    return `Plugin directory does not exist: ${sourcePath}`;
  }

  // Check it's a directory
  const stats = statSync(sourcePath);
  if (!stats.isDirectory()) {
    return `Path is not a directory: ${sourcePath}`;
  }

  // Check manifest.yml exists
  const manifestPath = join(sourcePath, 'manifest.yml');
  if (!existsSync(manifestPath)) {
    return 'manifest.yml not found in plugin directory';
  }

  return null;
}

/**
 * Read and validate manifest from plugin directory
 *
 * Policy function - reads and validates, no database access
 *
 * @param sourcePath - Path to plugin directory
 * @returns Validated manifest or error
 */
export async function readPluginManifest(
  sourcePath: string,
): Promise<{ success: true; manifest: PluginManifest } | { success: false; error: string }> {
  const manifestPath = join(sourcePath, 'manifest.yml');

  let yamlContent: string;
  try {
    yamlContent = await readFile(manifestPath, 'utf-8');
  } catch (error) {
    return {
      success: false,
      error: `Failed to read manifest.yml: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  }

  const validationResult = validateManifest(yamlContent);

  if (!validationResult.success) {
    const errorMessages = validationResult.errors.map((e) => `${e.path}: ${e.message}`).join(', ');
    return {
      success: false,
      error: `Manifest validation failed: ${errorMessages}`,
    };
  }

  // Phase 6: Validate zone requirements for capabilities
  const zoneValidation = validateZoneRequirements(validationResult.data);
  if (zoneValidation) {
    const errorMessages = zoneValidation.errors.map((e) => `${e.path}: ${e.message}`).join('\n');
    return {
      success: false,
      error: `Zone validation failed:\n${errorMessages}`,
    };
  }

  return {
    success: true,
    manifest: validationResult.data,
  };
}

/**
 * Copy plugin files to target directory
 *
 * Execution function (Rule 10.1) - performs file I/O
 *
 * @param sourcePath - Source plugin directory
 * @param targetPath - Target directory to copy to
 */
export async function copyPluginFiles(sourcePath: string, targetPath: string): Promise<void> {
  // Create target directory
  await mkdir(targetPath, { recursive: true });

  // Get all files in source directory
  async function copyRecursive(src: string, dest: string) {
    const entries = await readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = join(src, entry.name);
      const destPath = join(dest, entry.name);

      // Skip checksums.json and signature.sig - these are metadata files
      if (entry.name === 'checksums.json' || entry.name === 'signature.sig') {
        continue;
      }

      if (entry.isDirectory()) {
        await mkdir(destPath, { recursive: true });
        await copyRecursive(srcPath, destPath);
      } else if (entry.isFile()) {
        await copyFile(srcPath, destPath);
      }
    }
  }

  await copyRecursive(sourcePath, targetPath);
}

/**
 * Insert plugin into database
 *
 * Execution function - performs database write
 *
 * @param manifest - Validated manifest
 * @param targetPath - Target path where files are stored
 * @param db - Database client (optional, for testing)
 * @returns Inserted plugin record
 */
export async function insertPluginToDb(
  manifest: PluginManifest,
  targetPath: string,
  db = getDb(),
): Promise<void> {
  const newPlugin: NewPlugin = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    sourcePath: targetPath,
    manifestData: manifest as Record<string, unknown>,
    state: 'IMPORTED',
  };

  db.insert(plugins).values(newPlugin).run();
}

/**
 * Check if plugin already exists in database
 *
 * @param pluginId - Plugin ID to check
 * @param db - Database client (optional, for testing)
 * @returns True if plugin exists
 */
export function pluginExists(pluginId: string, db = getDb()): boolean {
  const existing = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  return existing !== undefined;
}

/**
 * Validate well-known capabilities
 *
 * Policy function - checks if plugin's well-known capabilities are valid:
 * 1. No other plugin provides the same well-known capability (uniqueness)
 * 2. Plugin's zone matches capability's required zone (zone enforcement)
 *
 * @param manifest - Plugin manifest
 * @param db - Database client
 * @returns Error message if invalid, null if valid
 */
export async function validateWellKnownCapabilities(
  manifest: PluginManifest,
  db = getDb(),
): Promise<string | null> {
  const providedCapabilities = manifest.provides?.capabilities ?? [];

  for (const capability of providedCapabilities) {
    // Skip non-well-known capabilities
    if (!isWellKnown(capability.name)) {
      continue;
    }

    const wellKnown = getWellKnownCapability(capability.name);

    // Check 1: Capability uniqueness - only one plugin can provide this capability
    const existingCapability = await db
      .select()
      .from(capabilities)
      .where(eq(capabilities.capabilityName, capability.name))
      .all();

    if (existingCapability.length > 0) {
      const conflictingPlugin = existingCapability[0];
      return `Well-known capability '${capability.name}' is already provided by plugin '${conflictingPlugin.pluginId}'. A home lab can only have one plugin providing this capability. Remove '${conflictingPlugin.pluginId}' before importing this plugin.`;
    }

    // Check 2: Zone enforcement - plugin must be in the correct zone
    const pluginZone = manifest.resources?.machine?.zone;

    if (wellKnown.zone_enforced && pluginZone) {
      if (pluginZone !== wellKnown.required_zone) {
        return `Capability '${capability.name}' requires zone='${wellKnown.required_zone}' (security requirement). Plugin manifest specifies zone='${pluginZone}'. Update the plugin manifest to use the correct zone.`;
      }
    }
  }

  return null;
}

/**
 * Import a plugin from a directory or .netapp package
 *
 * Orchestration function (Rule 10.1) - coordinates policy, planning, and execution
 * This is the main entry point for plugin import
 *
 * @param options - Import options
 * @returns Import result
 */
export async function importPlugin(options: PluginImportOptions): Promise<PluginImportResult> {
  const { sourcePath, targetBasePath = getDefaultTargetBase(), db = getDb(), flags = {} } = options;

  let actualSourcePath = sourcePath;
  let tempDir: string | null = null;
  let checksums: Record<string, string> | null = null;
  let signature: string | null = null;

  try {
    // Check if source is a .netapp package
    if (sourcePath.endsWith('.netapp')) {
      // Extract and verify package
      const extractResult = await extractPackage(sourcePath);
      if (!extractResult.success || !extractResult.tempDir) {
        return { success: false, error: extractResult.error || 'Failed to extract package' };
      }

      tempDir = extractResult.tempDir;

      // Verify package integrity
      const verifyResult = await verifyPackageIntegrity(tempDir);
      if (!verifyResult.success) {
        await cleanupTempDir(tempDir);
        return {
          success: false,
          error: verifyResult.error || 'Package integrity verification failed',
        };
      }

      // Read checksums and signature for database storage
      const checksumsJson = await readFile(join(tempDir, 'checksums.json'), 'utf-8');
      const ChecksumsFileSchema = z.object({
        files: z.record(z.string(), z.string()),
      });
      const checksumsData = parseJsonWithValidation(
        checksumsJson,
        ChecksumsFileSchema,
        'package checksums.json',
      );
      checksums = checksumsData.files;
      signature = await readFile(join(tempDir, 'signature.sig'), 'utf-8');

      // Use extracted directory as source
      actualSourcePath = tempDir;
    }

    // Policy: Validate directory structure
    const dirError = validatePluginDirectory(actualSourcePath);
    if (dirError) {
      if (tempDir) await cleanupTempDir(tempDir);
      return { success: false, error: dirError };
    }

    // Policy: Read and validate manifest
    const manifestResult = await readPluginManifest(actualSourcePath);
    if (!manifestResult.success) {
      if (tempDir) await cleanupTempDir(tempDir);
      return { success: false, error: manifestResult.error };
    }

    const manifest = manifestResult.manifest;

    // Policy: Check if plugin already exists
    if (pluginExists(manifest.id, db)) {
      if (tempDir) await cleanupTempDir(tempDir);
      return {
        success: false,
        error: `Plugin '${manifest.id}' already exists. Use update or remove it first.`,
      };
    }

    // Policy: Validate well-known capabilities (import-time check)
    const capabilityError = await validateWellKnownCapabilities(manifest, db);
    if (capabilityError) {
      if (tempDir) await cleanupTempDir(tempDir);
      return {
        success: false,
        error: capabilityError,
      };
    }

    // Policy: Validate template variable references (import-time check)
    const { validatePluginTemplates, formatTemplateValidationErrors } = await import(
      '../manifest/template-validator'
    );
    const templateValidation = await validatePluginTemplates(actualSourcePath, manifest);
    if (!templateValidation.success) {
      if (tempDir) await cleanupTempDir(tempDir);
      return {
        success: false,
        error: formatTemplateValidationErrors(templateValidation.errors),
      };
    }

    // Policy: Check for Ansible dependency conflicts and install collections
    const { installCollectionsForPlugin } = await import('../ansible/dependencies');
    const installResult = await installCollectionsForPlugin(manifest, db);

    if (!installResult.success) {
      if (tempDir) await cleanupTempDir(tempDir);
      return {
        success: false,
        error: installResult.error || 'Failed to install Ansible collections',
        details: installResult.details,
      };
    }

    // Execution: Validate capability access if plugin requires capabilities
    if (manifest.requires?.capabilities && manifest.requires.capabilities.length > 0) {
      const { validateCapabilityAccess } = await import('../capabilities/validation');
      const accessResult = await validateCapabilityAccess(manifest, db.$client);

      if (!accessResult.success) {
        if (tempDir) await cleanupTempDir(tempDir);
        return {
          success: false,
          error: accessResult.error || 'Capability access denied',
          details: accessResult.details,
        };
      }
    }

    // Planning: Determine target path
    const targetPath = join(targetBasePath, manifest.id);

    // Execution: Copy files
    try {
      await copyPluginFiles(actualSourcePath, targetPath);
    } catch (error) {
      if (tempDir) await cleanupTempDir(tempDir);
      return {
        success: false,
        error: 'Failed to copy plugin files',
        details: error,
      };
    }

    // Execution: Insert to database
    try {
      await insertPluginToDb(manifest, targetPath, db);
    } catch (error) {
      if (tempDir) await cleanupTempDir(tempDir);
      return {
        success: false,
        error: 'Failed to insert plugin to database',
        details: error,
      };
    }

    // Execution: Register capabilities if plugin provides them
    if (manifest.provides?.capabilities && manifest.provides.capabilities.length > 0) {
      const { registerPluginCapabilities } = await import('../capabilities/registration');
      const capResult = await registerPluginCapabilities(manifest.id, manifest, db.$client, flags);

      if (!capResult.success) {
        if (tempDir) await cleanupTempDir(tempDir);
        return {
          success: false,
          error: capResult.error || 'Failed to register plugin capabilities',
          details: capResult.details,
        };
      }
    }

    // Execution: Store integrity data
    // For .netapp packages: store checksums + signature
    // For directory imports: calculate and store checksums (no signature)
    try {
      let finalChecksums: Record<string, string>;
      let finalSignature: string | null = null;

      if (checksums && signature) {
        // From .netapp package - already verified
        finalChecksums = checksums;
        finalSignature = signature.trim();
      } else {
        // From directory - calculate checksums now
        const { computeChecksums } = await import('./packaging/build');
        const checksumsData = await computeChecksums(targetPath);
        finalChecksums = checksumsData.files;
        // No signature for directory imports
      }

      const integrityData: NewPluginIntegrity = {
        pluginId: manifest.id,
        checksums: finalChecksums,
        signature: finalSignature,
      };
      db.insert(pluginIntegrity).values(integrityData).run();
    } catch (error) {
      // Non-fatal - plugin is already imported
      console.warn('Warning: Failed to store plugin integrity data', error);
    }

    // Update dependency cache
    try {
      const { updateDependencyCache } = await import('../ansible/dependencies');
      await updateDependencyCache(db);
    } catch (error) {
      // Non-fatal - cache is optional
      console.warn('Warning: Failed to update dependency cache', error);
    }

    // Cleanup temp directory if used
    if (tempDir) {
      await cleanupTempDir(tempDir);
    }

    return {
      success: true,
      pluginId: manifest.id,
      targetPath,
    };
  } catch (error) {
    // Cleanup on unexpected error
    if (tempDir) {
      await cleanupTempDir(tempDir);
    }
    return {
      success: false,
      error: 'Unexpected error during import',
      details: error,
    };
  }
}
