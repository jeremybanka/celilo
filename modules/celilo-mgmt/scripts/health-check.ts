/**
 * celilo-mgmt — health_check hook.
 *
 * Verifies the management server's state is internally consistent:
 *
 *   - celilo DB exists at the configured path and is readable.
 *   - The host appears in its own machine pool (self-registration
 *     succeeded at install time).
 *   - The event-bus dispatcher has a live heartbeat (ISS-0086) — a
 *     management box without one silently drops every event-driven
 *     reconcile, so it is unhealthy, full stop.
 *
 * Future versions add: build-bus receiver port open,
 * terraform-state-dir present, backup schedule configured.
 */

import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { defineHook } from '@celilo/capabilities';
import type { CeliloMgmtConfig } from '../celilo/types';
import { DISPATCHER_REMEDIATION, probeDispatcher } from './dispatcher-liveness';

export default defineHook<CeliloMgmtConfig, [], [], 'health_check'>({
  hook: 'health_check',
  requires: [],
  optional: [],
  handler: async ({ config, logger }) => {
    logger.info(`Checking celilo DB at ${config.db_path}`);
    if (!existsSync(config.db_path)) {
      return {
        status: 'unhealthy',
        checks: [
          {
            name: 'celilo-db',
            status: 'fail',
            message: `celilo DB not found at ${config.db_path}. Did on_install run?`,
          },
        ],
      };
    }

    // `celilo machine list` exits non-zero if the DB is missing or
    // schema-mismatched; covers most "is the daemon healthy" failure
    // modes without spinning up the bus dispatcher.
    process.env.CELILO_DB_PATH = config.db_path;
    try {
      const out = execSync('celilo machine list', { encoding: 'utf-8' });
      if (!out.includes(config.hostname)) {
        return {
          status: 'unhealthy',
          checks: [
            {
              name: 'self-registration',
              status: 'fail',
              message: `Self-host ${config.hostname} not present in 'celilo machine list' — re-run on_install?`,
            },
          ],
        };
      }
    } catch (err) {
      return {
        status: 'unhealthy',
        checks: [
          {
            name: 'machine-list',
            status: 'fail',
            message: `'celilo machine list' failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      };
    }

    // Dispatcher liveness (ISS-0086): without a running dispatcher,
    // every event-driven reconcile dies on the bus unnoticed.
    let dispatcherStatus: string;
    try {
      dispatcherStatus = probeDispatcher();
    } catch (err) {
      dispatcherStatus = `unanswerable (${err instanceof Error ? err.message : String(err)})`;
    }
    if (dispatcherStatus !== 'healthy' && dispatcherStatus !== 'recovering') {
      return {
        status: 'unhealthy',
        checks: [
          {
            name: 'event-dispatcher',
            status: 'fail',
            message: `Bus health is '${dispatcherStatus}'. ${DISPATCHER_REMEDIATION}`,
          },
        ],
      };
    }

    logger.info('celilo-mgmt healthy');
    return {
      status: 'healthy',
      checks: [
        { name: 'celilo-db', status: 'pass', message: `DB present at ${config.db_path}` },
        {
          name: 'self-registration',
          status: 'pass',
          message: `${config.hostname} present in machine pool`,
        },
        {
          name: 'event-dispatcher',
          status: 'pass',
          message: `Bus health is '${dispatcherStatus}'`,
        },
      ],
    };
  },
});
