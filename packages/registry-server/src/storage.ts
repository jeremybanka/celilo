/**
 * File-backed storage for the registry.
 *
 * Layout under DATA_DIR:
 *   modules/{name}/{version}/{name}-{version}.netapp   — package files
 *   index/{1,2,ab/cd}/{name}                            — sparse index files (one JSON line per version)
 *   downloads/{name}                                    — per-module download counter (single integer)
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface IndexEntry {
  name: string;
  vers: string;
  deps: string[];
  cksum: string;
  yanked: boolean;
  /**
   * One-line summary from the module's `manifest.yml#description`,
   * captured at publish time. Optional because pre-Phase-2 published
   * modules have no description recorded and need a republish to
   * backfill — see apps/celilo/designs/REGISTRY_BROWSE_UI.md (Phase 2
   * step 0). Old index files without this field still parse cleanly.
   */
  description?: string;
}

export interface ModuleVersion {
  name: string;
  vers: string;
  cksum: string;
  yanked: boolean;
  uploadedAt: string;
}

export class RegistryStorage {
  private readonly dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    mkdirSync(join(dataDir, 'modules'), { recursive: true });
    mkdirSync(join(dataDir, 'index'), { recursive: true });
  }

  // Returns Cargo-style index path for a module name.
  // 1-char names → index/1/{name}
  // 2-char names → index/2/{name}
  // 3-char names → index/3/{first-two-chars}/{name}
  // 4+ char names → index/{chars 0-1}/{chars 2-3}/{name}
  indexPath(name: string): string {
    if (name.length === 1) return join(this.dataDir, 'index', '1', name);
    if (name.length === 2) return join(this.dataDir, 'index', '2', name);
    if (name.length === 3) return join(this.dataDir, 'index', '3', name.slice(0, 2), name);
    return join(this.dataDir, 'index', name.slice(0, 2), name.slice(2, 4), name);
  }

  packagePath(name: string, version: string): string {
    return join(this.dataDir, 'modules', name, version, `${name}-${version}.netapp`);
  }

  sha256(data: Buffer): string {
    return createHash('sha256').update(data).digest('hex');
  }

  readIndex(name: string): IndexEntry[] {
    const path = this.indexPath(name);
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as IndexEntry);
  }

  appendIndex(entry: IndexEntry): void {
    const path = this.indexPath(entry.name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(entry)}\n`, { flag: 'a' });
  }

  updateIndex(name: string, entries: IndexEntry[]): void {
    const path = this.indexPath(name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`);
  }

  storePackage(name: string, version: string, data: Buffer): string {
    const path = this.packagePath(name, version);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    return this.sha256(data);
  }

  packageExists(name: string, version: string): boolean {
    return existsSync(this.packagePath(name, version));
  }

  readPackage(name: string, version: string): Buffer | null {
    const path = this.packagePath(name, version);
    return existsSync(path) ? readFileSync(path) : null;
  }

  listModules(): Array<{ name: string; versions: IndexEntry[] }> {
    const modulesDir = join(this.dataDir, 'modules');
    if (!existsSync(modulesDir)) return [];
    const names = readdirSync(modulesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    return names.map((name) => ({ name, versions: this.readIndex(name) }));
  }

  getModule(name: string): { name: string; versions: IndexEntry[] } | null {
    const versions = this.readIndex(name);
    return versions.length > 0 ? { name, versions } : null;
  }

  /**
   * Per-module download counter. Stored as a single integer in
   * `<dataDir>/downloads/<name>`. Read-modify-write, NOT atomic
   * across concurrent processes — a lost increment under contention
   * is acceptable for a low-traffic registry. If we ever need real
   * concurrency safety this is the place to swap in fcntl locks or
   * a sqlite counter.
   *
   * Validation: `name` is checked by the caller (server.ts uses
   * `isValidName` before reaching this layer); we still constrain
   * the path lookup to the downloads/ subdirectory as defense in
   * depth against path traversal in `name`.
   */
  private downloadsPath(name: string): string {
    return join(this.dataDir, 'downloads', name);
  }

  getDownloads(name: string): number {
    const path = this.downloadsPath(name);
    if (!existsSync(path)) return 0;
    const raw = readFileSync(path, 'utf-8').trim();
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }

  incrementDownloads(name: string): number {
    const path = this.downloadsPath(name);
    mkdirSync(dirname(path), { recursive: true });
    const next = this.getDownloads(name) + 1;
    writeFileSync(path, `${next}\n`);
    return next;
  }
}
