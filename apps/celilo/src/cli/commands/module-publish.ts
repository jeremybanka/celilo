/**
 * Module publish command — build and publish a module to the registry
 *
 * Usage: celilo module publish <module-dir> --token <token> [--registry <url>] [--version <ver>]
 *
 * The --token flag (or CELILO_PUBLISH_TOKEN env var) must contain a valid
 * publish token configured on the registry server.
 *
 * Version is read from manifest.yml unless --version overrides it. The
 * package revision (+N suffix) must be appended manually or via --revision.
 */

import { rm } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { buildModule } from '../../module/packaging/build';
import { RegistryClient } from '../../registry/client';
import { getArg, getFlag } from '../parser';
import type { CommandResult } from '../types';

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

  if (revisionOverride) {
    const parsed = Number(revisionOverride);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return { success: false, error: '--revision must be a positive integer' };
    }
  }

  const resolvedDir = resolve(moduleDir);

  // Read manifest to get name and version
  let name: string;
  let baseVersion: string;
  try {
    const manifestRaw = await readFile(join(resolvedDir, 'manifest.yml'), 'utf-8');
    const manifest = parseYaml(manifestRaw) as Record<string, unknown>;
    name = String(manifest.id ?? '');
    baseVersion = String(manifest.version ?? '');
    if (!name || !baseVersion) {
      return { success: false, error: 'manifest.yml missing id or version' };
    }
  } catch {
    return { success: false, error: `Could not read manifest.yml in ${resolvedDir}` };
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

  // Build the .netapp into a temp dir
  const tmpPath = join(tmpdir(), `${name}-${version}-${Date.now()}.netapp`);
  console.log(`Building ${name}@${version}...`);

  const buildResult = await buildModule({ sourceDir: resolvedDir, outputPath: tmpPath });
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
    message: `Published ${name}@${version}`,
    data: { name, version },
  };
}
