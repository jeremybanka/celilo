/**
 * The fake's state: nodes, storages and guests.
 *
 * State lives for the lifetime of the instance, and that is load-bearing rather
 * than incidental. If the fake restarts mid-run its guests vanish, the provider
 * finds the resource gone on the next refresh and RECREATES it — correct
 * provider behaviour, and a badly misleading test. Keep one instance alive for
 * as long as the Terraform state it backs.
 *
 * ## Why this is a plain typed store and not `@mswjs/data`
 *
 * `@mswjs/data` was the intended model layer and it does not fit this shape.
 * Its `ModelValueType` is string / number / boolean / Date, so a guest's
 * `config` — an arbitrary bag of Proxmox create parameters, which is the single
 * most important thing to store faithfully — cannot be modelled at all without
 * round-tripping it through JSON on every access. And `getAll()` returns
 * loosely-typed entities, so every field read needs a cast, which trades the
 * type safety that was the reason to reach for a model layer.
 *
 * What it offered in exchange was a query API this file does not need — the
 * only queries are "find by vmid" and "list all" — and primary-key uniqueness,
 * which is genuinely useful and is kept explicitly in `addGuest`.
 */

export interface NodeSpec {
  /** Node name, e.g. `pve1`. Must match what callers set as `target_node`. */
  name: string;
  cores: number;
  memoryBytes: number;
  diskBytes: number;
}

export interface StorageSpec {
  name: string;
  /** Proxmox content types, e.g. `images,rootdir` or `vztmpl`. */
  content: string;
}

export type GuestKind = 'lxc' | 'qemu';
export type GuestStatus = 'running' | 'stopped';

/** A guest as the fake tracks it. `config` is the raw form-encoded create body. */
export interface GuestRecord {
  vmid: number;
  node: string;
  kind: GuestKind;
  hostname: string;
  status: GuestStatus;
  config: Record<string, string>;
}

/** Raised when a create reuses a live vmid; the handler turns it into a Proxmox error. */
export class DuplicateGuestError extends Error {
  constructor(readonly vmid: number) {
    super(`guest ${vmid} already exists`);
    this.name = 'DuplicateGuestError';
  }
}

export class FakeState {
  private readonly nodes = new Map<string, NodeSpec>();
  private readonly storages = new Map<string, StorageSpec>();
  private readonly guests = new Map<number, GuestRecord>();

  constructor(nodes: NodeSpec[], storages: StorageSpec[]) {
    for (const node of nodes) this.nodes.set(node.name, node);
    for (const storage of storages) this.storages.set(storage.name, storage);
  }

  listNodes(): NodeSpec[] {
    return [...this.nodes.values()];
  }

  listStorages(): StorageSpec[] {
    return [...this.storages.values()];
  }

  listGuests(): GuestRecord[] {
    return [...this.guests.values()];
  }

  findGuest(vmid: number): GuestRecord | undefined {
    return this.guests.get(vmid);
  }

  /** @throws DuplicateGuestError when the vmid is already in use. */
  addGuest(guest: GuestRecord): void {
    if (this.guests.has(guest.vmid)) throw new DuplicateGuestError(guest.vmid);
    this.guests.set(guest.vmid, guest);
  }

  updateGuest(vmid: number, patch: Partial<Omit<GuestRecord, 'vmid'>>): void {
    const guest = this.guests.get(vmid);
    if (guest) this.guests.set(vmid, { ...guest, ...patch });
  }

  removeGuest(vmid: number): void {
    this.guests.delete(vmid);
  }

  /** The lowest unused vmid at or above `from`, for `/cluster/nextid`. */
  nextFreeVmid(from = 100): number {
    let candidate = from;
    while (this.guests.has(candidate)) candidate += 1;
    return candidate;
  }
}
