## Status

**~29% done (5/17 implementation tasks).** Archive candidate: **NO**.
Evidence: `modules/npm-cache-node/server/src/index.ts:88` (PUT publish) + `:170-182` (serve-local-over-upstream); `modules/npm-cache-node/server/src/auth.ts` (SHA-256 tokens); `apps/celilo/src/cli/commands/publish/workspace.ts:337` (registry target). Only Phase 3.1 (the private fleet registry) is built; Phase 4 capability, security scan, forwarding, and peer chaining are all unstarted (setup.ts:24-33 explicitly defers Phase 4).

## 1. Private fleet registry (Phase 3.1 — prioritized)

- [x] 1.1 `PUT /<pkg>` publish endpoint accepting tarballs from authenticated publishers — done: `modules/npm-cache-node/server/src/index.ts:88-99` + `handlePublish` `:192-238`; body parse `publish-body.ts`
- [x] 1.2 Local-origin storage distinct from cached-upstream tarballs — done: `modules/npm-cache-node/server/src/storage.ts` `storeLocal` vs `store`; `local-packument.ts`; `index.ts:217-225`
- [x] 1.3 Serve local before upstream (local wins on collision) — done: `index.ts:170-182` (`mergeLocalOverUpstream` — local over upstream) + `local-packument.ts`
- [x] 1.4a Enforce publish auth (SHA-256 `publish_tokens`) — done: `modules/npm-cache-node/server/src/auth.ts` (`PublishAuth`, `hashToken` SHA-256, fail-closed when unset); gated at `index.ts:89`
- [x] 1.4b Reads follow `public_read` — done (superseded): reads are unconditionally open (no read auth on GET), matching the open-by-default mirror posture; there is no `public_read` config gate in the server — `auth.ts:11-13` documents reads as "open by default"
- [x] 1.5 Point `celilo publish` at the cache for `@celilo/*` — done: `apps/celilo/src/cli/commands/publish/workspace.ts:325-339` (`buildPublishArgs` appends `--registry` for `@celilo/*` when a target is configured)

## 2. `npm_registry` capability (Phase 4)

- [ ] 2.1 Define `packages/capabilities/src/npm-registry.ts` and register in `capability-registry.ts` — NOT-DONE: file absent; no `npm_registry` capability in `packages/capabilities/src/`
- [ ] 2.2 Emit capability data (`url_external`, `url_internal`, `public_read`, `allowed_publish_scopes`) from setup.ts — NOT-DONE: `modules/npm-cache-node/scripts/setup.ts` registers reverse-proxy + DNS only; comment `:24-33` explicitly defers capability-data emission to Phase 4
- [ ] 2.3 Implement `issue_publish_token` / `revoke_publish_token` functions — NOT-DONE: not present (auth uses static operator-set `PUBLISH_TOKENS`; `auth.ts:5-6` notes minting/revocation is out of scope)
- [ ] 2.4 Implement the `managed_scope` ensure interview — NOT-DONE: no such ensure handler

## 3. Security scan daemon (Phase 2)

- [ ] 3.1 Scheduled pass matches `<pkg>@<version>` against known-bad lists (GitHub Advisory DB) — NOT-DONE: no scan code in the module
- [ ] 3.2 Quarantine matches to `.quarantine/`; emit `npm.cache.quarantine.<pkg>@<version>` bus event; notify operator — NOT-DONE: no `quarantine` anywhere in `server/src/`
- [ ] 3.3 Quarantined versions fail loud on request — NOT-DONE (depends on 3.2)

## 4. Upstream-forwarding gateway (Phase 3.2)

- [ ] 4.1 Per-package forwarding policy (immediate / debounce / hold-alpha / hold-for-validation / quarantine) — NOT-DONE
- [ ] 4.2 Store per-`<pkg>@<version>` forwarding state (local-only vs also-on-npmjs) — NOT-DONE
- [ ] 4.3 Honour `npm-publish-set-id` for all-or-none workspace-bundle atomicity — NOT-DONE

## 5. Peer chaining + signals (Phases 5–6)

- [ ] 5.1 Add `upstream: <list>` peer chaining; preserve integrity hashes through the chain — NOT-DONE: only a "Phase 5 will…" comment (`server/src/upstream.ts:10`); no peer chain
- [ ] 5.2 Add `PATCH /signal/<pkg>@<version>` for downstream verify signals — NOT-DONE: `index.ts` handles only GET/PUT

## 6. Verify

- [ ] 6.1 `bun test && bun run test:integration` — (manual/runtime — not verified here; unit tests exist under `modules/npm-cache-node/server/src/*.test.ts`)
- [ ] 6.2 cele2e stages: private publish + serve-local, capability registered, quarantine loud-fail, forwarding atomicity — (manual/runtime; only serve-local is implemented — `modules/npm-cache-node/e2e/npm-cache-deploy.test.ts`)
