## 1. Private fleet registry (Phase 3.1 — prioritized)

- [ ] 1.1 Add `PUT /<pkg>` publish endpoint (standard npm publish protocol) accepting tarballs from authenticated publishers
- [ ] 1.2 Add local-origin storage distinct from cached-upstream tarballs (locally published versions are authoritative)
- [ ] 1.3 Serve local before upstream — build packuments from local-origin versions merged over upstream (local wins); serve local tarballs
- [ ] 1.4 Enforce publish auth (SHA-256 `publish_tokens` secret); reads follow `public_read`
- [ ] 1.5 Point `celilo publish` at the cache for `@celilo/*` (registry-target integration)

## 2. `npm_registry` capability (Phase 4)

- [ ] 2.1 Define `packages/capabilities/src/npm-registry.ts` and register in `capability-registry.ts`
- [ ] 2.2 Emit capability data (`url_external`, `url_internal`, `public_read`, `allowed_publish_scopes`) from setup.ts
- [ ] 2.3 Implement `issue_publish_token` / `revoke_publish_token` functions
- [ ] 2.4 Implement the `managed_scope` ensure interview (append consumer scope; `post: redeploy_self`)

## 3. Security scan daemon (Phase 2)

- [ ] 3.1 Scheduled pass walks the cache, matches `<pkg>@<version>` against known-bad lists (GitHub Advisory DB)
- [ ] 3.2 Quarantine matches to `.quarantine/`; emit `npm.cache.quarantine.<pkg>@<version>` bus event; notify operator
- [ ] 3.3 Quarantined versions fail loud on request — never fall through to upstream

## 4. Upstream-forwarding gateway (Phase 3.2)

- [ ] 4.1 Apply per-package forwarding policy (immediate / debounce / hold-alpha / hold-for-validation / quarantine)
- [ ] 4.2 Store per-`<pkg>@<version>` forwarding state (local-only vs also-on-npmjs)
- [ ] 4.3 Honour `npm-publish-set-id` for all-or-none workspace-bundle atomicity

## 5. Peer chaining + signals (Phases 5–6)

- [ ] 5.1 Add `upstream: <list>` config (pull-through via a peer cache before npmjs); preserve integrity hashes through the chain
- [ ] 5.2 Add `PATCH /signal/<pkg>@<version>` for downstream `verify.passed` / `verify.failed`

## 6. Verify

- [ ] 6.1 `bun test && bun run test:integration`
- [ ] 6.2 cele2e stages: private publish + serve-local, capability registered, quarantine loud-fail, forwarding atomicity
