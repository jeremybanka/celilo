/**
 * Integration test: a module's REQUIRED network is ensured before the deploy
 * proceeds (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 *
 * The unit tests in `src/services/network-ensure.test.ts` cover the rules with
 * the asker injected. What only an integration run can show is the two things
 * the design actually rests on:
 *
 *   1. The question reaches the BUS, so it is answerable by whatever responder
 *      is attached — here a headless one, with no TTY anywhere.
 *   2. It is asked in the INTERVIEW phase. `--stop-after-interview` exits before
 *      generation and before any hook, and the network is already defined by the
 *      time it does. That ordering is the whole change: a value written by a
 *      hook cannot be seen by a consumer built before the hook started, which is
 *      how the firewall came to be unable to attribute `wg0` (celilo#759).
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { startBusResponderFixture } from '../../src/test-utils/bus-responder';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

const MODULE_PATH = './test-fixtures/modules/network-test-consumer';
const MODULE_ID = 'network-test-consumer';
const ANSWERED_SUBNET = '10.44.44.0/24';

function readSystemConfig(dbPath: string, key: string): string | undefined {
  const db = new Database(dbPath);
  try {
    const row = db.prepare('SELECT value FROM system_config WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  } finally {
    db.close();
  }
}

function readModuleConfig(dbPath: string, moduleId: string, key: string): string | undefined {
  const db = new Database(dbPath);
  try {
    const row = db
      .prepare('SELECT value FROM module_configs WHERE module_id = ? AND key = ?')
      .get(moduleId, key) as { value: string | null } | undefined;
    return row?.value ?? undefined;
  } finally {
    db.close();
  }
}

describe('a required network is ensured before the deploy proceeds', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;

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

  test('an undefined required network is asked for over the bus, and celilo writes the answer', async () => {
    (await cli.run(`module import ${MODULE_PATH}`)).expectSuccess();

    // Nothing seeded it: `system init` writes no network addressing, and this
    // is the state a fresh box is in.
    expect(readSystemConfig(ctx.dbPath, 'network.dmz.subnet')).toBeUndefined();

    const responder = startBusResponderFixture({
      busDbPath: ctx.busDbPath,
      celiloDbPath: ctx.dbPath,
      dataDir: ctx.dataDir,
      interview: {
        'network:dmz.subnet': ANSWERED_SUBNET,
        // A VLAN tag is asked because celilo cannot observe one — a catalogued
        // interface carries no tag. Blank is a real answer (untagged) and must
        // write nothing rather than an empty string.
        'network:dmz.vlan': '',
      },
    });

    try {
      const deploy = await cli.run(`module deploy ${MODULE_ID} --stop-after-interview`, {
        timeout: 60_000,
      });
      expect(deploy.exitCode).toBe(0);

      // The question was asked on the bus, under the network's own scope —
      // not a module's, because the network is not the module's.
      const asked = responder.seenInterviewPayloads();
      expect(asked.map((p) => `${p.scope}.${p.key}`)).toEqual([
        'network:dmz.subnet',
        'network:dmz.vlan',
      ]);
      // The gateway is never among them: celilo observes it from the machine
      // catalogue instead of asking the operator to retype what it can look up.
      expect(asked.map((p) => p.key)).not.toContain('gateway');

      // The offer is visible: a default with no matching placeholder is a
      // default the operator cannot see.
      const subnetQuestion = asked[0];
      expect(subnetQuestion.defaultValue).toBe('10.0.10.0/24');
      expect(subnetQuestion.placeholder).toBe(subnetQuestion.defaultValue);

      // ...and celilo wrote it. The module never touched system config.
      expect(readSystemConfig(ctx.dbPath, 'network.dmz.subnet')).toBe(ANSWERED_SUBNET);
      expect(readSystemConfig(ctx.dbPath, 'network.dmz.vlan')).toBeUndefined();

      // The point of asking FIRST, and the assertion that pins the ordering.
      //
      // A module reads a required network as an ordinary `source: system`
      // derive, and derives resolve during template generation — which the
      // deploy runs itself as soon as no variable is missing, i.e. potentially
      // before this interview. Ensure after that and the module derives its
      // network from an empty config, gets nothing, and never gets another
      // chance, because generation does not run twice. The system-config row
      // above would still be perfect and the module would still be broken.
      expect(readModuleConfig(ctx.dbPath, MODULE_ID, 'dmz_subnet')).toBe(ANSWERED_SUBNET);
    } finally {
      responder.close();
    }
  }, 90_000);

  /**
   * §5.2 — the dynamic form, and the reason it needs its own test.
   *
   * The e2e harness sets every zone's addressing with `system config set` before
   * it deploys the firewall, so on the rig the ensure finds everything already
   * defined and asks nothing. That is correct behaviour and useless coverage:
   * a suite in which the question never fires cannot tell a working interview
   * from a missing one. So the asking path is pinned here, where the fixture can
   * genuinely start from a fleet that has never heard of the network.
   */
  test('a from: requirement asks for each network the module config names', async () => {
    (await cli.run(`module import ${MODULE_PATH}`)).expectSuccess();
    (await cli.run('system config set network.dmz.subnet 10.7.7.0/24')).expectSuccess();
    (await cli.run('system config set network.dmz.vlan 7')).expectSuccess();
    // The module's own config decides what else it needs — a firewall would get
    // this from the legs of the box it landed on.
    (
      await cli.run(`module config set ${MODULE_ID} extra_zones '["app","external"]'`)
    ).expectSuccess();

    const responder = startBusResponderFixture({
      busDbPath: ctx.busDbPath,
      celiloDbPath: ctx.dbPath,
      dataDir: ctx.dataDir,
      interview: {
        'network:app.subnet': '10.55.55.0/24',
        'network:app.vlan': '',
      },
    });

    try {
      const deploy = await cli.run(`module deploy ${MODULE_ID} --stop-after-interview`, {
        timeout: 60_000,
      });
      expect(deploy.exitCode).toBe(0);

      // `app` was asked for; `dmz` was not (already defined); `external` was
      // never asked at all — it is the residual and has no subnet, so requiring
      // it by name must not produce a question.
      const asked = responder.seenInterviewPayloads().map((p) => `${p.scope}.${p.key}`);
      expect(asked).toContain('network:app.subnet');
      expect(asked.some((key) => key.startsWith('network:dmz.'))).toBe(false);
      expect(asked.some((key) => key.startsWith('network:external.'))).toBe(false);

      expect(readSystemConfig(ctx.dbPath, 'network.app.subnet')).toBe('10.55.55.0/24');
      expect(readSystemConfig(ctx.dbPath, 'network.external.subnet')).toBeUndefined();
    } finally {
      responder.close();
    }
  }, 90_000);

  test('an already-defined network is not asked about again', async () => {
    (await cli.run(`module import ${MODULE_PATH}`)).expectSuccess();
    (await cli.run('system config set network.dmz.subnet 10.7.7.0/24')).expectSuccess();
    (await cli.run('system config set network.dmz.vlan 7')).expectSuccess();

    // `onMissing: 'throw'` is the fixture default, so an unexpected question
    // fails the responder rather than hanging the deploy. Supplying no answers
    // is therefore the assertion: nothing may be asked.
    const responder = startBusResponderFixture({
      busDbPath: ctx.busDbPath,
      celiloDbPath: ctx.dbPath,
      dataDir: ctx.dataDir,
    });

    try {
      const deploy = await cli.run(`module deploy ${MODULE_ID} --stop-after-interview`, {
        timeout: 60_000,
      });
      expect(deploy.exitCode).toBe(0);
      expect(responder.seenInterviewPayloads()).toEqual([]);

      // The operator's values stand, untouched.
      expect(readSystemConfig(ctx.dbPath, 'network.dmz.subnet')).toBe('10.7.7.0/24');
      expect(readSystemConfig(ctx.dbPath, 'network.dmz.vlan')).toBe('7');
    } finally {
      responder.close();
    }
  }, 90_000);
});
