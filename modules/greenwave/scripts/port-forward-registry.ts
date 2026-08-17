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
  /**
   * The CONSUMER whose deploy asked for this forward
   * (openspec/changes/consumer-removal-cleanup, D2). Stamped from the
   * capability-loader's `consumerModuleId`, never supplied by a caller.
   *
   * Absent on entries written before the field existed — unattributed, so no
   * consumer removal drops them.
   */
  registeredBy?: string;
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

  const existing = registry.forwards.findIndex((r) => key(r) === key(record));

  const entry: PortForwardRecord = { ...record, registeredAt: new Date().toISOString() };

  if (existing >= 0) {
    registry.forwards[existing] = entry;
  } else {
    registry.forwards.push(entry);
  }

  writeRegistry(registry);
}

/**
 * Drop every entry a departing consumer asked for, and report what went.
 *
 * The physical forward on the router is NOT removed — this router is driven
 * through a vendor web UI that exposes no delete, the same limit
 * `unexposeService` always had. What this fixes is the registry going stale: the
 * health check compares expected against actual, so an entry for a module that
 * no longer exists reports as a missing forward forever.
 */
export function unregisterForwardsForConsumer(consumer: string): PortForwardRecord[] {
  const registry = readRegistry();
  const dropped = registry.forwards.filter((r) => r.registeredBy === consumer);
  if (dropped.length === 0) return [];
  registry.forwards = registry.forwards.filter((r) => r.registeredBy !== consumer);
  writeRegistry(registry);
  return dropped;
}

export function getRegisteredForwards(): PortForwardRecord[] {
  return readRegistry().forwards;
}
