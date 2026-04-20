/**
 * Port Forward Registry
 *
 * Persists the set of port forwards that Celilo has registered on the router.
 * Used by the health check to compare expected vs. actual router state.
 *
 * State file: $CELILO_DATA_DIR/modules/greenwave/port-forward-registry.json
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';

export interface PortForwardRecord {
  externalPort: number;
  internalIp: string;
  internalPort: number;
  protocol: string;
  description: string;
  registeredAt: string;
}

interface RegistryFile {
  forwards: PortForwardRecord[];
}

function getRegistryPath(): string {
  let dataDir: string;

  if (process.env.CELILO_DATA_DIR) {
    dataDir = process.env.CELILO_DATA_DIR;
  } else if (process.env.ENVIRONMENT === 'dev') {
    dataDir = join(process.cwd(), 'celilo-data');
  } else if (platform() === 'darwin') {
    dataDir = join(homedir(), 'Library', 'Application Support', 'celilo');
  } else {
    dataDir = '/var/lib/celilo';
  }

  return join(dataDir, 'modules', 'greenwave', 'port-forward-registry.json');
}

function readRegistry(): RegistryFile {
  const path = getRegistryPath();
  if (!existsSync(path)) {
    return { forwards: [] };
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RegistryFile;
  } catch {
    return { forwards: [] };
  }
}

function writeRegistry(registry: RegistryFile): void {
  const path = getRegistryPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(registry, null, 2));
}

export function registerPortForward(record: Omit<PortForwardRecord, 'registeredAt'>): void {
  const registry = readRegistry();
  const key = (r: Pick<PortForwardRecord, 'externalPort' | 'protocol'>) =>
    `${r.externalPort}/${r.protocol}`;

  const existing = registry.forwards.findIndex(
    (r) => key(r) === key(record),
  );

  const entry: PortForwardRecord = { ...record, registeredAt: new Date().toISOString() };

  if (existing >= 0) {
    registry.forwards[existing] = entry;
  } else {
    registry.forwards.push(entry);
  }

  writeRegistry(registry);
}

export function unregisterPortForward(externalPort: number, protocol: string): void {
  const registry = readRegistry();
  registry.forwards = registry.forwards.filter(
    (r) => !(r.externalPort === externalPort && r.protocol === protocol),
  );
  writeRegistry(registry);
}

export function getRegisteredForwards(): PortForwardRecord[] {
  return readRegistry().forwards;
}
