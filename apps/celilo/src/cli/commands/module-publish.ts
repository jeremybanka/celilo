/**
 * Module publish command — build and publish a module to the registry.
 *
 * Usage: celilo module publish <module-dir> --token <token>
 *                              [--registry <url>] [--revision <n>]
 *                              [--message "release note"] [--allow-dirty]
 *
 * The --token flag (or CELILO_PUBLISH_TOKEN env var) must contain a valid
 * publish token configured on the registry server.
 *
 * Per CELILO_UPDATE D4 (strict-publish) the manifest's capability
 * versions are validated against `CAPABILITY_CONTRACT_VERSIONS` from
 * `@celilo/capabilities` before any build work; a mismatch refuses
 * the publish so a stale manifest can't ship code that doesn't match
 * its claimed contract.
 *
 * Per CELILO_UPDATE D5, every published .netapp carries a
 * `release.json` with git SHA / branch / dirty flag / publish
 * timestamp / CLI version / optional --message.
 */

import { rm } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  CAPABILITY_CONTRACT_VERSIONS,
  type KnownCapabilityName,
  compareProviderToRuntime,
} from '@celilo/capabilities';
import { parse as parseYaml } from 'yaml';
import { buildModule } from '../../module/packaging/build';
import {
  buildReleaseMetadata,
  collectGitInfo,
  makeRealGitRunner,
  readInstalledCliVersion,
} from '../../module/packaging/release-metadata';
import { RegistryClient } from '../../registry/client';
import { getArg, getFlag, hasFlag } from '../parser';
import type { CommandResult } from '../types';

interface ManifestCapabilityClaim {
  name: string;
  version: string;
}

interface ManifestForPublish {
  id: string;
  version: string;
  provides?: { capabilities?: ManifestCapabilityClaim[] };
  requires?: { capabilities?: ManifestCapabilityClaim[] };
}

function isKnownCapability(name: string): name is KnownCapabilityName {
  return name in CAPABILITY_CONTRACT_VERSIONS;
}

/**
 * Strict-publish: every `provides[X].version` must match the framework's
 * runtime registry; every `requires[X].version` must be at most the
 * framework's runtime version (consumers can require older minors of
 * still-supported majors).
 *
 * Exported for testing.
 */
export function validateCapabilityVersions(manifest: ManifestForPublish): string[] {
  const errors: string[] = [];

  for (const p of manifest.provides?.capabilities ?? []) {
    if (!isKnownCapability(p.name)) continue;
    const runtime = CAPABILITY_CONTRACT_VERSIONS[p.name];
    const r = compareProviderToRuntime(p.version, runtime);
    if (!r.compatible) {
      errors.push(
        `provides[${p.name}].version is ${p.version} but framework registry is ${runtime} ` +
          `(${r.reason}). Update the manifest, then retry.`,
      );
    }
  }

  for (const need of manifest.requires?.capabilities ?? []) {
    if (!isKnownCapability(need.name)) continue;
    const runtime = CAPABILITY_CONTRACT_VERSIONS[need.name];
    // Treat the runtime as the de-facto provider for publish-time validation:
    // if a consumer's manifest claims it requires a contract newer than the
    // framework even has registered, no in-tree provider can satisfy it.
    const r = compareProviderToRuntime(need.version, runtime);
    if (!r.compatible && r.reason === 'major_mismatch_higher') {
      errors.push(
        `requires[${need.name}].version is ${need.version} but framework registry is ${runtime}. Bump the framework before publishing, or lower the manifest version.`,
      );
    }
  }

  return errors;
}

