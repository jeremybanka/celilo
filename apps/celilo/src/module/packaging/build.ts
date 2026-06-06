import { execFileSync, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { create as tarCreate } from 'tar';
import { parse as parseYaml } from 'yaml';
import { log } from '../../cli/prompts';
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
  /**
   * Optional release metadata to stamp into the package as `release.json`.
   * `celilo module publish` collects this; `celilo module package` runs
   * without it (no git/CLI context) and ships a package without
   * release.json — that's fine; audit treats absent metadata as
   * "unknown release info" rather than as an error.
   */
  releaseMetadata?: import('./release-metadata').ReleaseMetadata;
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
 * Files/directories to exclude from package.
 *
 * `node_modules` is handled by `shouldExclude` directly (path-aware) so
 * the framework's own `@celilo/*` packages can still be bundled — see
 * the comment on shouldExclude for why.
 */
const EXCLUDE_PATTERNS = [
  '.git',
  '.DS_Store',
  '*.netapp',
  '*.test.ts',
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
 * Check if a path inside the source dir should be excluded from the
 * package.
 *
 * `node_modules` exclusion is path-aware:
 *  - `scripts/node_modules` (the module's hook runtime) is bundled IN FULL
 *    (ISS-0046). Hook scripts run on the target — where the package registry
 *    can be unreachable (the isolated e2e topology, an air-gapped homelab) — so
 *    the `.netapp` must carry not just `@celilo/capabilities` but its
 *    third-party deps too (e.g. `tldts`, `drizzle-orm`). `module import` keeps
 *    this tree and skips the deploy-time `bun install` when it's present.
 *  - Any OTHER `node_modules` (module-root dev deps, etc.) ships only the
 *    framework SDK the module was authored against (`@celilo/capabilities`) —
 *    everything else is dev/test cruft we don't drag in.
 */
function shouldExclude(filePath: string): boolean {
  if (FRAMEWORK_OWNED_PATHS.has(filePath)) return true;

  const segments = filePath.split('/');

  // Module's e2e/ directory at the source root is tests + their deps —
  // not part of the deployed module.
  if (segments[0] === 'e2e') return true;

  const nmIdx = segments.indexOf('node_modules');
  if (nmIdx >= 0) {
    // The hook-script runtime closure: bundle everything so the module's hooks
    // resolve their deps offline on the target. Skip only `.bin` (symlink
    // shims that aren't needed to import or run hooks).
    if (nmIdx >= 1 && segments[nmIdx - 1] === 'scripts') {
      return segments[nmIdx + 1] === '.bin';
    }
    // Other node_modules: keep only @celilo/capabilities (the authored-against
    // SDK), drop the rest.
    if (nmIdx + 1 >= segments.length) return false; // node_modules dir itself
    if (segments[nmIdx + 1] !== '@celilo') return true;
    if (nmIdx + 2 >= segments.length) return false; // node_modules/@celilo dir itself
    return segments[nmIdx + 2] !== 'capabilities';
  }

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

  // Copy source to a temp dir for building. Strategy:
  // - If the source has a package.json, use `bun pm pack` to respect the
  //   `files` field (or .npmignore), copying only what the build needs.
  //   Avoids copying node_modules, build artifacts, git history.
  // - If no package.json (simple modules, test fixtures), fall back to
  //   recursive copy with EXCLUDE_PATTERNS filter.
  const buildDir = mkdtempSync(join(tmpdir(), 'celilo-package-'));
  const hasPackageJson = existsSync(join(sourceDir, 'package.json'));

  try {
    if (hasPackageJson) {
      console.log('Staging source for build (via bun pm pack)...');
      try {
        execSync(`bun pm pack --destination ${buildDir}`, {
          cwd: sourceDir,
          stdio: 'pipe',
          timeout: 60_000,
        });
        const tarballs = execSync(`ls ${buildDir}/*.tgz`, { encoding: 'utf-8' }).trim().split('\n');
        if (tarballs.length === 0) throw new Error('bun pm pack produced no tarball');
        execSync(`tar -xzf ${tarballs[0]} --strip-components=1 -C ${buildDir}`, {
          timeout: 60_000,
        });
        rmSync(tarballs[0], { force: true });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return {
          success: false,
          error: `Failed to stage source for build: ${errMsg}\n\nTip: Add a "files" field to your package.json listing the files/directories needed for the build.`,
        };
      }
    } else {
      console.log('Staging source for build (no package.json, using file copy)...');
      cpSync(sourceDir, buildDir, {
        recursive: true,
        filter: (src) => !shouldExclude(relative(sourceDir, src)),
      });
    }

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
      log.info(`Building module (${manifest.build.command ? 'command' : 'script'})...`);
      // The build runs in a staged copy of the module (buildDir), so
      // relative paths that reach outside the module (e.g. sibling packages
      // in a monorepo) don't resolve. Expose the ORIGINAL unstaged source
      // path so build commands can find siblings via e.g.
      // `$CELILO_MODULE_SOURCE_DIR/../../packages/...`. celilo-registry
      // uses this to compile packages/registry-server into a single-file
      // binary and drop it into the staged ansible files/ dir.
      //
      // Use execFileSync (not execSync) so the command string goes straight
      // to bash without a /bin/sh wrapping pass. Otherwise outer-shell
      // variable expansion would strip shell-only bash variables like
      // $STAGE before bash ever sees them.
      const buildEnv = { ...process.env, CELILO_MODULE_SOURCE_DIR: sourceDir };
      try {
        if (manifest.build.command) {
          execFileSync('bash', ['-c', manifest.build.command], {
            cwd: buildDir,
            stdio: 'inherit',
            timeout: 300_000,
            env: buildEnv,
          });
        } else {
          const script = manifest.build.script as string;
          const cmd = script.endsWith('.sh') ? 'bash' : 'ansible-playbook';
          execFileSync(cmd, [script], {
            cwd: buildDir,
            stdio: 'inherit',
            timeout: 300_000,
            env: buildEnv,
          });
        }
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

    // Stamp release metadata into the build dir BEFORE computing
    // checksums, so the metadata is part of the integrity-verified
    // payload (a future restore can trust the SHA / version it sees).
    if (options.releaseMetadata) {
      const { RELEASE_METADATA_FILENAME } = await import('./release-metadata');
      const metadataPath = join(buildDir, RELEASE_METADATA_FILENAME);
      await writeFile(metadataPath, JSON.stringify(options.releaseMetadata, null, 2));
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
    // Clean up temp build directory
    rmSync(buildDir, { recursive: true, force: true });
  }
}
