/**
 * Integration test: bus-mediated config interview drives a deploy
 * through the CLI subprocess.
 *
 * Pre-stage 4 this file tested the `--no-interactive` abort-on-missing-
 * config behavior. With the bus path that abort doesn't exist; the
 * deploy fires `config.required.*` / `secret.required.*` events when
 * something's missing and waits for a responder to answer. The
 * Layer 1 unit tests (bus-secret-flow / bus-ensure-flow) cover the
 * interview functions directly. What this test adds is end-to-end
 * proof that the wiring through `module deploy` in a real subprocess
 * (CLIContext / runCli) actually emits and consumes those events.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { startBusResponderFixture } from '../../src/test-utils/bus-responder';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';
import { skipIntegration } from '../../src/test-utils/integration-guard';

// Same ansible-galaxy dependency: the deploy under test imports a module that
// declares Ansible collections (celilo#703).
describe.skipIf(skipIntegration({ tools: ['ansible-galaxy'] }))(
  'bus-mediated deploy interview (via CLI subprocess)',
  () => {
    let ctx: IntegrationTestContext;
    let cli: CLIContext;

    // ensure-test-provider has one required user var (`domains`) and
    // one required secret (`ddns_passwords`). It declares no hooks
    // (`hooks: {}`) so the deploy completes after the interview phase
    // — no machine/terraform required.
    const providerPath = './test-fixtures/modules/ensure-test-provider';
    const providerId = 'ensure-test-provider';

    beforeEach(async () => {
      ctx = await setupIntegrationTest();
      cli = await CLIContext.create('src/cli/index.ts', {
        CELILO_DB_PATH: ctx.dbPath,
        CELILO_DATA_DIR: ctx.dataDir,
      });
    });

    afterEach(async () => {
      await cli.dispose();
      await ctx.cleanup();
    });

    test('deploy emits config.required + secret.required for missing values; responder satisfies; deploy proceeds', async () => {
      (await cli.run(`module import ${providerPath}`)).expectSuccess();

      // Don't pre-stage `domains` or `ddns_passwords` — the deploy
      // should detect them missing and fire bus events.
      const responder = startBusResponderFixture({
        busDbPath: ctx.busDbPath,
        celiloDbPath: ctx.dbPath,
        dataDir: ctx.dataDir,
        config: {
          [`${providerId}.domains`]: ['example.com'],
        },
        secrets: {
          [`${providerId}.ddns_passwords`]: '{"example.com":"pw"}',
        },
      });

      try {
        const result = await cli.run(`module deploy ${providerId}`, {
          timeout: 30_000,
        });
        expect(result.exitCode).toBe(0);

        // Responder fielded both kinds of event the deploy fires for
        // missing values. This is the end-to-end proof that the bus
        // wiring works through a real CLI subprocess.
        expect(responder.seenConfigKeys()).toEqual([`${providerId}.domains`]);
        expect(responder.seenSecretKeys()).toEqual([`${providerId}.ddns_passwords`]);

        // The secret payload never carried the value — out-of-band
        // injection is the design's privacy guarantee.
        const secretPayload = responder.seenSecretPayloads()[0];
        expect(JSON.stringify(secretPayload)).not.toContain('pw');
        expect(secretPayload.style).toBe('user_provided');
      } finally {
        responder.close();
      }
    }, 60_000);
  },
);
