/**
 * Bus responder test fixture.
 *
 * Stage 4 dropped the `--no-interactive` deploy flag, so missing
 * config now fires bus events instead of aborting the deploy.
 * Integration tests that previously asserted on the abort behavior
 * need to attach a responder to the same bus DB the celilo CLI
 * subprocess uses, then assert on what the responder saw + the
 * deploy's final state.
 *
 * The fixture is in-process, the deploy runs in a subprocess —
 * they share the bus via the file path passed in.
 *
 * Usage:
 *
 *   const responder = startBusResponderFixture({
 *     busDbPath,
 *     config: { 'mymod.host': 'example.com' },
 *     secrets: { 'mymod.api_key': 'sk-fake' },
 *     ensures: {
 *       'namecheap.managed_domain': {
 *         configValues: { 'config.zone_ids': 'zone-1' },
 *         secretValues: { 'secret.ddns_passwords': 'pw' },
 *       },
 *     },
 *   });
 *   try {
 *     // Run the deploy via cli.run / runCli — responder fields
 *     // events as they fire.
 *     ...
 *     expect(responder.seenConfigKeys()).toContain('mymod.host');
 *   } finally {
 *     responder.close();
 *   }
 *
 * The responder uses the same in-process write paths the
 * terminal-responder does (writeModuleConfigKey, writeModuleSecretKey),
 * but reaches into the SUBPROCESS'S CELILO database. To do that the
 * test must pass `celiloDbPath` so the responder's getDb() points at
 * the same file. Drizzle/bun-sqlite supports concurrent file access.
 */

import { type Bus, defineEvents, openBus } from '@celilo/event-bus';
import { type DbClient, createDbClient } from '../db/client';
import { generateSecret } from '../secrets/generators';
import { getOrCreateMasterKey } from '../secrets/master-key';
import type {
  ConfigRequiredPayload,
  EnsureRequiredPayload,
  SecretRequiredPayload,
} from '../services/bus-interview';
import {
  readModuleSecretKey,
  writeModuleConfigKey,
  writeModuleSecretKey,
} from '../services/config-interview';

const NO_SCHEMAS = defineEvents({});

export interface BusResponderFixtureOptions {
  /** Path to the bus sqlite db (shared with the celilo subprocess). */
  busDbPath: string;
  /**
   * Path to the celilo sqlite db. The responder reaches into this DB
   * directly to write config/secret values out-of-band — same pattern
   * the terminal-responder uses when running in-process inside the
   * deploy.
   */
  celiloDbPath: string;
  /**
   * Path to the celilo data dir (where master.key lives). The
   * responder needs the master key to encrypt secret values.
   */
  dataDir: string;
  /**
   * Config values keyed by `<module>.<key>`. When the deploy emits
   * `config.required.<m>.<k>`, the responder replies with the
   * corresponding value.
   */
  config?: Record<string, unknown>;
  /**
   * Secret values keyed by `<module>.<key>`. When the deploy emits
   * `secret.required.<m>.<k>`, the responder writes the value to the
   * encrypted store and replies with `{ acknowledged: true }`. If
   * the entry is missing AND the payload's `style` is
   * `generated_optional`, the responder auto-generates instead.
   */
  secrets?: Record<string, string>;
  /**
   * Ensure values keyed by `<provider>.<ensureId>`. For each
   * `set_in_object` input in the payload, the responder either puts
   * the value in `reply.values[target]` (config target) or writes
   * the value out-of-band (secret target). `append_to_array` inputs
   * never reach the responder — the deploy applies them deterministic.
   */
  ensures?: Record<
    string,
    {
      configValues?: Record<string, unknown>;
      secretValues?: Record<string, string>;
    }
  >;
}

export interface BusResponderFixture {
  /** Module.key strings the responder fielded on `config.required`. */
  seenConfigKeys(): string[];
  /** Module.key strings the responder fielded on `secret.required`. */
  seenSecretKeys(): string[];
  /** `<provider>.<ensureId>` strings the responder fielded. */
  seenEnsureKeys(): string[];
  /** Snapshot of every config.required payload the responder saw. */
  seenConfigPayloads(): ConfigRequiredPayload[];
  /** Snapshot of every secret.required payload the responder saw. */
  seenSecretPayloads(): SecretRequiredPayload[];
  /** Snapshot of every ensure.required payload the responder saw. */
  seenEnsurePayloads(): EnsureRequiredPayload[];
  /** Stop watching and close the bus + db connections. */
  close(): void;
}

/**
 * Start a programmatic responder against the given bus DB. Opens
 * its own bus + db client in the test process so the celilo
 * subprocess and the responder share state via file storage.
 */
