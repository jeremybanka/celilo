import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getRegisteredForwards,
  registerPortForward,
  unregisterForwardsForConsumer,
} from './port-forward-registry';

let dataDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'celilo-greenwave-test-'));
  savedEnv.CELILO_DATA_DIR = process.env.CELILO_DATA_DIR;
  process.env.CELILO_DATA_DIR = dataDir;
});

afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
  if (savedEnv.CELILO_DATA_DIR === undefined) delete process.env.CELILO_DATA_DIR;
  else process.env.CELILO_DATA_DIR = savedEnv.CELILO_DATA_DIR;
});

describe('port-forward-registry', () => {
  test('starts empty when no file exists', () => {
    expect(getRegisteredForwards()).toEqual([]);
  });

  test('registerPortForward appends new entries and stamps registeredAt', () => {
    registerPortForward({
      externalPort: 80,
      internalIp: '192.168.0.253',
      internalPort: 80,
      protocol: 'TCP',
      description: 'Caddy HTTP',
    });

    const forwards = getRegisteredForwards();
    expect(forwards).toHaveLength(1);
    expect(forwards[0].externalPort).toBe(80);
    expect(forwards[0].registeredAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test('registerPortForward replaces existing entry with same externalPort+protocol', () => {
    registerPortForward({
      externalPort: 80,
      internalIp: '192.168.0.253',
      internalPort: 80,
      protocol: 'TCP',
      description: 'Caddy HTTP v1',
    });
    registerPortForward({
      externalPort: 80,
      internalIp: '192.168.0.254',
      internalPort: 80,
      protocol: 'TCP',
      description: 'Caddy HTTP v2',
    });

    const forwards = getRegisteredForwards();
    expect(forwards).toHaveLength(1);
    expect(forwards[0].description).toBe('Caddy HTTP v2');
    expect(forwards[0].internalIp).toBe('192.168.0.254');
  });

  test('register keeps distinct entries when protocols differ on same port', () => {
    registerPortForward({
      externalPort: 53,
      internalIp: '10.0.10.5',
      internalPort: 53,
      protocol: 'TCP',
      description: 'DNS TCP',
    });
    registerPortForward({
      externalPort: 53,
      internalIp: '10.0.10.5',
      internalPort: 53,
      protocol: 'UDP',
      description: 'DNS UDP',
    });

    expect(getRegisteredForwards()).toHaveLength(2);
  });

  // openspec/changes/consumer-removal-cleanup: withdrawal is scoped by OWNER,
  // not by port. Two consumers can forward different ports through the same
  // router, and one leaving must not take the other's entries with it.
  test('unregisterForwardsForConsumer drops only that consumer’s entries', () => {
    registerPortForward({
      externalPort: 80,
      internalIp: '192.168.0.253',
      internalPort: 80,
      protocol: 'TCP',
      description: 'x',
      registeredBy: 'caddy',
    });
    registerPortForward({
      externalPort: 443,
      internalIp: '192.168.0.253',
      internalPort: 443,
      protocol: 'TCP',
      description: 'y',
      registeredBy: 'forgejo',
    });

    const dropped = unregisterForwardsForConsumer('caddy');

    expect(dropped.map((f) => f.externalPort)).toEqual([80]);
    const forwards = getRegisteredForwards();
    expect(forwards).toHaveLength(1);
    expect(forwards[0].externalPort).toBe(443);
  });

  test('withdrawing a consumer that registered nothing is a no-op', () => {
    expect(unregisterForwardsForConsumer('nobody')).toEqual([]);
    expect(getRegisteredForwards()).toEqual([]);
  });

  // Entries written before the field existed carry no owner. They must survive
  // every removal rather than being swept up by the first one — nothing knows
  // whose they are.
  test('an unattributed legacy entry is never withdrawn', () => {
    registerPortForward({
      externalPort: 8080,
      internalIp: '192.168.0.253',
      internalPort: 8080,
      protocol: 'TCP',
      description: 'legacy',
    });

    expect(unregisterForwardsForConsumer('caddy')).toEqual([]);
    expect(getRegisteredForwards()).toHaveLength(1);
  });
});
