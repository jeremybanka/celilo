/**
 * Plugin debugging commands
 * Show detailed plugin information including auto-derived values
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { plugins } from '../../db/schema';
import type { PluginManifest } from '../../manifest/schema';
import { buildResolutionContext } from '../../variables/context';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin show-config command
 * Shows ALL configuration including auto-derived values
 *
 * Usage: conductor plugin show-config <plugin-id>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handlePluginShowConfig(args: string[]): Promise<CommandResult> {
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin show-config <plugin-id>`,
    };
  }

  const pluginId = getArg(args, 0);
  if (!pluginId) {
    return {
      success: false,
      error: 'Plugin ID is required',
    };
  }

  const db = getDb();

  // Check if plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  try {
    // Build resolution context to get ALL config (including auto-derived)
    const context = await buildResolutionContext(pluginId, db);

    const lines = [`Complete configuration for ${pluginId}:`, ''];

    // Group config by source
    const userConfig: string[] = [];
    const autoConfig: string[] = [];

    for (const [key, value] of Object.entries(context.selfConfig)) {
      // Skip internal/derived keys that aren't useful for display
      if (key.startsWith('resources.machine.')) continue;

      const line = `  ${key} = ${value}`;

      // Categorize: inventory.* and some others are auto-derived
      if (
        key.startsWith('inventory.') ||
        key === 'vmid' ||
        key === 'container_ip' ||
        key === 'gateway' ||
        key === 'vlan' ||
        key === 'subnet' ||
        key === 'bridge'
      ) {
        autoConfig.push(line);
      } else {
        userConfig.push(line);
      }
    }

    if (userConfig.length > 0) {
      lines.push('User Configuration:');
      lines.push(...userConfig);
      lines.push('');
    }

    if (autoConfig.length > 0) {
      lines.push('Auto-Derived Configuration:');
      lines.push(...autoConfig);
      lines.push('');
    }

    // Show zone if set
    if (context.selfConfig.zone) {
      lines.push(`Network Zone: ${context.selfConfig.zone}`);
    }

    return {
      success: true,
      message: lines.join('\n'),
      data: context.selfConfig,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to get plugin configuration: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Handle plugin show-zone command
 * Shows which zone the plugin is in
 *
 * Usage: conductor plugin show-zone <plugin-id>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handlePluginShowZone(args: string[]): Promise<CommandResult> {
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin show-zone <plugin-id>`,
    };
  }

  const pluginId = getArg(args, 0);
  if (!pluginId) {
    return {
      success: false,
      error: 'Plugin ID is required',
    };
  }

  const db = getDb();

  // Check if plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();
  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  try {
    // Build resolution context to get zone
    const context = await buildResolutionContext(pluginId, db);
    const manifest = plugin.manifestData as PluginManifest;

    const zone = context.selfConfig.zone || manifest.resources?.machine?.zone;

    if (!zone) {
      return {
        success: true,
        message: `Plugin ${pluginId} has no zone configured`,
      };
    }

    const zoneDescriptions: Record<string, string> = {
      dmz: 'DMZ (Public-facing services)',
      app: 'Application (Internal services)',
      secure: 'Secure (Authentication/Database)',
      external: 'External (VPS/Cloud)',
    };

    const description = zoneDescriptions[zone] || 'Unknown zone';

    const lines = [`Plugin: ${pluginId}`, `Zone: ${zone} - ${description}`, ''];

    // Show network config if available
    if (zone !== 'external') {
      lines.push('Network Configuration:');
      if (context.selfConfig.gateway) lines.push(`  Gateway: ${context.selfConfig.gateway}`);
      if (context.selfConfig.vlan) lines.push(`  VLAN: ${context.selfConfig.vlan}`);
      if (context.selfConfig.subnet) lines.push(`  Subnet: ${context.selfConfig.subnet}`);
      if (context.selfConfig.bridge) lines.push(`  Bridge: ${context.selfConfig.bridge}`);
    } else {
      lines.push('External zone (VPS/Cloud) - no local network config');
    }

    return {
      success: true,
      message: lines.join('\n'),
      data: {
        zone,
        network:
          zone !== 'external'
            ? {
                gateway: context.selfConfig.gateway,
                vlan: context.selfConfig.vlan,
                subnet: context.selfConfig.subnet,
                bridge: context.selfConfig.bridge,
              }
            : null,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to get plugin zone: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
