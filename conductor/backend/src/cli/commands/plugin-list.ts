import { getDb } from '../../db/client';
import { plugins } from '../../db/schema';
import type { CommandResult } from '../types';

/**
 * Handle plugin list command
 *
 * Usage: conductor plugin list
 *
 * @returns Command result
 */
export async function handlePluginList(): Promise<CommandResult> {
  const db = getDb();

  // Query all plugins
  const pluginRows = db.select().from(plugins).all();

  if (pluginRows.length === 0) {
    return {
      success: true,
      message: 'No plugins installed',
    };
  }

  // Format plugin list
  const lines = ['Installed plugins:', ''];
  for (const plugin of pluginRows) {
    lines.push(`${plugin.id} (v${plugin.version}) - ${plugin.state}`);
    if (plugin.description) {
      lines.push(`  ${plugin.description}`);
    }
    if (plugin.errorMessage) {
      lines.push(`  Error: ${plugin.errorMessage}`);
    }
    lines.push('');
  }

  return {
    success: true,
    message: lines.join('\n'),
    data: pluginRows,
  };
}
