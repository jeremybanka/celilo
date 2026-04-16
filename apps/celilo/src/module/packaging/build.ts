import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { create as tarCreate } from 'tar';
import { parse as parseYaml } from 'yaml';
import { validateModuleDirectory } from '../import';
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
 * Module build options
 */
export interface ModuleBuildOptions {
  sourceDir: string;
  outputPath?: string;
  masterKeyPath?: string;
}

/**
 * Module build result
 */
export interface ModuleBuildResult {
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
 * Path-relative files the framework manages and that should never be
 * bundled into a `.netapp` package. `celilo/types.d.ts` is generated
 * post-import by `module import` (HOOK_API_V2 Phase 2 belt-and-suspenders),
 * so shipping the local copy would just stamp the package with whatever
 * was on the author's disk at build time — including potentially stale
 * versions if the manifest changed since.
 */
const FRAMEWORK_OWNED_PATHS = new Set(['celilo/types.d.ts']);

/**
 * Check if file should be excluded
 */
function shouldExclude(filePath: string): boolean {
  if (FRAMEWORK_OWNED_PATHS.has(filePath)) return true;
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
 * Compute checksums for all files in module directory
 *
 * @param sourceDir - Module source directory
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
 * Build a module package (.netapp file)
 *
 * @param options - Build options
 * @returns Build result
 */
export async function buildModule(options: ModuleBuildOptions): Promise<ModuleBuildResult> {
  const { sourceDir, outputPath, masterKeyPath } = options;

  // Validate source directory
  const dirError = validateModuleDirectory(sourceDir);
  if (dirError) {
    return { success: false, error: dirError };
  }

  // Copy source to a temp directory so the build doesn't pollute the
  // source tree and avoids workspace resolution issues (e.g., a
  // monorepo's root package.json triggering bun workspace linking).
  const buildDir = mkdtempSync(join(tmpdir(), 'celilo-package-'));

  try {
    console.log('Copying source to build directory...');
    cpSync(sourceDir, buildDir, {
      recursive: true,
      filter: (src) => !shouldExclude(relative(sourceDir, src)),
    });

    // Read manifest to get module ID
    const manifestPath = join(buildDir, 'manifest.yml');
    const manifestContent = await readFile(manifestPath, 'utf-8');
    const idMatch = manifestContent.match(/^id:\s*["']?([a-z0-9-]+)["']?/m);
    if (!idMatch) {
      return { success: false, error: 'Could not extract module ID from manifest.yml' };
    }
    const moduleId = idMatch[1];

    // Run build if manifest declares one
    const manifest = parseYaml(manifestContent);
    if (manifest.build?.command || manifest.build?.script) {
      const buildCmd = manifest.build.command
        ? `bash -c ${JSON.stringify(manifest.build.command)}`
        : manifest.build.script.endsWith('.sh')
          ? `bash ${manifest.build.script}`
          : `ansible-playbook ${manifest.build.script}`;

      console.log(`Building module (${manifest.build.command ? 'command' : 'script'})...`);
      try {
        execSync(buildCmd, {
          cwd: buildDir,
          stdio: 'inherit',
          timeout: 300_000,
        });
      } catch (buildError) {
        const msg = buildError instanceof Error ? buildError.message : String(buildError);
        return { success: false, error: `Auto-build failed: Build exited with code ${msg}` };
      }

      // Verify artifacts exist
      if (manifest.build.artifacts) {
        const missing = manifest.build.artifacts.filter(
          (a: string) => !existsSync(join(buildDir, a)),
        );
        if (missing.length > 0) {
          return {
            success: false,
            error: `Build succeeded but artifacts missing: ${missing.join(', ')}`,
          };
        }
      }
    }

    // Compute checksums
    const checksumsData = await computeChecksums(buildDir);
    const checksumsJson = JSON.stringify(checksumsData, null, 2);

    // Sign checksums
    const signature = await signChecksums(checksumsJson, masterKeyPath);

    // Write checksums.json and signature.sig into build dir
    const checksumsPath = join(buildDir, 'checksums.json');
    const signaturePath = join(buildDir, 'signature.sig');
    await writeFile(checksumsPath, checksumsJson);
    await writeFile(signaturePath, signature);

    // Create tarball
    const finalOutputPath = outputPath || join(process.cwd(), `${moduleId}.netapp`);
    await tarCreate(
      {
        file: finalOutputPath,
        cwd: buildDir,
        gzip: true,
      },
      ['checksums.json', 'signature.sig', ...Object.keys(checksumsData.files)],
    );

    return {
      success: true,
      packagePath: finalOutputPath,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to build module: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  } finally {
    // Clean up temp directory
    rmSync(buildDir, { recursive: true, force: true });
  }
}
