/**
 * Pure guardrails for `celilo proxmox … resize` (ISS-0150 D4). Kept separate from
 * the command so the floor + capacity logic is unit-testable without Proxmox or a
 * DB. See apps/celilo/designs/PROXMOX_INSTANCE_SIZING.md.
 */

export interface ResizeRequest {
  cpu?: number;
  memory?: number; // MB
  disk?: number; // GB
}

export interface ResizeContext {
  /** Current canonical size of the system (null where unknown). */
  current: { cpu: number | null; memory: number | null; disk: number | null };
  /**
   * Minimum floor — `max(requires.system.<field>)` across every module co-hosted
   * on this system. A resize may never drop below any tenant's minimum.
   */
  floor: { cpu: number; memory: number; disk: number };
  /** Free RAM on the target node — memory growth must fit (delta check). */
  nodeFreeMemMb: number;
  /** Physical cores on the target node — a VM's vCPU can't exceed this (absolute). */
  nodeTotalCores: number;
}

export interface ResizeDecision {
  /** Hard errors that block the resize (unless overridden where noted). */
  errors: string[];
  /** The size that would be applied (requested fields merged over current). */
  effective: { cpu: number | null; memory: number | null; disk: number | null };
  /** cpu/memory changes need a Proxmox stop/start; disk-only growth does not. */
  needsReboot: boolean;
  /** True when the only blocker is capacity (so `--force` can override). */
  capacityOnly: boolean;
}

/**
 * Validate a resize request against the floor and node capacity. Disk shrink is
 * rejected (qemu can't shrink safely); disk resize is otherwise deferred
 * (D4) — callers should reject a disk change until that lands, but the floor/grow
 * checks are here for when it does.
 */
export function validateResize(
  req: ResizeRequest,
  ctx: ResizeContext,
  opts: { force: boolean } = { force: false },
): ResizeDecision {
  const effective = {
    cpu: req.cpu ?? ctx.current.cpu,
    memory: req.memory ?? ctx.current.memory,
    disk: req.disk ?? ctx.current.disk,
  };

  const floorErrors: string[] = [];
  if (req.cpu != null && req.cpu < ctx.floor.cpu) {
    floorErrors.push(`cpu ${req.cpu} is below the module minimum (${ctx.floor.cpu})`);
  }
  if (req.memory != null && req.memory < ctx.floor.memory) {
    floorErrors.push(`memory ${req.memory}MB is below the module minimum (${ctx.floor.memory}MB)`);
  }
  if (req.disk != null && req.disk < ctx.floor.disk) {
    floorErrors.push(`disk ${req.disk}GB is below the module minimum (${ctx.floor.disk}GB)`);
  }

  const capErrors: string[] = [];
  // cpu: a single VM's vCPU can't usefully exceed the node's physical cores.
  if (req.cpu != null && req.cpu > ctx.nodeTotalCores) {
    capErrors.push(`cpu ${req.cpu} exceeds node physical cores (${ctx.nodeTotalCores})`);
  }
  // memory: only the GROWTH beyond the current size draws on free RAM.
  if (req.memory != null && ctx.current.memory != null) {
    const addedMb = req.memory - ctx.current.memory;
    if (addedMb > ctx.nodeFreeMemMb) {
      capErrors.push(`+${addedMb}MB exceeds node free RAM (${ctx.nodeFreeMemMb}MB)`);
    }
  }

  const capacityOnly = floorErrors.length === 0 && capErrors.length > 0;
  // Floor is a hard floor (never overridable). Capacity is overridable with --force.
  const errors = [...floorErrors, ...(opts.force ? [] : capErrors)];

  const needsReboot = req.cpu != null || req.memory != null;

  return { errors, effective, needsReboot, capacityOnly };
}

/**
 * Compute the floor for a system from the requires.system minimums of every
 * module co-hosted on it. Pure over the extracted minimums.
 */
export function computeFloor(
  mins: Array<{ cpu?: number | null; memory?: number | null; disk?: number | null }>,
): { cpu: number; memory: number; disk: number } {
  const maxOf = (pick: (m: (typeof mins)[number]) => number | null | undefined): number =>
    mins.reduce((acc, m) => Math.max(acc, pick(m) ?? 0), 0);
  return {
    cpu: maxOf((m) => m.cpu),
    memory: maxOf((m) => m.memory),
    disk: maxOf((m) => m.disk),
  };
}
