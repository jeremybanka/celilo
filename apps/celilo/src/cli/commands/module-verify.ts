import { auditModule } from '../../module/packaging/audit';
import type { CommandResult } from '../types';

/**
 * Verify module integrity (signature + checksums).
 *
 * Usage: celilo module verify <module-id>
 *
 * Renamed from `module audit` per CELILO_UPDATE D11 — `audit` is now
 * reserved for system-level drift detection (`celilo system audit`).
 * The legacy `module audit` continues to work via a deprecation alias
 * (see `module-audit.ts`).
 *
 * Returns a CommandResult so the dispatcher controls process exit
 * behavior.
 */
export async function moduleVerify(args: string[]): Promise<CommandResult> {
  if (args.length === 0) {
    return {
      success: false,
      error: 'Module ID is required\n\nUsage: celilo module verify <module-id>',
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
