#!/usr/bin/env node
/**
 * celilo-mcp entry point.
 *
 *   celilo-mcp auth setup   — enroll the RO/RW principals, print grant lines
 *   celilo-mcp              — run the MCP stdio server
 */

import { formatSetupReport, setupAuth } from './auth';
import { loadPartialConfig } from './config';
import { startServer } from './server';

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args[0] === 'auth' && args[1] === 'setup') {
    const partial = loadPartialConfig();
    if (!partial.server || !partial.defaultUser) {
      process.stderr.write(
        'Warning: config is missing `server`/`defaultUser` — keys will be generated but their\n' +
          'paths will NOT be saved. Set them (CELILO_MCP_SERVER / CELILO_MCP_USER or the config\n' +
          'file) and re-run `celilo-mcp auth setup` to persist.\n\n',
      );
    }
    const report = setupAuth();
    process.stdout.write(`${formatSetupReport(report)}\n`);
    return;
  }

  await startServer();
}

// This module is the `celilo-mcp` bin's sole entry — never imported as a
// library — so always run. (A `import.meta`-based entry guard would misfire when
// the bin is invoked through a symlink, which is exactly how npm/npx expose it.)
main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
