/**
 * Ansible Collection Dependency Management
 *
 * Handles version constraint parsing, merging, conflict detection,
 * and automatic collection installation.
 */

import type { AnsibleCollection } from '../manifest/schema';
import { log } from '../cli/prompts';

/**
 * Parsed version constraint
 */
export interface VersionConstraint {
  operator: '>=' | '==' | '<=' | '>' | '<';
  version: SemanticVersion;
}

/**
 * Semantic version (major.minor.patch)
 */
export interface SemanticVersion {
  major: number;
  minor: number;
  patch: number;
}

/**
 * Parse a semantic version string
 *
 * @param versionStr - Version string (e.g., "8.0.0")
 * @returns Parsed semantic version
 */
export function parseSemanticVersion(versionStr: string): SemanticVersion {
  const match = versionStr.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Invalid semantic version: ${versionStr}`);
  }

  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
  };
}

/**
 * Compare two semantic versions
 *
 * @returns -1 if a < b, 0 if a === b, 1 if a > b
 */
export function compareVersions(a: SemanticVersion, b: SemanticVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * Parse a version constraint string
 *
 * @param constraintStr - Constraint string (e.g., ">=8.0.0" or ">=8.0.0,<10.0.0")
 * @returns Array of parsed constraints
 */
export function parseVersionConstraint(constraintStr: string): VersionConstraint[] {
  const parts = constraintStr.split(',').map((s) => s.trim());
  const constraints: VersionConstraint[] = [];

  for (const part of parts) {
    const match = part.match(/^(>=|==|<=|>|<)(\d+\.\d+\.\d+)$/);
    if (!match) {
      throw new Error(`Invalid version constraint: ${part}`);
    }

    constraints.push({
      operator: match[1] as VersionConstraint['operator'],
      version: parseSemanticVersion(match[2]),
    });
  }

  return constraints;
}

/**
 * Check if a version satisfies a single constraint
 */
export function satisfiesConstraint(
  version: SemanticVersion,
  constraint: VersionConstraint,
): boolean {
  const cmp = compareVersions(version, constraint.version);

  switch (constraint.operator) {
    case '>=':
      return cmp >= 0;
    case '==':
      return cmp === 0;
    case '<=':
      return cmp <= 0;
    case '>':
      return cmp > 0;
    case '<':
      return cmp < 0;
  }
}

/**
 * Check if a version satisfies all constraints
 */
export function satisfiesConstraints(
  version: SemanticVersion,
  constraints: VersionConstraint[],
): boolean {
  return constraints.every((c) => satisfiesConstraint(version, c));
}

/**
 * Find the intersection of multiple constraint sets
 *
 * @param constraintSets - Array of constraint sets to intersect
 * @returns Merged constraints, or null if no intersection exists
 */
export function intersectConstraints(
  constraintSets: VersionConstraint[][],
): VersionConstraint[] | null {
  if (constraintSets.length === 0) return [];
  if (constraintSets.length === 1) return constraintSets[0];

  // Flatten all constraints
  const allConstraints = constraintSets.flat();

  // Group by operator type
  const lowerBounds: VersionConstraint[] = [];
  const upperBounds: VersionConstraint[] = [];
  const exactPins: VersionConstraint[] = [];

  for (const constraint of allConstraints) {
    if (constraint.operator === '>=' || constraint.operator === '>') {
      lowerBounds.push(constraint);
    } else if (constraint.operator === '<=' || constraint.operator === '<') {
      upperBounds.push(constraint);
    } else if (constraint.operator === '==') {
      exactPins.push(constraint);
    }
  }

  // If there are multiple exact pins, they must all be the same
  if (exactPins.length > 1) {
    const first = exactPins[0];
    const allSame = exactPins.every((pin) => compareVersions(pin.version, first.version) === 0);
    if (!allSame) {
      return null; // Conflicting exact pins
    }
    return [first]; // All exact pins are the same
  }

  // If there's one exact pin, check it against bounds
  if (exactPins.length === 1) {
    const pin = exactPins[0];
    const satisfiesAll =
      lowerBounds.every((lb) => satisfiesConstraint(pin.version, lb)) &&
      upperBounds.every((ub) => satisfiesConstraint(pin.version, ub));

    return satisfiesAll ? [pin] : null;
  }

  // No exact pins - find the most restrictive lower and upper bounds
  const result: VersionConstraint[] = [];

  // Most restrictive lower bound (highest minimum)
  if (lowerBounds.length > 0) {
    const maxLower = lowerBounds.reduce((max, curr) => {
      const cmp = compareVersions(curr.version, max.version);
      if (cmp > 0) return curr;
      if (cmp === 0 && curr.operator === '>' && max.operator === '>=') return curr;
      return max;
    });
    result.push(maxLower);
  }

  // Most restrictive upper bound (lowest maximum)
  if (upperBounds.length > 0) {
    const minUpper = upperBounds.reduce((min, curr) => {
      const cmp = compareVersions(curr.version, min.version);
      if (cmp < 0) return curr;
      if (cmp === 0 && curr.operator === '<' && min.operator === '<=') return curr;
      return min;
    });
    result.push(minUpper);
  }

  // Check if bounds are compatible
  if (result.length === 2) {
    const [lower, upper] = result;
    const cmp = compareVersions(lower.version, upper.version);

    // Lower bound must be less than upper bound
    if (cmp > 0) return null;

    // If equal, check operators
    if (cmp === 0) {
      // Only valid if both are inclusive (>= and <=)
      if (lower.operator !== '>=' || upper.operator !== '<=') {
        return null;
      }
    }
  }

  return result.length > 0 ? result : [];
}

/**
 * Collection requirement with plugin context
 */
export interface CollectionRequirement {
  name: string;
  constraints: VersionConstraint[];
  pluginId: string;
  reason?: string;
  modules_used?: string[];
}

/**
 * Merged requirement result
 */
export interface MergedRequirement {
  name: string;
  constraints: VersionConstraint[];
  satisfiesAll: boolean;
  conflictingPlugins?: string[];
}

/**
 * Dependency merge result
 */
export interface DependencyMergeResult {
  success: boolean;
  resolved: MergedRequirement[];
  conflicts?: Array<{
    collection: string;
    requirements: Array<{
      pluginId: string;
      version: string;
      reason?: string;
    }>;
  }>;
}

/**
 * Merge Ansible collection requirements from multiple plugins
 *
 * @param requirements - Collection requirements from all plugins
 * @returns Merge result with resolved requirements or conflicts
 */
export function mergeAnsibleRequirements(
  requirements: CollectionRequirement[],
): DependencyMergeResult {
  // Group by collection name
  const byCollection = new Map<string, CollectionRequirement[]>();

  for (const req of requirements) {
    if (!byCollection.has(req.name)) {
      byCollection.set(req.name, []);
    }
    byCollection.get(req.name)!.push(req);
  }

  const resolved: MergedRequirement[] = [];
  const conflicts: DependencyMergeResult['conflicts'] = [];

  // Merge each collection's requirements
  for (const [collectionName, reqs] of byCollection) {
    const constraintSets = reqs.map((r) => r.constraints);
    const merged = intersectConstraints(constraintSets);

    if (merged === null) {
      // CONFLICT
      conflicts.push({
        collection: collectionName,
        requirements: reqs.map((r) => ({
          pluginId: r.pluginId,
          version: formatConstraints(r.constraints),
          reason: r.reason,
        })),
      });
    } else {
      // SUCCESS
      resolved.push({
        name: collectionName,
        constraints: merged,
        satisfiesAll: true,
      });
    }
  }

  return {
    success: conflicts.length === 0,
    resolved,
    conflicts: conflicts.length > 0 ? conflicts : undefined,
  };
}

/**
 * Format constraints as a string
 *
 * @param constraints - Array of constraints
 * @returns Formatted string (e.g., ">=8.0.0" or ">=8.0.0,<10.0.0")
 */
export function formatConstraints(constraints: VersionConstraint[]): string {
  return constraints
    .map((c) => `${c.operator}${c.version.major}.${c.version.minor}.${c.version.patch}`)
    .join(',');
}

/**
 * Format a semantic version as a string
 */
export function formatVersion(version: SemanticVersion): string {
  return `${version.major}.${version.minor}.${version.patch}`;
}

/**
 * Convert AnsibleCollection from manifest to CollectionRequirement
 */
export function collectionToRequirement(
  collection: AnsibleCollection,
  pluginId: string,
): CollectionRequirement {
  return {
    name: collection.name,
    constraints: parseVersionConstraint(collection.version),
    pluginId,
    reason: collection.reason,
    modules_used: collection.modules_used,
  };
}

/**
 * Get all Ansible collection requirements from database
 *
 * @param db - Database client
 * @returns Array of collection requirements from all imported plugins
 */
export async function getAllAnsibleRequirements(
  db: ReturnType<typeof import('../db/client').getDb>,
): Promise<CollectionRequirement[]> {
  const { plugins } = await import('../db/schema');
  const { eq } = await import('drizzle-orm');

  const allPlugins = db.select().from(plugins).all();

  const requirements: CollectionRequirement[] = [];

  for (const plugin of allPlugins) {
    const manifest = plugin.manifestData as { ansible?: { collections?: AnsibleCollection[] } };
    const collections = manifest.ansible?.collections || [];

    for (const collection of collections) {
      requirements.push(collectionToRequirement(collection, plugin.id));
    }
  }

  return requirements;
}

/**
 * Check if importing a plugin would cause Ansible dependency conflicts
 *
 * @param newPluginManifest - Manifest of plugin being imported
 * @param db - Database client
 * @returns Merge result (success=false if conflicts exist)
 */
export async function checkImportConflicts(
  newPluginManifest: { id: string; ansible?: { collections?: AnsibleCollection[] } },
  db: ReturnType<typeof import('../db/client').getDb>,
): Promise<DependencyMergeResult> {
  // Get existing requirements
  const existingRequirements = await getAllAnsibleRequirements(db);

  // Get new plugin's requirements
  const newCollections = newPluginManifest.ansible?.collections || [];
  const newRequirements = newCollections.map((col) =>
    collectionToRequirement(col, newPluginManifest.id),
  );

  // Merge all requirements
  const allRequirements = [...existingRequirements, ...newRequirements];

  return mergeAnsibleRequirements(allRequirements);
}

/**
 * Format conflict error message for display
 *
 * @param conflicts - Array of conflicts from merge result
 * @returns Formatted error message with resolution suggestions
 */
export function formatConflictError(conflicts: DependencyMergeResult['conflicts']): string {
  if (!conflicts || conflicts.length === 0) {
    return 'No conflicts detected';
  }

  const lines: string[] = [
    'Cannot import plugin: Ansible dependency conflicts detected',
    '',
  ];

  for (const conflict of conflicts) {
    lines.push(`Conflict: ${conflict.collection}`);

    for (const req of conflict.requirements) {
      const reasonText = req.reason ? ` (${req.reason})` : '';
      lines.push(`  - ${req.pluginId} requires: ${req.version}${reasonText}`);
    }

    lines.push('');
    lines.push('No version satisfies all constraints.');
    lines.push('');
  }

  lines.push('Resolution options:');
  lines.push('');
  lines.push('1. Update existing plugins to support newer versions:');
  lines.push('   Check if plugin authors have released compatible updates');
  lines.push('');
  lines.push('2. Use a different version of the plugin you\'re importing:');
  lines.push('   Some older versions may have more permissive dependencies');
  lines.push('');
  lines.push('3. Contact plugin authors:');
  lines.push('   Report the compatibility issue so dependencies can be updated');
  lines.push('');
  lines.push('For more information, see:');
  lines.push('  https://docs.conductor.example.com/ansible-dependencies');

  return lines.join('\n');
}

/**
 * Installed collection info
 */
export interface InstalledCollection {
  name: string;
  version: SemanticVersion;
  path: string;
}

/**
 * Dependency cache entry
 */
interface DependencyCacheEntry {
  pluginRequirements: Array<{
    pluginId: string;
    collections: Array<{
      name: string;
      version: string;
      reason?: string;
    }>;
  }>;
  installedCollections: Array<{
    name: string;
    version: string;
  }>;
  lastVerified: number;
}

/**
 * Get path to dependency cache file
 */
function getDependencyCachePath(): string {
  const { homedir } = require('node:os');
  const { join } = require('node:path');
  return join(homedir(), '.conductor', 'ansible-deps-cache.json');
}

/**
 * Load dependency cache
 */
async function loadDependencyCache(): Promise<DependencyCacheEntry | null> {
  const { readFile, access } = await import('node:fs/promises');
  const { constants } = await import('node:fs');

  try {
    const cachePath = getDependencyCachePath();
    await access(cachePath, constants.R_OK);
    const content = await readFile(cachePath, 'utf-8');
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/**
 * Save dependency cache
 */
async function saveDependencyCache(cache: DependencyCacheEntry): Promise<void> {
  const { writeFile, mkdir } = await import('node:fs/promises');
  const { dirname } = await import('node:path');

  try {
    const cachePath = getDependencyCachePath();
    await mkdir(dirname(cachePath), { recursive: true });
    await writeFile(cachePath, JSON.stringify(cache, null, 2), 'utf-8');
  } catch {
    // Non-fatal - cache is optional
  }
}

/**
 * Update dependency cache after installation
 */
export async function updateDependencyCache(
  db: ReturnType<typeof import('../db/client').getDb>,
): Promise<void> {
  try {
    // Get all plugin requirements
    const allRequirements = await getAllAnsibleRequirements(db);
    const pluginMap = new Map<string, CollectionRequirement[]>();

    for (const req of allRequirements) {
      if (!pluginMap.has(req.pluginId)) {
        pluginMap.set(req.pluginId, []);
      }
      pluginMap.get(req.pluginId)!.push(req);
    }

    const pluginRequirements = Array.from(pluginMap.entries()).map(([pluginId, reqs]) => ({
      pluginId,
      collections: reqs.map((r) => ({
        name: r.name,
        version: formatConstraints(r.constraints),
        reason: r.reason,
      })),
    }));

    // Get installed collections
    const installed = await getInstalledCollections();
    const installedCollections = Array.from(installed.values()).map((col) => ({
      name: col.name,
      version: formatVersion(col.version),
    }));

    const cache: DependencyCacheEntry = {
      pluginRequirements,
      installedCollections,
      lastVerified: Date.now(),
    };

    await saveDependencyCache(cache);
  } catch {
    // Non-fatal - cache is optional
  }
}

/**
 * Get list of installed Ansible collections
 *
 * Runs `ansible-galaxy collection list` and parses output
 *
 * @returns Map of collection name to installed version
 */
export async function getInstalledCollections(): Promise<Map<string, InstalledCollection>> {
  const { exec } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execAsync = promisify(exec);

  try {
    const { stdout } = await execAsync('ansible-galaxy collection list --format json');
    const data = JSON.parse(stdout);

    const collections = new Map<string, InstalledCollection>();

    // ansible-galaxy collection list output format:
    // {
    //   "/path/to/collections": {
    //     "namespace.collection": { "version": "1.2.3" }
    //   }
    // }
    for (const [path, pathCollections] of Object.entries(data)) {
      if (typeof pathCollections !== 'object' || pathCollections === null) continue;

      for (const [name, info] of Object.entries(pathCollections as Record<string, unknown>)) {
        if (typeof info === 'object' && info !== null && 'version' in info) {
          const versionStr = (info as { version: string }).version;
          try {
            collections.set(name, {
              name,
              version: parseSemanticVersion(versionStr),
              path: path as string,
            });
          } catch {
            // Skip collections with invalid version strings
            continue;
          }
        }
      }
    }

    return collections;
  } catch (error) {
    // If ansible-galaxy not found or other error, return empty map
    return new Map();
  }
}

/**
 * Install result
 */
export interface InstallResult {
  success: boolean;
  installed: string[];
  skipped: string[];
  error?: string;
  details?: unknown;
}

/**
 * Verify checksum of a file
 *
 * @param filePath - Path to file
 * @param expectedChecksum - Expected SHA256 checksum
 * @returns True if checksum matches, null if file doesn't exist
 */
async function verifyFileChecksum(
  filePath: string,
  expectedChecksum: string,
): Promise<boolean | null> {
  const { createHash } = await import('node:crypto');
  const { readFile, access } = await import('node:fs/promises');
  const { constants } = await import('node:fs');

  try {
    // Check if file exists
    await access(filePath, constants.R_OK);

    const content = await readFile(filePath);
    const hash = createHash('sha256');
    hash.update(content);
    const actualChecksum = hash.digest('hex');
    return actualChecksum === expectedChecksum;
  } catch (error: unknown) {
    // File doesn't exist or can't be read - this is OK, not all files are installed
    return null;
  }
}

/**
 * Verify integrity of installed collection
 *
 * @param collectionInfo - Collection installation info
 * @returns True if integrity checks pass
 */
async function verifyCollectionIntegrity(collectionInfo: InstalledCollection): Promise<boolean> {
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');

  try {
    // Read MANIFEST.json
    const manifestPath = join(
      collectionInfo.path,
      collectionInfo.name.split('.')[0],
      collectionInfo.name.split('.')[1],
      'MANIFEST.json',
    );
    const manifestContent = await readFile(manifestPath, 'utf-8');
    const manifest = JSON.parse(manifestContent);

    // Verify FILES.json checksum
    const filesJsonPath = join(
      collectionInfo.path,
      collectionInfo.name.split('.')[0],
      collectionInfo.name.split('.')[1],
      'FILES.json',
    );

    const expectedFilesChecksum = manifest.file_manifest_file?.chksum_sha256;
    if (!expectedFilesChecksum) {
      // No checksum to verify
      return true;
    }

    const filesChecksumValid = await verifyFileChecksum(filesJsonPath, expectedFilesChecksum);
    if (!filesChecksumValid) {
      console.warn(`  ⚠ Checksum mismatch for FILES.json in ${collectionInfo.name}`);
      return false;
    }

    // Sample verify a few files from FILES.json
    const filesContent = await readFile(filesJsonPath, 'utf-8');
    const filesData = JSON.parse(filesContent);
    const files = (filesData.files || []).filter(
      (f: { ftype: string; chksum_sha256?: string }) =>
        f.ftype === 'file' && f.chksum_sha256,
    );

    // Verify up to 5 random files that exist
    let verified = 0;
    let attempts = 0;
    const maxAttempts = Math.min(20, files.length);

    while (verified < 5 && attempts < maxAttempts) {
      const file = files[Math.floor(Math.random() * files.length)];
      const filePath = join(
        collectionInfo.path,
        collectionInfo.name.split('.')[0],
        collectionInfo.name.split('.')[1],
        file.name,
      );

      const fileChecksumValid = await verifyFileChecksum(filePath, file.chksum_sha256);

      if (fileChecksumValid === false) {
        // File exists but checksum mismatch - this is a real error
        console.warn(`  ⚠ Checksum mismatch for ${file.name} in ${collectionInfo.name}`);
        return false;
      }

      if (fileChecksumValid === true) {
        // File exists and checksum matches
        verified++;
      }

      // If fileChecksumValid === null, file doesn't exist, try another

      attempts++;
    }

    return true;
  } catch {
    // If verification fails, log warning but don't fail install
    return true;
  }
}

/**
 * Install Ansible collections to satisfy requirements
 *
 * @param requirements - Merged requirements from all plugins
 * @returns Install result
 */
export async function installAnsibleCollections(
  requirements: MergedRequirement[],
): Promise<InstallResult> {
  const { exec } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execAsync = promisify(exec);

  const installed: string[] = [];
  const skipped: string[] = [];

  try {
    // Get currently installed collections
    const currentlyInstalled = await getInstalledCollections();

    // Determine what needs to be installed
    for (const req of requirements) {
      const existing = currentlyInstalled.get(req.name);

      // Check if we need to install
      const needsInstall = !existing || !satisfiesConstraints(existing.version, req.constraints);

      if (needsInstall) {
        const constraintStr = formatConstraints(req.constraints);
        // Suppress individual install messages - show summary instead

        try {
          // Install collection to user directory (~/.ansible/collections)
          // This location is standard across all Ansible installations and works with:
          // - Homebrew ansible
          // - Pipx ansible-lint
          // - System ansible
          // - Any other installation method
          await execAsync(
            `ansible-galaxy collection install "${req.name}:${constraintStr}" -p ~/.ansible/collections`,
          );

          installed.push(`${req.name} ${constraintStr}`);

          // Verify integrity after installation
          const freshInstalled = await getInstalledCollections();
          const installedCollection = freshInstalled.get(req.name);
          if (installedCollection) {
            const integrityOk = await verifyCollectionIntegrity(installedCollection);
            if (!integrityOk) {
              console.warn(`  ⚠ Integrity check failed for ${req.name} (non-fatal)`);
            }
          }
        } catch (installError) {
          // Installation failed
          return {
            success: false,
            installed,
            skipped,
            error: `Failed to install ${req.name}`,
            details: installError,
          };
        }
      } else {
        // Already installed and satisfies constraints
        const existingVersionStr = formatVersion(existing.version);
        // Suppress individual skipped messages - show summary instead
        skipped.push(`${req.name} ${existingVersionStr}`);

        // Verify integrity of existing collection
        const integrityOk = await verifyCollectionIntegrity(existing);
        if (!integrityOk) {
          console.warn(`  ⚠ Integrity check failed for ${req.name} (non-fatal)`);
        }
      }
    }

    return {
      success: true,
      installed,
      skipped,
    };
  } catch (error) {
    return {
      success: false,
      installed,
      skipped,
      error: 'Failed to install Ansible collections',
      details: error,
    };
  }
}

/**
 * Install Ansible collections for a plugin being imported
 *
 * Convenience wrapper that checks for conflicts and installs collections
 *
 * @param newPluginManifest - Manifest of plugin being imported
 * @param db - Database client
 * @returns Install result
 */
export async function installCollectionsForPlugin(
  newPluginManifest: { id: string; ansible?: { collections?: AnsibleCollection[] } },
  db: ReturnType<typeof import('../db/client').getDb>,
): Promise<InstallResult> {
  // Check for conflicts first
  const conflictCheck = await checkImportConflicts(newPluginManifest, db);

  if (!conflictCheck.success) {
    return {
      success: false,
      installed: [],
      skipped: [],
      error: formatConflictError(conflictCheck.conflicts),
    };
  }

  // If no collections needed, skip
  if (conflictCheck.resolved.length === 0) {
    return {
      success: true,
      installed: [],
      skipped: [],
    };
  }

  // Install collections
  const installResult = await installAnsibleCollections(conflictCheck.resolved);

  if (installResult.success) {
    // Build complete message with all details
    const lines = ['Installing Ansible collections...'];

    // List each installed collection
    for (const item of installResult.installed) {
      lines.push(`  ${item} installed`);
    }

    // List each skipped collection
    for (const item of installResult.skipped) {
      lines.push(`  ${item} already installed`);
    }

    // Show summary if multiple collections
    const total = installResult.installed.length + installResult.skipped.length;
    if (total > 1) {
      const parts: string[] = [];
      if (installResult.installed.length > 0) {
        parts.push(`${installResult.installed.length} installed`);
      }
      if (installResult.skipped.length > 0) {
        parts.push(`${installResult.skipped.length} skipped`);
      }
      lines.push(`  ${parts.join(', ')}`);
    }

    log.info(lines.join('\n'));
  } else {
    log.info('Installing Ansible collections...');
  }

  return installResult;
}
