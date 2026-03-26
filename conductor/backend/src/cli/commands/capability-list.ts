import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { capabilities, plugins } from '../../db/schema';
import type { CommandResult } from '../types';

/**
 * Handle capability list command
 *
 * Usage: conductor capability list
 *
 * @returns Command result with all registered capabilities
 */
export async function handleCapabilityList(): Promise<CommandResult> {
  const db = getDb();

  const rows = db
    .select({
      capabilityName: capabilities.capabilityName,
      version: capabilities.version,
      pluginId: capabilities.pluginId,
      pluginState: plugins.state,
    })
    .from(capabilities)
    .innerJoin(plugins, eq(capabilities.pluginId, plugins.id))
    .all();

  if (rows.length === 0) {
    return {
      success: true,
      message:
        'No capabilities registered\n\nCapabilities are registered when plugins with "provides.capabilities" are imported.',
    };
  }

  const lines = ['Registered capabilities:', ''];
  for (const row of rows) {
    lines.push(
      `${row.capabilityName} v${row.version} (provided by: ${row.pluginId}, state: ${row.pluginState})`,
    );
  }

  return {
    success: true,
    message: lines.join('\n'),
    data: rows,
  };
}
