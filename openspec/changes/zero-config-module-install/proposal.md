## Why

The primitives for zero-config module installation already exist — the IPAM allocator
(`src/ipam/allocator.ts`) and the well-known-capability registry
(`src/capabilities/well-known.ts`) are implemented — but they are **not wired into the
user workflow**. Today a user still runs ~15 `module config set` commands because
nothing auto-populates hostname, zone, VMID, container IP, VLAN, gateway, or VM
resources at `module generate` time.

This change's distinct contribution is the **generate-time integration**: when
`module generate` runs, Celilo scans the manifest, auto-assigns from the well-known
registry, applies manifest VM defaults, allocates VMID/IP via IPAM (transactionally,
with rollback), and derives zone network config — turning the existing primitives into
actual zero-config behavior.

**Overlap / dependencies (sibling changes):**
- Depends on `simplify-module-configuration`, which defines the well-known-capability
  *contract* (canonical hostname, enforced zone) and the variable-category model. This
  change *applies* that contract at generate time; it does not redefine the registry.
- Overlaps `phase1-zero-config-features` on the overall vision; the sibling adds only
  the cross-module-function-call remainder (TSIG auto-generation). This change covers
  everything except that final secret-sharing step.
- Consumes zone network config produced by `system-config-derivation` /
  `system-init-command`; it does not define system config.

## What Changes

- Introduce variable source markers `$system.ipam.vmid`, `$system.ipam.<zone>.ip`, and
  `$system.network.<zone>.<field>` that a manifest uses to request allocation/derivation.
- At `module generate` (in `src/variables/context.ts`), transactionally allocate all
  requested IPAM resources; if any allocation fails, roll back all and fail generation.
- Auto-assign hostname and zone from the well-known registry; validate zone enforcement.
- Auto-populate `resources.vm` manifest defaults into module config when not user-set.
- Auto-derive zone network config (gateway, vlan, subnet, bridge) from `network.<zone>.*`.
- Add a `vmidReservations` table + VMID reservation CLI so manual VMs don't collide.
- Add `module generate --no-auto-config` and `--zone <zone>` overrides, plus debug
  commands `module show-config` and `module show-zone`.
- Deallocate IPAM resources on `module remove`.

## Capabilities

### New Capabilities
- `zero-config-generate`: the `module generate` behavior that auto-configures a module
  (well-known assignment, VM defaults, transactional IPAM allocation, zone-derived
  networking) from existing primitives, plus IPAM VMID reservation and debug commands.

### Modified Capabilities

<!-- none -->

## Impact

- `src/variables/context.ts` — all generate-time auto-config logic.
- `src/ipam/allocator.ts` — VMID reservation support (table `vmidReservations`).
- `src/cli/commands/ipam.ts` — VMID reserve/unreserve/list commands.
- `src/cli/commands/module-*.ts` — `--no-auto-config` / `--zone`, `show-config`,
  `show-zone`; deallocation on remove.
- Allocation happens at generate (not import) so abandoned imports leak nothing.
