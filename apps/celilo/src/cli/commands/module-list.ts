import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import { hasFlag } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle module list command
 *
 * Usage: celilo module list [--json]
 *
 * @returns Command result
 */
export async function handleModuleList(
  flags: Record<string, string | boolean> = {},
): Promise<CommandResult> {
  const db = getDb();

  // Query all modules
  const moduleRows = db.select().from(modules).all();

  // Stable machine-readable roster — the backbone the MCP composite
  // troubleshooting tools correlate audit findings against (ce-77i.5).
  if (hasFlag(flags, 'json')) {
    return {
      success: true,
      message: JSON.stringify({ modules: moduleRows }, null, 2),
      rawOutput: true,
      data: moduleRows,
    };
  }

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
