import { auditModule } from '../../module/packaging/audit';
import type { CommandResult } from '../types';

/**
 * Audit module integrity
 *
 * Usage: conductor module audit <module-id>
 *
 * Returns a CommandResult so the dispatcher controls process exit
 * behavior. An earlier implementation called `process.exit()` directly,
 * which killed the persistent CLI process used by `CLIContext` in
 * integration tests.
 */
export async function moduleAudit(args: string[]): Promise<CommandResult> {
  if (args.length === 0) {
    return {
      success: false,
      error: 'Module ID is required\n\nUsage: conductor module audit <module-id>',
    };
  }

  const moduleId = args[0];

  const result = await auditModule(moduleId);

  if (result.error) {
    return { success: false, error: result.error };
  }

  if (result.success) {
    return {
      success: true,
      message: `Module '${moduleId}' passed integrity check\n  No violations found.`,
    };
  }

  // Build a multi-line failure message that includes every violation.
  const violationLines = result.violations.map((v) => {
    const icon = v.type === 'missing' ? '⚠' : v.type === 'modified' ? '✗' : '!';
    return `  ${icon} [${v.type.toUpperCase()}] ${v.message}`;
  });

  return {
    success: false,
    error: [
      `Module '${moduleId}' failed integrity check`,
      `  Found ${result.violations.length} violation(s):`,
      ...violationLines,
    ].join('\n'),
  };
}
