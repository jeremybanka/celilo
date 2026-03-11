/**
 * Plugin Build Service
 *
 * Executes plugin build scripts (Ansible playbooks) in Nix environments
 * to compile custom software binaries before deployment.
 *
 * Example: Caddy with RFC2136 DNS provider
 */

import { exec } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import { pluginBuilds, plugins } from '../db/schema';
import type { BuildStatus, PluginManifest } from '../manifest/schema';
import { shellEscape } from '../utils/shell';

const execAsync = promisify(exec);

/**
 * Build result
 */
export interface BuildResult {
  success: boolean;
  artifacts?: string[];
  buildLog?: string;
  error?: string;
}

/**
 * Build artifact from manifest (simple path string)
 */
export type BuildArtifact = string;

/**
 * Build status record from database
 */
export interface BuildStatusRecord {
  status: BuildStatus;
  artifacts: string[];
  builtAt: Date;
  buildLog?: string;
}

/**
 * Detect if plugin uses Nix environment
 * Policy function - checks for flake.nix existence
 *
 * @param pluginPath - Path to plugin directory
 * @returns True if flake.nix exists
 */
function detectNixEnvironment(pluginPath: string): boolean {
  const flakePath = `${pluginPath}/flake.nix`;
  return existsSync(flakePath);
}

/**
 * Check if nix command is available
 * Policy function - validates nix availability
 *
 * @returns True if nix command can be executed
 */
async function isNixAvailable(): Promise<boolean> {
  try {
    await execAsync('nix --version');
    return true;
  } catch {
    return false;
  }
}

/**
 * Execute build playbook
 * Execution function - runs ansible-playbook command
 *
 * @param pluginPath - Path to plugin directory
 * @param playbookPath - Path to build playbook (relative to plugin)
 * @param useNix - Whether to run inside Nix environment
 * @returns Build output
 */
async function executeBuildPlaybook(
  pluginPath: string,
  playbookPath: string,
  useNix: boolean,
): Promise<{ stdout: string; stderr: string }> {
  const fullPlaybookPath = `${pluginPath}/${playbookPath}`;

  if (!existsSync(fullPlaybookPath)) {
    throw new Error(`Build playbook not found: ${playbookPath}`);
  }

  // Build command (use shellEscape to handle paths with spaces/special chars)
  let command: string;
  if (useNix) {
    // Run inside Nix development shell
    command = `cd ${shellEscape(pluginPath)} && nix develop --command ansible-playbook ${shellEscape(playbookPath)}`;
  } else {
    // Run with system Ansible
    command = `cd ${shellEscape(pluginPath)} && ansible-playbook ${shellEscape(playbookPath)}`;
  }

  try {
    const result = await execAsync(command, {
      maxBuffer: 10 * 1024 * 1024, // 10MB buffer for build output
    });
    return result;
  } catch (error) {
    // execAsync throws on non-zero exit code
    if (error && typeof error === 'object' && 'stdout' in error && 'stderr' in error) {
      return {
        stdout: (error as { stdout: string }).stdout,
        stderr: (error as { stderr: string }).stderr,
      };
    }
    throw error;
  }
}

/**
 * Verify build artifacts exist
 * Policy function - validates file existence
 *
 * @param artifacts - List of artifact paths from manifest (relative to plugin directory)
 * @param pluginPath - Plugin directory path
 * @returns Array of [artifactPath, exists, size]
 */
function verifyBuildArtifacts(
  artifacts: BuildArtifact[],
  pluginPath: string,
): Array<{ path: string; exists: boolean; size?: number }> {
  const results: Array<{ path: string; exists: boolean; size?: number }> = [];

  for (const artifactPath of artifacts) {
    // Resolve relative to plugin directory
    const fullPath = join(pluginPath, artifactPath);
    const exists = existsSync(fullPath);
    let size: number | undefined;

    if (exists) {
      const stats = statSync(fullPath);
      size = stats.size;
    }

    results.push({ path: fullPath, exists, size });
  }

  return results;
}

/**
 * Format bytes to human-readable size
 * Policy function - formatting
 *
 * @param bytes - Size in bytes
 * @returns Formatted string (e.g., "48.2 MB")
 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Record build metadata in database
 * Execution function - database write
 *
 * @param pluginId - Plugin identifier
 * @param version - Plugin version
 * @param artifacts - List of artifact paths
 * @param status - Build status
 * @param buildLog - Build output log
 * @param environment - Build environment (nix or system)
 * @param db - Database client
 */
