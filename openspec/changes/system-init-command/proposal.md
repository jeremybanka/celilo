## Why

First-time users hit a wall of "System variable not found" errors with no guidance on
what system configuration is required or how to set it up. There is no guided path from
a fresh install to a system that can generate module infrastructure.

This change adds `celilo system init`: a guided first-time setup that collects only the
base values (Proxmox connection, one CIDR per zone, domain, admin email, DNS, SSH key),
derives the rest, applies sensible defaults, and encrypts secrets — plus an
`--accept-defaults` flag so tests and automation can bootstrap non-interactively.

**Overlap / dependencies (sibling changes):**
- DEPENDS on `system-config-derivation` — init collects base subnets and relies on that
  change's derivation engine to fill in the gateways. This change owns the init command
  and its base-value/default set; it does NOT define the derivation engine or schema.
- Overlaps `simplify-module-configuration` / `zero-config-module-install` on zone
  network config, but those consume the config; this change produces it interactively.
- Per project convention, any *new* interactive decision should be raised as an
  event-bus interview question rather than a direct stdin prompt; the init wizard SHOULD
  route its prompts accordingly (and MUST be fully answerable via `--accept-defaults`).

## What Changes

- Add `celilo system init` (route in `src/cli/index.ts`, command in
  `src/cli/commands/system-init.ts`, logic in `src/services/system-init.ts`).
- Collect base values only; apply defaults for everything else; run derivation to fill
  dependent keys (gateways from subnets).
- Auto-detect an SSH public key (`~/.ssh/id_ed25519.pub`, `~/.ssh/id_rsa.pub`).
- Encrypt secrets (e.g. Proxmox root password) with the master key.
- `--accept-defaults`: no prompts, all defaults, warn which values must be updated
  before production use.
- Show a configuration summary (base values entered, count of derived keys).
- Warn (and require confirmation) when re-initializing an already-configured system.

## Capabilities

### New Capabilities
- `system-init`: guided first-time system configuration collecting base values, applying
  defaults + derivation, encrypting secrets, with a non-interactive `--accept-defaults`
  path for tests/automation.

### Modified Capabilities

<!-- none -->

## Impact

- `src/services/system-init.ts` (new) — defaults, SSH detection, persistence, master key.
- `src/cli/commands/system-init.ts` (new) — prompts (via interview), `--accept-defaults`,
  progress + summary.
- `src/cli/index.ts` — route `system init`; add help + completion.
- Depends on the `system-config-derivation` engine to compute derived keys during init.
