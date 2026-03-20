/**
 * Status Command
 * Show overall system and plugin status
 */

import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { capabilities, pluginConfigs, plugins, systemConfig, systemSecrets } from '../../db/schema';
import type { PluginManifest } from '../../manifest/schema';
import type { CommandResult } from '../types';

/**
 * Determine plugin status based on configuration and filesystem
 */
async function determinePluginStatus(
  _pluginId: string,
  manifest: PluginManifest,
  configs: (typeof pluginConfigs.$inferSelect)[],
  generatedPath: string,
): Promise<{
  status: 'IMPORTED' | 'CONFIGURED' | 'GENERATED' | 'DEPLOYED' | 'NEEDS_UPDATE';
  missingCount?: number;
}> {
  // Check if generated directory exists and has recent files
  if (existsSync(generatedPath)) {
    // TODO: In Phase 1, add DEPLOYED and NEEDS_UPDATE detection
    // For now, if generated exists, it's GENERATED
    return { status: 'GENERATED' };
  }

  // Check if all required variables are set
  const requiredVars = manifest.variables?.declares?.filter((v) => v.required) || [];
  const configMap = new Map(configs.map((c) => [c.key, true]));

  const missingVars = requiredVars.filter((v) => !configMap.has(v.name));

  if (missingVars.length === 0 && requiredVars.length > 0) {
    return { status: 'CONFIGURED' };
  }

  if (missingVars.length > 0) {
    return { status: 'IMPORTED', missingCount: missingVars.length };
  }

  // No required variables, but some config set
  if (configs.length > 0) {
    return { status: 'CONFIGURED' };
  }

  return { status: 'IMPORTED' };
}

/**
 * Handle status command
 *
 * Usage: conductor status
 *
 * @returns Command result with system and plugin status
 */
export async function handleStatus(): Promise<CommandResult> {
  const db = getDb();

  try {
    const lines: string[] = ['Conductor Status', ''];

    // System Configuration
    lines.push('System Configuration:');

    const configs = await db.select().from(systemConfig).all();
    const secrets = await db.select().from(systemSecrets).all();

    // Count how many secrets have values
    const setSecrets = secrets.filter((s) => s.encryptedValue).length;
    const totalSecrets = secrets.length;

    lines.push('  ✓ Database initialized');
    lines.push(`  ${configs.length > 0 ? '✓' : '⚠'} System config: ${configs.length} key(s) set`);

    if (totalSecrets === 0) {
      lines.push('  ℹ No system secrets configured');
    } else if (setSecrets === totalSecrets) {
      lines.push(`  ✓ System secrets: ${setSecrets}/${totalSecrets} set`);
    } else {
      const missing = totalSecrets - setSecrets;
      lines.push(`  ⚠ System secrets: ${setSecrets}/${totalSecrets} set (${missing} missing)`);
    }

    lines.push('');

    // Plugin Status
    const allPlugins = await db.select().from(plugins).all();

    lines.push(`Plugins: ${allPlugins.length} total`);
    lines.push('');

    if (allPlugins.length === 0) {
      lines.push('  (none)');
    } else {
      for (const plugin of allPlugins) {
        const manifest = plugin.manifestData as PluginManifest;

        // Get plugin configurations
        const pluginConfigsList = await db
          .select()
          .from(pluginConfigs)
          .where(eq(pluginConfigs.pluginId, plugin.id))
          .all();

        // Determine status
        const generatedPath = join(plugin.sourcePath, 'generated');
        const statusInfo = await determinePluginStatus(
          plugin.id,
          manifest,
          pluginConfigsList,
          generatedPath,
        );

        // Status icon
        const icon = statusInfo.status === 'GENERATED' ? '✓' : '⚠';

        lines.push(`  ${icon} ${plugin.id} (v${plugin.version})`);
        lines.push(`    Status: ${statusInfo.status}`);

        // Type: VPS or Container
        const zone = manifest.resources?.machine?.zone;
        if (zone) {
          lines.push(`    Type: Container (${zone.toUpperCase()})`);

          // Show VMID/IP if allocated
          const { ipAllocations } = await import('../../db/schema');
          const allocation = await db
            .select()
            .from(ipAllocations)
            .where(eq(ipAllocations.pluginId, plugin.id))
            .get();

          if (allocation) {
            lines.push(`    VMID: ${allocation.vmid}, IP: ${allocation.containerIp}`);
          }
        } else if (manifest.variables?.declares?.some((v) => v.name === 'vps_ip')) {
          lines.push('    Type: VPS-based');
        }

        // Show capabilities
        const pluginCapabilities = await db
          .select()
          .from(capabilities)
          .where(eq(capabilities.pluginId, plugin.id))
          .all();

        if (manifest.requires?.capabilities && manifest.requires.capabilities.length > 0) {
          const requires = manifest.requires.capabilities.map((c) => c.name).join(', ');
          lines.push(`    Requires: ${requires}`);
        }

        if (pluginCapabilities.length > 0) {
          const provides = pluginCapabilities.map((c) => c.capabilityName).join(', ');
          lines.push(`    Provides: ${provides}`);
        }

        // Show missing config count
        if (statusInfo.missingCount && statusInfo.missingCount > 0) {
          lines.push(
            `    Missing: Configuration incomplete (${statusInfo.missingCount} required variable${statusInfo.missingCount > 1 ? 's' : ''})`,
          );
        }

        // Show when last generated (if applicable)
        if (statusInfo.status === 'GENERATED') {
          try {
            const stats = await stat(generatedPath);
            const age = Date.now() - stats.mtimeMs;
            const ageHours = Math.floor(age / (1000 * 60 * 60));
            const ageDays = Math.floor(ageHours / 24);

            let ageStr: string;
            if (ageDays > 0) {
              ageStr = `${ageDays} day${ageDays > 1 ? 's' : ''} ago`;
            } else if (ageHours > 0) {
              ageStr = `${ageHours} hour${ageHours > 1 ? 's' : ''} ago`;
            } else {
              ageStr = 'recently';
            }

            lines.push(`    Last generated: ${ageStr}`);
          } catch {
            // Ignore stat errors
          }
        }

        lines.push('');
      }
    }

    // Legend
    lines.push('Legend:');
    lines.push('  IMPORTED      - Plugin imported, not configured');
    lines.push('  CONFIGURED    - Configuration complete, not generated');
    lines.push('  GENERATED     - Infrastructure code generated, not deployed');
    lines.push('  DEPLOYED      - Running in production (not yet implemented)');
    lines.push('  NEEDS_UPDATE  - Configuration changed, needs regeneration (not yet implemented)');

    return {
      success: true,
      message: lines.join('\n'),
    };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
