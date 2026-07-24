## Why

Module configuration requires far too much manual input — a Caddy install needs ~15
`module config set` commands, most of them values that Celilo could supply itself
(hostname, zone, VLAN, gateway, VMID, container IP, inventory keys). Many are
duplicated, derivable, defaultable, or allocatable. The user should declare *what*
a module is (its capability) and let Celilo decide the infrastructure facts.

This change owns the **configuration model** that makes that possible: the
well-known-capability contract (a capability name implies a canonical hostname and a
required, non-overridable zone) and the category model that classifies every module
variable as system-provided, capability-sourced, allocated, derived, or user-supplied —
so a standard module needs zero module-level infrastructure config.

**Overlap / dependencies (sibling changes):**
- `zero-config-module-install` consumes this contract and applies it *at generate
  time* (the wiring / IPAM allocation / zone auto-derivation). This change defines the
  registry and enforcement rules; it does not itself implement the generate-time
  population — that is the sibling's scope.
- `phase1-zero-config-features` adds the last automation step (cross-module function
  calls for TSIG secret sharing) that removes the final manual `secret set`.
- `system-config-derivation` / `system-init-command` own the *system*-level config
  (zone subnets → gateways, the init wizard); this change only *consumes* zone config,
  it does not define it.
- The IPAM allocator and a well-known registry already exist in the codebase (per the
  `zero-config-module-install` retro); this change's unshipped contribution is the
  enforcement contract and the config-category model, not the primitives.

## What Changes

- Define a **well-known-capability registry**: each entry declares
  `canonical_hostname` and `required_zone`, and whether the zone is `zone_enforced`.
- When a module `provides` a well-known capability, Celilo SHALL assign the canonical
  hostname and required zone; for enforced capabilities the user MAY NOT override the
  zone (security posture — e.g. `public_web` MUST be `dmz`, `auth` MUST be `secure`).
- Classify module variables into categories (well-known-driven, zone-derived,
  module-default, system-wide, IPAM-allocated, auto-derived, capability-sourced) so a
  standard module manifest declares only app-specific values.
- Add a `resources.vm` manifest section (cores / memory / rootfs_size) for
  module-recommended defaults the user MAY override.

## Capabilities

### New Capabilities
- `well-known-capabilities`: the registry + enforcement contract that maps a
  capability name to a canonical hostname and required/enforced zone, and the
  variable-category model that drives zero module-level infra config.

### Modified Capabilities

<!-- none -->

## Impact

- `src/capabilities/well-known.ts` — registry of well-known capabilities + metadata.
- `src/manifest/schema.ts` — add `resources.vm` (cores/memory/rootfs_size) defaults.
- Module import/validation — reject an enforced-zone override; assign hostname/zone.
- Sizing note: `resources.vm` is a module-recommended *default*, not canonical infra
  state — the deployed VM/LXC size remains a system property (`requires.system` is the
  floor). This change does not make sizing module-owned.
