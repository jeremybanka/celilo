import { auditPlugin } from '../../plugin/packaging/audit';

/**
 * Audit plugin integrity
 *
 * Usage: conductor plugin audit <plugin-id>
 */
export async function pluginAudit(args: string[]): Promise<void> {
  if (args.length === 0) {
    console.error('Error: Plugin ID is required');
    console.error('Usage: conductor plugin audit <plugin-id>');
    process.exit(1);
  }

  const pluginId = args[0];

  console.log(`Auditing plugin: ${pluginId}...`);

  const result = await auditPlugin(pluginId);

  if (result.error) {
    console.error(`Error: ${result.error}`);
    process.exit(1);
  }

  if (result.success) {
    console.log(`✓ Plugin '${pluginId}' passed integrity check`);
    console.log('  No violations found.');
  } else {
    console.error(`✗ Plugin '${pluginId}' failed integrity check`);
    console.error(`  Found ${result.violations.length} violation(s):\n`);

    for (const violation of result.violations) {
      const icon = violation.type === 'missing' ? '⚠' : violation.type === 'modified' ? '✗' : '!';
      console.error(`  ${icon} [${violation.type.toUpperCase()}] ${violation.message}`);
    }

    process.exit(1);
  }
}
