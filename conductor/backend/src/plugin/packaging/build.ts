import { createWriteStream } from 'node:fs';
import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { create as tarCreate } from 'tar';
import { validatePluginDirectory } from '../import';
import { computeFileChecksum } from './checksum';
import { signChecksums } from './signature';

/**
 * Checksums data structure
 */
export interface ChecksumsData {
  version: string;
  generated: string;
  files: Record<string, string>; // filepath -> xxhash
}

/**
 * Plugin build options
 */
export interface PluginBuildOptions {
  sourceDir: string;
  outputPath?: string;
  masterKeyPath?: string;
}

/**
 * Plugin build result
 */
export interface PluginBuildResult {
  success: boolean;
  packagePath?: string;
  error?: string;
}

/**
 * Files/directories to exclude from package
 */
const EXCLUDE_PATTERNS = [
  '.git',
  'node_modules',
  '.DS_Store',
  '*.netapp',
  'checksums.json',
  'signature.sig',
];

/**
 * Check if file should be excluded
 */
function shouldExclude(filePath: string): boolean {
  const name = basename(filePath);
  return EXCLUDE_PATTERNS.some((pattern) => {
    if (pattern.startsWith('*')) {
      return name.endsWith(pattern.slice(1));
    }
    return name === pattern;
  });
}

/**
 * Recursively scan directory and collect all files
 *
 * @param dir - Directory to scan
 * @param baseDir - Base directory for relative paths
 * @returns Array of relative file paths
 */
async function scanDirectory(dir: string, baseDir: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    const relativePath = relative(baseDir, fullPath);

    if (shouldExclude(relativePath)) {
      continue;
    }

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
 * Compute checksums for all files in plugin directory
 *
 * @param sourceDir - Plugin source directory
 * @returns Checksums data
 */
export async function computeChecksums(sourceDir: string): Promise<ChecksumsData> {
  const files = await scanDirectory(sourceDir, sourceDir);
  const checksums: Record<string, string> = {};

  for (const file of files) {
    const fullPath = join(sourceDir, file);
    const checksum = await computeFileChecksum(fullPath);
    checksums[file] = checksum;
  }

  return {
    version: '1.0',
    generated: new Date().toISOString(),
    files: checksums,
  };
}

/**
 * Build a plugin package (.netapp file)
 *
 * @param options - Build options
 * @returns Build result
 */
export async function buildPlugin(options: PluginBuildOptions): Promise<PluginBuildResult> {
  const { sourceDir, outputPath, masterKeyPath } = options;

  // Validate source directory
  const dirError = validatePluginDirectory(sourceDir);
  if (dirError) {
    return { success: false, error: dirError };
  }

  try {
    // Read manifest to get plugin ID
    const manifestPath = join(sourceDir, 'manifest.yml');
    const manifestContent = await readFile(manifestPath, 'utf-8');
    const idMatch = manifestContent.match(/^id:\s*["']?([a-z0-9-]+)["']?/m);
    if (!idMatch) {
      return { success: false, error: 'Could not extract plugin ID from manifest.yml' };
    }
    const pluginId = idMatch[1];

    // Compute checksums
    const checksumsData = await computeChecksums(sourceDir);
    const checksumsJson = JSON.stringify(checksumsData, null, 2);

    // Sign checksums
    const signature = await signChecksums(checksumsJson, masterKeyPath);

    // Write temporary checksums.json and signature.sig
    const checksumsPath = join(sourceDir, 'checksums.json');
    const signaturePath = join(sourceDir, 'signature.sig');
    await writeFile(checksumsPath, checksumsJson);
    await writeFile(signaturePath, signature);

    try {
      // Create tarball
      const finalOutputPath = outputPath || join(process.cwd(), `${pluginId}.netapp`);
      await tarCreate(
        {
          file: finalOutputPath,
          cwd: sourceDir,
          gzip: true,
        },
        ['checksums.json', 'signature.sig', ...Object.keys(checksumsData.files)],
      );

      return {
        success: true,
        packagePath: finalOutputPath,
      };
    } finally {
      // Clean up temporary files
      await Promise.all([
        unlink(checksumsPath).catch(() => {}),
        unlink(signaturePath).catch(() => {}),
      ]);
    }
  } catch (error) {
    return {
      success: false,
      error: `Failed to build plugin: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  }
}
