/**
 * Celilo Registry Client
 *
 * Implements the Cargo sparse registry protocol for fetching and publishing
 * modules. Default registry is celilo.computer; can be overridden via
 * CELILO_REGISTRY_URL or the --registry flag.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const DEFAULT_REGISTRY = 'https://celilo.computer/registry';

export interface SparseConfig {
  dl: string;
  api: string;
}

export interface IndexEntry {
  name: string;
  vers: string;
  deps: string[];
  cksum: string;
  yanked: boolean;
}

export interface SearchResult {
  name: string;
  max_version: string;
  description: string;
}

export interface SearchResponse {
  modules: SearchResult[];
  total: number;
}

export interface ModuleMetadata {
  name: string;
  versions: Array<{ num: string; yanked: boolean; created_at: string }>;
}

/** A module-owner table entry (ce-1ch). Mirrors the registry-server shape. */
export interface ModuleOwner {
  moduleName: string;
  ownerSub: string;
  claimedAt: string;
  sourceGroup: string;
}

export class RegistryClient {
  readonly baseUrl: string;

  constructor(registryUrl?: string) {
    // Strip trailing slash for consistent path joining
    const raw = registryUrl ?? process.env.CELILO_REGISTRY_URL ?? DEFAULT_REGISTRY;
    this.baseUrl = raw.replace(/\/+$/, '');
  }

  // ── Sparse index ──────────────────────────────────────────────────────────

  async config(): Promise<SparseConfig> {
    const resp = await this.get(`${this.baseUrl}/index/config.json`);
    return resp.json() as Promise<SparseConfig>;
  }

  sparseIndexPath(name: string): string {
    if (name.length === 1) return `${this.baseUrl}/index/1/${name}`;
    if (name.length === 2) return `${this.baseUrl}/index/2/${name}`;
    if (name.length === 3) return `${this.baseUrl}/index/3/${name.slice(0, 2)}/${name}`;
    return `${this.baseUrl}/index/${name.slice(0, 2)}/${name.slice(2, 4)}/${name}`;
  }