export async function handleModulePublish(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  const moduleDir = getArg(args, 0);
  if (!moduleDir) {
    return {
      success: false,
      error:
        'Module directory required\n\nUsage: celilo module publish <module-dir> --token <token>',
    };
  }

  const token = getFlag(flags, 'token', '') || process.env.CELILO_PUBLISH_TOKEN || '';
  if (!token) {
    return {
      success: false,
      error: 'Publish token required — pass --token <token> or set CELILO_PUBLISH_TOKEN',
    };
  }

  const registryUrl = getFlag(flags, 'registry', '');
  const revisionOverride = getFlag(flags, 'revision', '');
  const message = getFlag(flags, 'message', '') || null;
  const allowDirty = hasFlag(flags, 'allow-dirty');

  if (revisionOverride) {
    const parsed = Number(revisionOverride);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return { success: false, error: '--revision must be a positive integer' };
    }
  }

  const resolvedDir = resolve(moduleDir);

  // Read manifest
  let manifest: ManifestForPublish;
  try {
    const manifestRaw = await readFile(join(resolvedDir, 'manifest.yml'), 'utf-8');
    manifest = parseYaml(manifestRaw) as ManifestForPublish;
    if (!manifest.id || !manifest.version) {
      return { success: false, error: 'manifest.yml missing id or version' };
    }
  } catch {
    return { success: false, error: `Could not read manifest.yml in ${resolvedDir}` };
  }
  const name = manifest.id;
  const baseVersion = manifest.version;

  // Strict-publish: refuse on capability version mismatch (D4).
  const capErrors = validateCapabilityVersions(manifest);
  if (capErrors.length > 0) {
    return {
      success: false,
      error: [
        `Capability version validation failed for ${name}@${baseVersion}:`,
        ...capErrors.map((e) => `  • ${e}`),
      ].join('\n'),
    };
  }

  // Collect git state. Refuse a dirty tree unless --allow-dirty.
  const gitInfo = collectGitInfo(resolvedDir, makeRealGitRunner());
  if (gitInfo.dirty && !allowDirty) {
    return {
      success: false,
      error: [
        `Working tree at ${resolvedDir} has uncommitted changes.`,
        'Refusing to publish — commit (or stash) your changes, or pass --allow-dirty to override.',
      ].join('\n'),
    };
  }

  // Determine package revision: --revision flag, or query the registry for next rev
  let revision: number;
  if (revisionOverride) {
    revision = Number(revisionOverride);
  } else {
    const client = new RegistryClient(registryUrl || undefined);
    try {
      const entries = await client.getIndex(name);
      const existingRevs = entries
        .filter((e) => e.vers.startsWith(`${baseVersion}+`))
        .map((e) => Number(e.vers.split('+')[1]))
        .filter((n) => Number.isInteger(n));
      revision = existingRevs.length > 0 ? Math.max(...existingRevs) + 1 : 1;
    } catch {
      // Registry unreachable — start at +1
      revision = 1;
    }
  }

  const version = `${baseVersion}+${revision}`;

  // Assemble release metadata for the .netapp.
  const releaseMetadata = buildReleaseMetadata({
    moduleId: name,
    version,
    git: gitInfo,
    cliVersion: readInstalledCliVersion(),
    message,
  });

  // Build the .netapp into a temp dir
  const tmpPath = join(tmpdir(), `${name}-${version}-${Date.now()}.netapp`);
  console.log(`Building ${name}@${version}...`);

  const buildResult = await buildModule({
    sourceDir: resolvedDir,
    outputPath: tmpPath,
    releaseMetadata,
  });
  if (!buildResult.success || !buildResult.packagePath) {
    return { success: false, error: buildResult.error ?? 'Build failed' };
  }

  // Publish
  const client = new RegistryClient(registryUrl || undefined);
  try {
    console.log(`Publishing ${name}@${version} to ${client.baseUrl}...`);
    await client.publish({ name, version, netappPath: buildResult.packagePath, token });
  } catch (err) {
    return {
      success: false,
      error: `Publish failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    await rm(tmpPath, { force: true });
  }

  return {
    success: true,
    message: `Published ${name}@${version}${message ? ` — "${message}"` : ''}`,
    data: { name, version, releaseMetadata },
  };
}
