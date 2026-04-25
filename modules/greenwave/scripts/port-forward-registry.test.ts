import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getRegisteredForwards,
  registerPortForward,
  unregisterPortForward,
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

  test('unregisterPortForward removes matching entry', () => {
    registerPortForward({
      externalPort: 80,
      internalIp: '192.168.0.253',
      internalPort: 80,
      protocol: 'TCP',
      description: 'x',
    });
    registerPortForward({
      externalPort: 443,
      internalIp: '192.168.0.253',
      internalPort: 443,
      protocol: 'TCP',
      description: 'y',
    });

    unregisterPortForward(80, 'TCP');

    const forwards = getRegisteredForwards();
    expect(forwards).toHaveLength(1);
    expect(forwards[0].externalPort).toBe(443);
  });

  test('unregister is a no-op when entry missing', () => {
    unregisterPortForward(1234, 'TCP');
    expect(getRegisteredForwards()).toEqual([]);
  });
});