  async getIndex(name: string): Promise<IndexEntry[]> {
    const resp = await fetch(this.sparseIndexPath(name), {
      signal: AbortSignal.timeout(15_000),
    });
    if (resp.status === 404) return [];
    if (!resp.ok) throw new Error(`Registry index error: HTTP ${resp.status}`);
    const text = await resp.text();
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as IndexEntry);
  }

  /** Returns the latest non-yanked version, or undefined if none. */
  latestVersion(entries: IndexEntry[]): IndexEntry | undefined {
    return [...entries].reverse().find((e) => !e.yanked);
  }

  // ── API ───────────────────────────────────────────────────────────────────

  async search(query: string, perPage = 25): Promise<SearchResponse> {
    const params = new URLSearchParams({ per_page: String(perPage) });
    if (query) params.set('q', query);
    const resp = await this.get(`${this.baseUrl}/api/v1/modules?${params}`);
    return resp.json() as Promise<SearchResponse>;
  }

  async getModule(name: string): Promise<ModuleMetadata> {
    const resp = await this.get(`${this.baseUrl}/api/v1/modules/${encodeURIComponent(name)}`);
    return resp.json() as Promise<ModuleMetadata>;
  }

  downloadUrl(name: string, version: string): string {
    return `${this.baseUrl}/api/v1/modules/${encodeURIComponent(name)}/${encodeURIComponent(version)}/download`;
  }

  async download(name: string, version: string): Promise<ArrayBuffer> {
    const resp = await this.get(this.downloadUrl(name, version));
    return resp.arrayBuffer();
  }

  /**
   * Publish a module to the registry.
   *
   * Follows the Cargo binary protocol:
   *   [4-byte LE uint32: JSON length] [JSON metadata] [4-byte LE uint32: file length] [.netapp bytes]
   */
  async publish(opts: {
    name: string;
    version: string;
    netappPath: string;
    token: string;
    /**
     * One-line description from the module's manifest.yml. Optional
     * (server tolerates absence) but recommended — it's what shows
     * up in the registry's browse UI per
     * apps/celilo/designs/REGISTRY_BROWSE_UI.md (Phase 2 step 0).
     */
    description?: string;
  }): Promise<{ ok: boolean; name: string; vers: string }> {
    const fileData = await readFile(opts.netappPath);
    const cksum = `sha256:${createHash('sha256').update(fileData).digest('hex')}`;

    const meta = JSON.stringify({
      name: opts.name,
      vers: opts.version,
      deps: [],
      cksum,
      ...(opts.description ? { description: opts.description } : {}),
    });
    const metaBuf = Buffer.from(meta, 'utf-8');

    const body = Buffer.allocUnsafe(4 + metaBuf.length + 4 + fileData.length);
    body.writeUInt32LE(metaBuf.length, 0);
    metaBuf.copy(body, 4);
    body.writeUInt32LE(fileData.length, 4 + metaBuf.length);
    fileData.copy(body, 4 + metaBuf.length + 4);

    const resp = await fetch(`${this.baseUrl}/api/v1/modules/new`, {
      method: 'PUT',
      headers: { Authorization: opts.token, 'Content-Type': 'application/octet-stream' },
      body,
      signal: AbortSignal.timeout(120_000),
    });

    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({ errors: [{ detail: resp.statusText }] }))) as {
        errors: Array<{ detail: string }>;
      };
      throw new Error(err.errors?.[0]?.detail ?? `HTTP ${resp.status}`);
    }

    return resp.json() as Promise<{ ok: boolean; name: string; vers: string }>;
  }

  // ── Module ownership (admin — ce-1ch) ──────────────────────────────────────

  /** List the whole module-owner table. Requires an admin token. */
  async listOwners(token: string): Promise<ModuleOwner[]> {
    const resp = await this.authed(`${this.baseUrl}/api/v1/modules/owners`, token);
    const body = (await resp.json()) as { owners: ModuleOwner[] };
    return body.owners;
  }

  /** Show the owner of one module name, or null if unclaimed. Requires an admin token. */
  async getOwner(name: string, token: string): Promise<ModuleOwner | null> {
    const url = `${this.baseUrl}/api/v1/modules/owners/${encodeURIComponent(name)}`;
    const resp = await fetch(url, {
      headers: { Authorization: token },
      signal: AbortSignal.timeout(30_000),
    });
    if (resp.status === 404) return null;
    if (!resp.ok) throw new Error(await this.errorDetail(resp));
    const body = (await resp.json()) as { owner: ModuleOwner };
    return body.owner;
  }

  /** Reassign a module name to `ownerSub` (admin overwrite). Requires an admin token. */
  async setOwner(name: string, ownerSub: string, token: string): Promise<ModuleOwner> {
    const url = `${this.baseUrl}/api/v1/modules/owners/${encodeURIComponent(name)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ownerSub }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) throw new Error(await this.errorDetail(resp));
    const body = (await resp.json()) as { owner: ModuleOwner };
    return body.owner;
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  /** GET with an Authorization header, throwing the server's error detail on failure. */
  private async authed(url: string, token: string): Promise<Response> {
    const resp = await fetch(url, {
      headers: { Authorization: token },
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) throw new Error(await this.errorDetail(resp));
    return resp;
  }

  /** Extract `errors[0].detail` from a Cargo-protocol error body, or fall back to the status. */
  private async errorDetail(resp: Response): Promise<string> {
    const body = (await resp.json().catch(() => ({}))) as {
      errors?: Array<{ detail: string }>;
    };
    return body.errors?.[0]?.detail ?? `HTTP ${resp.status}`;
  }

  private async get(url: string): Promise<Response> {
    // 30s (was 15s): a module .netapp can be tens of MB and the download must
    // finish within one window. 15s was too aggressive on slow links — the
    // download of a ~19MB module over a multi-hop path (e2e sim NAT, real WAN)
    // intermittently timed out mid-transfer.
    const resp = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!resp.ok) {
      throw new Error(`Registry error at ${url}: HTTP ${resp.status}`);
    }
    return resp;
  }
}
