## 1. Init service

- [ ] 1.1 Create `src/services/system-init.ts`: base-value set + defaults for all fields
- [ ] 1.2 SSH public-key auto-detection (`~/.ssh/id_ed25519.pub`, `~/.ssh/id_rsa.pub`)
- [ ] 1.3 Persist base values, run derivation to fill dependent keys, encrypt secrets with master key

## 2. CLI command

- [ ] 2.1 Create `src/cli/commands/system-init.ts` with progress feedback and a configuration summary
- [ ] 2.2 Collect base values via event-bus interview questions (not direct stdin prompts)
- [ ] 2.3 `--accept-defaults`: no prompts, all defaults, warn which values must be set before production
- [ ] 2.4 Route `system init` in `src/cli/index.ts`; add help text and tab completion

## 3. Safety

- [ ] 3.1 Detect an already-initialized system and require confirmation before overwriting
- [ ] 3.2 Validate collected values against the system config schema before persisting

## 4. Verify

- [ ] 4.1 `bunx tsc --noEmit` and `bunx biome check src/`
- [ ] 4.2 `bun test && bun run test:integration` — `system init --accept-defaults` sets base + derived config; SSH auto-detect; no missing-variable errors on a subsequent `module generate`
