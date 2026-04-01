import { auditModule } from '../../module/packaging/audit';

/**
 * Audit module integrity
 *
 * Usage: conductor module audit <module-id>
 */
export async function moduleAudit(args: string[]): Promise<void> {
  if (args.length === 0) {
    console.error('Error: Module ID is required');
    console.error('Usage: conductor module audit <module-id>');
    process.exit(1);
  }

  const moduleId = args[0];

  console.log(`Auditing module: ${moduleId}...`);

  const result = await auditModule(moduleId);

  if (result.error) {
    console.error(`Error: ${result.error}`);
    process.exit(1);
  }

  if (result.success) {
    console.log(`✓ Module '${moduleId}' passed integrity check`);
    console.log('  No violations found.');
  } else {
    console.error(`✗ Module '${moduleId}' failed integrity check`);
    console.error(`  Found ${result.violations.length} violation(s):\n`);

    for (const violation of result.violations) {
      const icon = violation.type === 'missing' ? '⚠' : violation.type === 'modified' ? '✗' : '!';
      console.error(`  ${icon} [${violation.type.toUpperCase()}] ${violation.message}`);
    }

    process.exit(1);
  }
}