async function recordBuildMetadata(
  pluginId: string,
  version: string,
  artifacts: string[],
  status: BuildStatus,
  buildLog: string,
  environment: 'nix' | 'system' | null,
  db: Database,
): Promise<void> {
  await db.insert(pluginBuilds).values({
    pluginId,
    version,
    artifacts,
    status,
    buildLog,
    environment,
  });
}

/**
 * Build plugin from source
 * Orchestrator function - coordinates build workflow
 *
 * @param pluginId - Plugin identifier
 * @param db - Database client
 * @returns Build result
 */
export async function buildPluginFromSource(
  pluginId: string,
  db: Database,
): Promise<BuildResult> {
  // Fetch plugin from database
  const plugin = await db.select().from(plugins).where(eq(plugins.id, pluginId)).get();

  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  const manifest = plugin.manifestData as PluginManifest;

  // Check if plugin has build section
  if (!manifest.build) {
    return {
      success: false,
      error: `Plugin ${pluginId} does not have a build section in manifest`,
    };
  }

  const { script, artifacts } = manifest.build;
  const pluginPath = plugin.sourcePath;

  // Detect Nix environment and verify availability
  const nixDetected = detectNixEnvironment(pluginPath);
  const nixAvailable = nixDetected ? await isNixAvailable() : false;
  const useNix = nixDetected && nixAvailable;
  const environment: 'nix' | 'system' = useNix ? 'nix' : 'system';

  console.log(`Building ${pluginId}...`);
  if (useNix) {
    console.log('ℹ Entering Nix environment (flake.nix detected)...');
  } else if (nixDetected && !nixAvailable) {
    console.log('⚠️  flake.nix detected but nix command not available - using system Ansible');
  }

  try {
    // Execute build script
    const { stdout, stderr } = await executeBuildPlaybook(pluginPath, script, useNix);
    const buildLog = `${stdout}\n${stderr}`.trim();

    // Verify artifacts
    if (artifacts && artifacts.length > 0) {
      console.log('Verifying build artifacts...');
      const verification = verifyBuildArtifacts(artifacts, pluginPath);
      const allExist = verification.every((v) => v.exists);

      if (!allExist) {
        const missing = verification.filter((v) => !v.exists);
        const errorMsg = `Build failed: Missing artifacts:\n${missing.map((m) => `  - ${m.path}`).join('\n')}`;

        // Record failed build
        await recordBuildMetadata(
          pluginId,
          manifest.version,
          [],
          'failed',
          `${buildLog}\n\n${errorMsg}`,
          environment,
          db,
        );

        return {
          success: false,
          error: errorMsg,
          buildLog,
        };
      }

      // Display artifact info
      for (const result of verification) {
        const sizeStr = result.size ? ` (${formatBytes(result.size)})` : '';
        console.log(`✓ Artifact verified: ${result.path}${sizeStr}`);
      }

      // Record successful build
      const artifactPaths = verification.map((v) => v.path);
      await recordBuildMetadata(
        pluginId,
        manifest.version,
        artifactPaths,
        'success',
        buildLog,
        environment,
        db,
      );

      return {
        success: true,
        artifacts: artifactPaths,
        buildLog,
      };
    }

    // No artifacts defined, just record success
    await recordBuildMetadata(pluginId, manifest.version, [], 'success', buildLog, environment, db);

    return {
      success: true,
      artifacts: [],
      buildLog,
    };
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    const buildLog = `Build failed: ${errorMsg}`;

    // Record failed build
    await recordBuildMetadata(pluginId, manifest.version, [], 'failed', buildLog, environment, db);

    return {
      success: false,
      error: errorMsg,
      buildLog,
    };
  }
}

/**
 * Get plugin build status
 * Execution function - database query
 *
 * @param pluginId - Plugin identifier
 * @param db - Database client
 * @returns Build status record or null if never built
 */
export async function getPluginBuildStatus(
  pluginId: string,
  db: Database,
): Promise<BuildStatusRecord | null> {
  const build = await db
    .select()
    .from(pluginBuilds)
    .where(eq(pluginBuilds.pluginId, pluginId))
    .orderBy(pluginBuilds.builtAt)
    .limit(1)
    .get();

  if (!build) {
    return null;
  }

  return {
    status: build.status,
    artifacts: build.artifacts as string[],
    builtAt: new Date(build.builtAt),
    buildLog: build.buildLog || undefined,
  };
}

/**
 * Verify build artifacts still exist
 * Policy function - validates current state of artifacts
 *
 * @param artifactPaths - List of full artifact paths (from database)
 * @returns True if all artifacts exist
 */
export function verifyArtifactsExist(artifactPaths: string[]): boolean {
  for (const path of artifactPaths) {
    if (!existsSync(path)) {
      return false;
    }
  }
  return true;
}
