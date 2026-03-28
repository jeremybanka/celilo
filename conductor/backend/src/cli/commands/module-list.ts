import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import type { CommandResult } from '../types';

/**
 * Handle module list command
 *
 * Usage: conductor module list
 *
 * @returns Command result
 */
export async function handleModuleList(): Promise<CommandResult> {
  const db = getDb();

  // Query all modules
  const moduleRows = db.select().from(modules).all();

  if (moduleRows.length === 0) {
    return {
      success: true,
      message: 'No modules installed',
    };
  }

  // Format module list
  const lines = ['Installed modules:', ''];
  for (const module of moduleRows) {
    lines.push(`${module.id} (v${module.version}) - ${module.state}`);
    if (module.description) {
      lines.push(`  ${module.description}`);
    }
    if (module.errorMessage) {
      lines.push(`  Error: ${module.errorMessage}`);
    }
    lines.push('');
  }

  return {
    success: true,
    message: lines.join('\n'),
    data: moduleRows,
  };
}
