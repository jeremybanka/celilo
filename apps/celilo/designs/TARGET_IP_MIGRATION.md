# Design: Replace `container_ip` / `machine_ip` with `target_ip`

## Context

Modules currently reference their deployment IP via two different names depending on infrastructure type:
- `$self:container_ip` — when deployed to a Proxmox LXC container
- `$self:machine_ip` — when deployed to an existing bare machine (also sometimes `$machine:ipAddress`)

This is a leaky abstraction. A module declares `requires.machine.zone: app` — it shouldn't need to know whether infrastructure selection chose a container service or a machine from the pool. The capability system and hook runtime make the same mistake (`idp-functions.ts` requires `container_ip`, which fails when the module deployed to a machine instead).

**Goal:** One canonical name — `target_ip` — representing "the IP of whatever infrastructure this module is deployed on." Modules don't care if it's a container or a machine.

## Naming

- **`target_ip`** — the deployed module's IP
- **`target_node`** — the Proxmox node name (existing, for container-based deploys only)
- **`target_id`** — machine UUID or container VMID (future, if needed)

The "target" prefix groups infrastructure-related fields. Unambiguous vs "host" (which means Docker host in other contexts).

## Scope

### Places that currently set `container_ip` or `machine_ip`

1. **Infrastructure selector** (`apps/celilo/src/services/infrastructure-selector.ts` or similar)
   - After selecting a container service → sets `container_ip` in module_configs
   - After selecting a machine → sets `machine_ip`
2. **Module deploy flow** — reads these to pass to Ansible inventory
3. **Capability loader** (`src/hooks/capability-loader.ts`) — injects these into capability factory context
4. **Module Ansible inventory generation** — `{{ container_ip }}` or `{{ machine_ip }}` in host_vars

### Places that currently read `container_ip` or `machine_ip`

1. **Module manifests** with `derive_from: "$self:container_ip"` or `$self:machine_ip`
2. **Capability function factories** — `idp-functions.ts` destructures `container_ip`, firewall functions destructure their provider IPs, etc.
3. **Ansible templates** — `{{ container_ip }}` in Jinja2 templates
4. **Hook scripts** — `config.container_ip` reads in on_install/on_backup scripts
5. **Integration tests** — raw SQL inserts that set these keys

### Which modules are affected

`grep -rn "container_ip\|machine_ip" modules/` to find all of them. Likely: caddy, authentik, lunacycle, technitium, homebridge (anything that deploys to a target).

## Migration Strategy

### Option A: Add `target_ip` alongside, deprecate old names over time

- Infrastructure selector sets BOTH `container_ip`/`machine_ip` AND `target_ip`
- Modules gradually migrate to `target_ip`
- Old names supported for N versions, then removed

**Pro:** No flag day, modules migrate at their own pace.
**Con:** Duplicated config entries, confusing during transition.

### Option B: Flag day rename

- Rename everywhere in one PR
- All modules updated at once
- No backwards compat

**Pro:** Clean, no legacy baggage, faster to complete.
**Con:** Can't incrementally review; breaks if any module is missed.

**Recommendation:** Option B. Project Phase 0, no production deployments, and the migration is mechanical (find/replace plus a few capability factories).

<!--COMMENT
Yes, this is the way
-->

## Implementation Plan

### Phase 1: Infrastructure selector writes `target_ip`

Change infrastructure selection code to write `target_ip` instead of `container_ip`/`machine_ip` to `module_configs` after selection. One source of truth.

Files to modify:
- Services that handle container service deploys → set `target_ip` from container allocation
- Services that handle machine-based deploys → set `target_ip` from `machine.ipAddress`
- Remove `container_ip`/`machine_ip` writes

### Phase 2: Capability loader reads `target_ip`

Files:
- `src/hooks/capability-loader.ts` — remove `container_ip` injection for `public_web`, use `target_ip` directly from moduleConfig
- Capability factories like `idp-functions.ts` — change destructure from `{ container_ip, ... }` to `{ target_ip, ... }`

### Phase 3: Update module manifests

For every module in `modules/`:
- Find `derive_from: "$self:container_ip"` or `$self:machine_ip` → change to `$self:target_ip`
- Remove the corresponding `variables.owns` declarations if they duplicate infra-injected values

### Phase 4: Update Ansible templates and hook scripts

- Templates: `{{ container_ip }}` → `{{ target_ip }}`
- Hook scripts: `config.container_ip` → `config.target_ip` (and update TypeScript types)

### Phase 5: Update tests

- E2E tests that raw-SQL-insert `container_ip` → insert `target_ip` instead
- Integration tests that mock module config → use `target_ip`

### Phase 6: Regenerate module types

Run `celilo module types generate` for each module to update `celilo/types.d.ts` files.

## Testing

After each phase:
- `bun test` — unit tests
- `bun run test:integration` — integration tests
- Run the existing 10 e2e tests — they all pass currently, they should continue to pass

Final validation:
- Run lunacycle e2e test — it currently fails because authentik-as-machine doesn't set `container_ip`. After migration, both container and machine deploys set `target_ip` and lunacycle's idp capability should load.

## Open Questions

1. **What about `$machine:ipAddress`?** This is a derivation source for machine-scoped values (used in iptables' `firewall_ip`). Keep it — it's the machine pool's canonical representation of a machine's IP, separate from "the IP my module deploys to."

<!--COMMENT
Okay, sounds good. keep it.
-->

2. **Multiple IPs per target?** A machine can have multiple NICs (one per zone). Which is `target_ip`? Probably the IP on the module's `requires.machine.zone`. Document this.

<!--COMMENT
agreed.
-->

3. **What if a module needs to know if it's on a container vs machine?** Rare. If needed, expose `target_type: 'container' | 'machine'` separately. But most modules shouldn't care.

<!--COMMENT
YAGNI. We'll deal with this if we encounter it.
-->