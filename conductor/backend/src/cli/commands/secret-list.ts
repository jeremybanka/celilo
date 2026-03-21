/**
 * Secret list command
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { plugins, secrets } from '../../db/schema';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle secret list command
 *
 * Usage: conductor secret list <plugin-id>
 *
 * Lists all secrets declared in the plugin manifest and shows which ones are configured.
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleSecretList(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor secret list <plugin-id>`,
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

  // Get declared secrets from manifest
  const manifest = plugin.manifestData as Record<string, unknown>;
  const secretsSection = manifest.secrets as
    | {
        declares?: Array<{ name: string; type?: string; required?: boolean; description?: string }>;
      }
    | undefined;
  const declaredSecrets = secretsSection?.declares || [];

  if (declaredSecrets.length === 0) {
    return {
      success: true,
      message: `Plugin '${pluginId}' declares no secrets`,
    };
  }

  // Get configured secrets from database
  const configuredSecrets = db
    .select({ name: secrets.name })
    .from(secrets)
    .where(eq(secrets.pluginId, pluginId))
    .all();

  const configuredNames = new Set(configuredSecrets.map((s) => s.name));

  // Build output
  const lines: string[] = [`\nSecrets for plugin '${pluginId}':\n`];

  for (const secret of declaredSecrets) {
    const isConfigured = configuredNames.has(secret.name);
    const status = isConfigured ? '✓' : '✗';
    const statusText = isConfigured ? 'configured' : 'not configured';
    const requiredText = secret.required ? ' (required)' : '';

    lines.push(`  ${status} ${secret.name} - ${statusText}${requiredText}`);
    if (secret.description) {
      lines.push(`    ${secret.description}`);
    }
  }

  // Summary
  const configuredCount = declaredSecrets.filter((s) => configuredNames.has(s.name)).length;
  const totalCount = declaredSecrets.length;
  lines.push(`\nConfigured: ${configuredCount}/${totalCount}`);

  return {
    success: true,
    message: lines.join('\n'),
  };
}
