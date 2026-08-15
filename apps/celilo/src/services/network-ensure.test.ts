/**
 * `requires.networks` is ensured before the deploy proceeds
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 *
 * The asker is injected, so these assert the RULES — which questions get asked,
 * what gets written, what is left alone — without a bus or a responder.
 */

import { beforeEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { systemConfig } from '../db/schema';
import type { ModuleManifest } from '../manifest/schema';
import { setupTestDatabase } from '../test-utils/database';
import { type NetworkAsker, ensureRequiredNetworks } from './network-ensure';

function manifestRequiring(...networks: string[]): ModuleManifest {
  return {
    celilo_contract: '1.0',
    id: 'test-module',
    name: 'Test Module',
    version: '0.1.0',
    requires: {
      capabilities: [],
      networks: networks.map((name) => ({ name })),
    },
    provides: { capabilities: [] },
    variables: { owns: [], imports: [] },
  } as unknown as ModuleManifest;
}

/** Records every question and answers each from `answers`, keyed `<scope>.<key>`. */
function recordingAsker(answers: Record<string, string>): {
  ask: NetworkAsker;
  asked: Array<{ scope: string; key: string; defaultValue?: string }>;
} {
  const asked: Array<{ scope: string; key: string; defaultValue?: string }> = [];
  const ask: NetworkAsker = async (question) => {
    asked.push({
      scope: question.scope,
      key: question.key,
      defaultValue: question.defaultValue,
    });
    const answer = answers[`${question.scope}.${question.key}`];
    if (answer === undefined) {
      throw new Error(`test asker has no answer for ${question.scope}.${question.key}`);
    }
    return answer;
  };
  return { ask, asked };
}

function readConfig(db: DbClient, key: string): string | undefined {
  return db.select().from(systemConfig).where(eq(systemConfig.key, key)).get()?.value;
}

describe('ensureRequiredNetworks', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await setupTestDatabase();
  });

  test('a module requiring no network asks nothing', async () => {
    const { ask, asked } = recordingAsker({});
    const result = await ensureRequiredNetworks('test-module', manifestRequiring(), db, ask);

    expect(result.success).toBe(true);
    expect(asked).toEqual([]);
  });

  test('an undefined required network is asked for and written to system config', async () => {
    const { ask, asked } = recordingAsker({
      'network:control-plane-vpn.subnet': '10.9.9.0/24',
    });

    const result = await ensureRequiredNetworks(
      'wireguard',
      manifestRequiring('control-plane-vpn'),
      db,
      ask,
    );

    expect(result.success).toBe(true);
    expect(asked.map((a) => `${a.scope}.${a.key}`)).toEqual(['network:control-plane-vpn.subnet']);
    expect(readConfig(db, 'network.control-plane-vpn.subnet')).toBe('10.9.9.0/24');
  });

  test('a network that is already defined is left alone — no question, no rewrite', async () => {
    db.insert(systemConfig)
      .values({ key: 'network.control-plane-vpn.subnet', value: '10.7.7.0/24' })
      .run();

    const { ask, asked } = recordingAsker({});
    const result = await ensureRequiredNetworks(
      'wireguard',
      manifestRequiring('control-plane-vpn'),
      db,
      ask,
    );

    expect(result.success).toBe(true);
    expect(asked).toEqual([]);
    expect(readConfig(db, 'network.control-plane-vpn.subnet')).toBe('10.7.7.0/24');
  });

  /**
   * Which attributes a network HAS is celilo's answer. The config schema gives
   * dmz a gateway and gives the control-plane VPN none, so the VPN is never
   * asked a question that makes no sense for it.
   */
  test('gateway is asked only for the networks celilo says have one', async () => {
    const { ask, asked } = recordingAsker({
      'network:dmz.subnet': '10.0.10.0/24',
      'network:dmz.gateway': '10.0.10.1',
      'network:control-plane-vpn.subnet': '10.9.9.0/24',
    });

    const result = await ensureRequiredNetworks(
      'iptables',
      manifestRequiring('dmz', 'control-plane-vpn'),
      db,
      ask,
    );

    expect(result.success).toBe(true);
    expect(asked.map((a) => `${a.scope}.${a.key}`)).toEqual([
      'network:dmz.subnet',
      'network:dmz.gateway',
      'network:control-plane-vpn.subnet',
    ]);
    expect(readConfig(db, 'network.dmz.gateway')).toBe('10.0.10.1');
    expect(readConfig(db, 'network.control-plane-vpn.gateway')).toBeUndefined();
  });

  /**
   * The offer is a starting point in a question, never a row nobody chose —
   * so it has to reach the asker and it has to be visible (defaultValue and
   * placeholder both set, per the CLI prompt rule).
   */
  test('a well-known name is offered a suggested range, and the gateway offer follows the answer', async () => {
    const asked: Array<{ defaultValue?: string; placeholder?: string }> = [];
    const ask: NetworkAsker = async (question) => {
      asked.push({ defaultValue: question.defaultValue, placeholder: question.placeholder });
      return question.key === 'subnet' ? '10.44.0.0/24' : (question.defaultValue ?? '');
    };

    const result = await ensureRequiredNetworks('iptables', manifestRequiring('dmz'), db, ask);

    expect(result.success).toBe(true);
    // The subnet question offers the well-known range from celilo's schema...
    expect(asked[0].defaultValue).toBe('10.0.10.0/24');
    expect(asked[0].placeholder).toBe('10.0.10.0/24');
    // ...and the gateway offer is derived from what was actually answered,
    // not from the name.
    expect(asked[1].defaultValue).toBe('10.44.0.1');
    expect(readConfig(db, 'network.dmz.gateway')).toBe('10.44.0.1');
  });

  test('nothing is written when the module requires nothing — a deploy seeds no network', async () => {
    const { ask } = recordingAsker({});
    await ensureRequiredNetworks('test-module', manifestRequiring(), db, ask);

    const networkRows = db
      .select()
      .from(systemConfig)
      .all()
      .filter((row) => row.key.startsWith('network.'));
    expect(networkRows.filter((row) => row.key.endsWith('.subnet'))).toEqual([]);
  });

  test('requiring a network celilo has never heard of fails with an actionable message', async () => {
    const { ask } = recordingAsker({});
    const result = await ensureRequiredNetworks(
      'test-module',
      manifestRequiring('not-a-network'),
      db,
      ask,
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('not-a-network');
    expect(result.error).toContain('system_config.json');
  });

  test('an empty answer fails the deploy rather than writing an empty network', async () => {
    const ask: NetworkAsker = async () => '   ';
    const result = await ensureRequiredNetworks(
      'wireguard',
      manifestRequiring('control-plane-vpn'),
      db,
      ask,
    );

    expect(result.success).toBe(false);
    expect(readConfig(db, 'network.control-plane-vpn.subnet')).toBeUndefined();
  });
});
