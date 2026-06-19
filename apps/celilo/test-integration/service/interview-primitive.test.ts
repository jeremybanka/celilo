/**
 * Generic interview primitive — headless drivability (ISS-0127).
 *
 * Proves the four `ask*` helpers in `bus-interview.ts` route a question over
 * the event bus and that a `startProgrammaticResponder` answers it from a
 * pre-baked `interview` values map — i.e. an operator command built on these
 * helpers (e.g. `service reconfigure`) is driveable with zero TTY. This is the
 * proving case for the migration; the full reconfigure flow needs a live
 * Proxmox, so we exercise the primitive directly here.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DbClient } from '../../src/db/client';
import { askConfirm, askMultiselect, askSelect, askText } from '../../src/services/bus-interview';
import {
  type ProgrammaticResponderHandle,
  startProgrammaticResponder,
} from '../../src/services/programmatic-responder';
import { setupTestDatabase } from '../../src/test-utils/database';

describe('generic interview primitive (headless)', () => {
  let tempDir: string;
  let busDbPath: string;
  let prevEventBusDb: string | undefined;
  let db: DbClient;
  let responder: ProgrammaticResponderHandle;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'interview-primitive-'));
    busDbPath = join(tempDir, 'events.db');
    // The ask* helpers open a short-lived bus against getEventBusPath(), which
    // reads EVENT_BUS_DB. Point it at the isolated test bus so the responder
    // and the helpers share one DB.
    prevEventBusDb = process.env.EVENT_BUS_DB;
    process.env.EVENT_BUS_DB = busDbPath;

    db = await setupTestDatabase();

    responder = startProgrammaticResponder({
      busDbPath,
      db,
      onMissing: 'throw',
      values: {
        interview: {
          'service:test.default_target_node': 'node3',
          'service:test.vm_template': 'ubuntu-24.04-cloudinit',
          'service:test.download_template': true,
          'service:test.zones': ['internal', 'dmz'],
        },
      },
    });
  });

  afterEach(async () => {
    responder.close();
    db.$client.close();
    if (prevEventBusDb === undefined) {
      Reflect.deleteProperty(process.env, 'EVENT_BUS_DB');
    } else {
      process.env.EVENT_BUS_DB = prevEventBusDb;
    }
    await rm(tempDir, { recursive: true, force: true });
  });

  test('askText returns the mapped value', async () => {
    const value = await askText({
      scope: 'service:test',
      key: 'default_target_node',
      message: 'Default target node',
      required: true,
    });
    expect(value).toBe('node3');
  });

  test('askSelect returns the mapped value', async () => {
    const value = await askSelect({
      scope: 'service:test',
      key: 'vm_template',
      message: 'VM template',
      options: [
        { value: 'ubuntu-24.04-cloudinit', label: 'Ubuntu 24.04' },
        { value: '__skip__', label: 'Skip' },
      ],
    });
    expect(value).toBe('ubuntu-24.04-cloudinit');
  });

  test('askConfirm returns the mapped boolean', async () => {
    const value = await askConfirm({
      scope: 'service:test',
      key: 'download_template',
      message: 'Download template now?',
      defaultValue: true,
    });
    expect(value).toBe(true);
  });

  test('askMultiselect returns the mapped string array', async () => {
    const value = await askMultiselect({
      scope: 'service:test',
      key: 'zones',
      message: 'Zones',
      options: [
        { value: 'internal', label: 'internal' },
        { value: 'dmz', label: 'dmz' },
        { value: 'app', label: 'app' },
      ],
    });
    expect(value).toEqual(['internal', 'dmz']);
  });
});
