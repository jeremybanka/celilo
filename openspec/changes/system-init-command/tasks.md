## Status

**~83% of implementation done (7.5/9 impl tasks).** Archive candidate: **NO** (3.1 partial, 3.2 NOT-DONE).
Evidence: service + command exist and are wired `apps/celilo/src/services/system-init.ts`,
`apps/celilo/src/cli/commands/system-init.ts`, route `apps/celilo/src/cli/index.ts:1985-1986`;
already-init is detected but NOT gated by a confirmation `system-init.ts:247`, `commands/system-init.ts:71-76`;
`initializeSystem` never validates values against the schema before persisting.
Note: the command is now marked deprecated (banner points at `bootstrap.sh` / `system apply-config`) but is fully functional.

## 1. Init service

- [x] 1.1 `src/services/system-init.ts`: base-value set + defaults for all fields — done: `getDefaultConfiguration` + `initializeSystem` `apps/celilo/src/services/system-init.ts:63-74,145-215`
- [x] 1.2 SSH public-key auto-detection — done: `autoDetectSSHKeys` `system-init.ts:109-128` (`id_ed25519.pub`, `id_rsa.pub`, also `id_ecdsa.pub`)
- [x] 1.3 Persist base values, derive dependent keys, encrypt secrets — DONE (superseded): persists all config + derives gateways via local `computeGateway` `system-init.ts:83-91,168-178` (NOT the `system-config-derivation` engine, which doesn't exist). "Encrypt secrets with master key" is now N/A — the Proxmox password is captured by `service add`, not `system init` (D9 / MANIFEST_V2), so init has no secrets to encrypt.

## 2. CLI command

- [x] 2.1 `src/cli/commands/system-init.ts` with progress + configuration summary — done: `handleSystemInit` + `initWithDefaults`/`initInteractive` print summary and next steps `commands/system-init.ts:40-292`
- [x] 2.2 Collect base values via event-bus interview (not stdin) — done: uses `bus-interview` `askConfirm`/`askSelect`/`askText`/`withInterviewSession` `commands/system-init.ts:9,170-267`
- [x] 2.3 `--accept-defaults`: no prompts, all defaults, warn — done: `commands/system-init.ts:44,79-80,95-139` (warns when SSH key not detected / values need setting)
- [x] 2.4 Route `system init` in `index.ts` + help + completion — done: route `apps/celilo/src/cli/index.ts:1985-1986`, help `index.ts:1057-1059`, completion `apps/celilo/src/cli/completion.ts:522`

## 3. Safety

- [x] 3.1a Detect an already-initialized system — done: `isSystemInitialized` `system-init.ts:247-255`, checked `commands/system-init.ts:71`
- [ ] 3.1b Require confirmation before overwriting — NOT-DONE: on re-init the command only prints "existing config used as defaults" and proceeds (`commands/system-init.ts:72-76`); no `askConfirm` gate blocks an overwrite (and `--accept-defaults` overwrites silently)
- [ ] 3.2 Validate collected values against the schema before persisting — NOT-DONE: `initializeSystem` writes directly to `system_config` (`system-init.ts:185-199`) with no `validateValue`/`validateKey` call; validation only happens on the separate `system config set` path

## 4. Verify

- [ ] 4.1 `bunx tsc --noEmit` and `bunx biome check src/` — (manual/runtime — not verified here)
- [ ] 4.2 `bun test && bun run test:integration` — `system init --accept-defaults` sets base+derived config; SSH auto-detect; no missing-variable errors on later `module generate` — (manual/runtime — not verified here)