export function startBusResponderFixture(opts: BusResponderFixtureOptions): BusResponderFixture {
  const seenConfig: ConfigRequiredPayload[] = [];
  const seenSecret: SecretRequiredPayload[] = [];
  const seenEnsure: EnsureRequiredPayload[] = [];

  // Set CELILO_DATA_DIR for getOrCreateMasterKey so it reads the
  // subprocess's master.key. The fixture's process inherits these
  // env vars; restore on close so other tests aren't affected.
  const prevDataDir = process.env.CELILO_DATA_DIR;
  process.env.CELILO_DATA_DIR = opts.dataDir;

  // The responder opens its own DbClient against the same file the
  // subprocess uses. bun-sqlite supports concurrent readers/writers
  // (single-host, default journal mode is fine for tests).
  const prevDbPath = process.env.CELILO_DB_PATH;
  process.env.CELILO_DB_PATH = opts.celiloDbPath;
  const db: DbClient = createDbClient();

  const bus: Bus = openBus({ dbPath: opts.busDbPath, events: NO_SCHEMAS });

  const configWatch = bus.watch('config.required.*.*', async (event) => {
    if (event.replyFor !== null) return;
    const payload = event.payload as ConfigRequiredPayload;
    seenConfig.push(payload);

    const lookupKey = `${payload.module}.${payload.key}`;
    const value = opts.config?.[lookupKey];
    if (value === undefined) {
      // Test forgot to provide a value — fail loudly so the test
      // doesn't hang waiting for a reply that'll never come.
      throw new Error(
        `bus-responder fixture: no config value for "${lookupKey}". ` +
          `Add { config: { "${lookupKey}": <value> } } to the fixture options.`,
      );
    }
    bus.emitRaw(
      `${event.type}.reply`,
      { value },
      { replyFor: event.id, emittedBy: 'test-bus-responder' },
    );
  });

  const secretWatch = bus.watch('secret.required.*.*', async (event) => {
    if (event.replyFor !== null) return;
    const payload = event.payload as SecretRequiredPayload;
    seenSecret.push(payload);

    const lookupKey = `${payload.module}.${payload.key}`;
    let value = opts.secrets?.[lookupKey];
    if (value === undefined) {
      if (payload.style === 'generated_optional' && payload.generate) {
        value = generateSecret(payload.generate);
      } else {
        throw new Error(
          `bus-responder fixture: no secret value for "${lookupKey}". ` +
            `Add { secrets: { "${lookupKey}": <value> } } to the fixture options.`,
        );
      }
    }

    const masterKey = await getOrCreateMasterKey();
    await writeModuleSecretKey(payload.module, payload.key, value, db, masterKey);

    bus.emitRaw(
      `${event.type}.reply`,
      { acknowledged: true },
      { replyFor: event.id, emittedBy: 'test-bus-responder' },
    );
  });

  const ensureWatch = bus.watch('ensure.required.*.*', async (event) => {
    if (event.replyFor !== null) return;
    const payload = event.payload as EnsureRequiredPayload;
    seenEnsure.push(payload);

    const lookupKey = `${payload.provider}.${payload.ensureId}`;
    const fixture = opts.ensures?.[lookupKey];
    if (!fixture) {
      throw new Error(
        `bus-responder fixture: no ensure values for "${lookupKey}". Add { ensures: { "${lookupKey}": { configValues, secretValues } } } to the fixture options.`,
      );
    }

    const values: Record<string, unknown> = {};
    let acknowledged = false;
    let masterKey: Buffer | null = null;

    for (const input of payload.inputs) {
      if (input.target.startsWith('config.')) {
        const v = fixture.configValues?.[input.target];
        if (v === undefined) {
          throw new Error(
            `bus-responder fixture: ensure "${lookupKey}" missing config value for "${input.target}"`,
          );
        }
        values[input.target] = v;
        continue;
      }

      // Secret target — read-merge-write the JSON-encoded secret.
      const name = input.target.slice('secret.'.length);
      const v = fixture.secretValues?.[input.target];
      if (v === undefined) {
        throw new Error(
          `bus-responder fixture: ensure "${lookupKey}" missing secret value for "${input.target}"`,
        );
      }
      if (!masterKey) masterKey = await getOrCreateMasterKey();

      let obj: Record<string, unknown> = {};
      const currentRaw = await readModuleSecretKey(payload.provider, name, db, masterKey);
      if (currentRaw) {
        try {
          const parsed = JSON.parse(currentRaw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            obj = parsed as Record<string, unknown>;
          }
        } catch {
          /* overwrite */
        }
      }
      obj[input.objectKey] = v;
      await writeModuleSecretKey(payload.provider, name, JSON.stringify(obj), db, masterKey);
      acknowledged = true;
    }

    bus.emitRaw(`${event.type}.reply`, acknowledged ? { values, acknowledged: true } : { values }, {
      replyFor: event.id,
      emittedBy: 'test-bus-responder',
    });
  });

  // Track config writes from config.required so the test can verify
  // the deploy actually picked up the values. The deploy reads
  // config from its own DbClient (subprocess) — values land via
  // writeModuleConfigKey calls inside the deploy's interview path.
  // For config.required, the responder doesn't write — it just
  // returns a value for the deploy to write. So we don't need to
  // call writeModuleConfigKey from here.
  void writeModuleConfigKey;

  return {
    seenConfigKeys: () => seenConfig.map((p) => `${p.module}.${p.key}`),
    seenSecretKeys: () => seenSecret.map((p) => `${p.module}.${p.key}`),
    seenEnsureKeys: () => seenEnsure.map((p) => `${p.provider}.${p.ensureId}`),
    seenConfigPayloads: () => [...seenConfig],
    seenSecretPayloads: () => [...seenSecret],
    seenEnsurePayloads: () => [...seenEnsure],
    close: () => {
      configWatch.close();
      secretWatch.close();
      ensureWatch.close();
      bus.close();
      db.$client.close();
      // Restore env vars so other tests aren't affected.
      if (prevDataDir === undefined) process.env.CELILO_DATA_DIR = undefined;
      else process.env.CELILO_DATA_DIR = prevDataDir;
      if (prevDbPath === undefined) process.env.CELILO_DB_PATH = undefined;
      else process.env.CELILO_DB_PATH = prevDbPath;
    },
  };
}
