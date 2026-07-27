## Why

System configuration has redundant, computable values that users shouldn't type by
hand. For each network zone a user currently enters subnet, gateway, VLAN, and bridge —
but the gateway is just the first usable IP of the subnet, and VLAN/bridge are stable
defaults. Manually computing a gateway from a CIDR is error-prone busywork.

This change lets the user enter one base value per zone (the subnet) and have Celilo
derive the gateway automatically, with the remaining fields coming from schema defaults.
It mirrors the declarative-derivation model already used for module variables, applied
to system config.

**Overlap / dependencies (sibling changes):**
- `system-init-command` DEPENDS on this change — the init wizard collects base subnets
  and relies on this derivation to fill in the gateways. This change is the prerequisite
  and is scoped to the derivation engine + schema, not the wizard UX.
- `simplify-module-configuration` / `zero-config-module-install` *consume* the resulting
  `network.<zone>.*` values but do not define them; this change owns the system-config
  schema and its derivation.

## What Changes

- Replace `system_config.json` with `system_config.yml` carrying derivation metadata:
  `base_value: true`, `derives: [...]`, and `derived_from: { source, function }`.
- Add a derivation engine (`resolveDerivedValue`, `applyDerivations`) with a single
  `first_usable_ip(cidr)` function (subnet → gateway).
- Add a YAML schema validator (`validateValue`, `validateKey`) for types, patterns,
  integer ranges, and email format.
- Apply derivation on `system config set` (and during `system init`): setting a
  `base_value` key re-derives its dependent keys; a user MAY still override a derived
  key explicitly.

## Capabilities

### New Capabilities
- `system-config-derivation`: declarative derivation of dependent system-config keys
  from base values (subnet → gateway) plus schema-driven validation.

### Modified Capabilities

<!-- none -->

## Impact

- `celilo/schemas/system_config.yml` (new) — replaces `system_config.json`.
- `src/services/system-config-derivation.ts` (new) — engine + `first_usable_ip`.
- `src/services/system-config-validator.ts` (new) — YAML-schema validation.
- `src/cli/commands/system-config.ts` — apply derivation on set; validate against YAML.
- All zones use roles (`internal`/`dmz`/`app`/`secure`); subnets remain operator config,
  not literals pinned in code — gateway is derived from whatever subnet the operator sets.
