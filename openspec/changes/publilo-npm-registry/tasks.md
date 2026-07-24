## Status

**~25% done (2 full + 3 partial of 12 implementation tasks).** Archive candidate: **NO**.
Evidence: `modules/npm-cache-node/` (registry-as-a-module, pass-through cache — `server/src/index.ts`); `modules/npm-cache-node/server/src/storage.ts:125-128` (sha512 integrity on store); `apps/celilo/src/cli/commands/publish/workspace.ts:337` (publish-target). This is the vision/flow layer; only the shipped Phase 1 cache + basic private-publish plumbing exist. Scanning/quarantine, peer chaining, and the publish-event build-bus flow are unstarted.

## 1. Registry as a celilo module (primary target)

- [x] 1.1 Package the self-hosted npm registry as a deployable celilo module — done: `modules/npm-cache-node/` (manifest.yml, server/, ansible role, setup.ts)
- [ ] 1.2a Make it the operator's primary publish target — done: `celilo publish` targets it via `--registry` for `@celilo/*` (`apps/celilo/src/cli/commands/publish/workspace.ts:325-339`)
- [ ] 1.2b Relegate npmjs to a policy-forwarded upstream — NOT-DONE: no forwarding gateway; the node only pass-through-caches reads (npmjs is not a managed downstream forward target)
- [ ] 1.3a Keep `install.sh` npmjs-bound for cold-start — done (unchanged): install.sh remains npmjs-bound (no change needed / made)
- [ ] 1.3b Deployed consumers point `.npmrc` at the node's internal name — NOT-DONE: `setup.ts` registers `npm-internal.<fqdn>` DNS (`:65-67,193-209`) but no consumer writes `.npmrc` from a capability (that's Phase 4, deferred — `setup.ts:24-33`)

## 2. Scan + quarantine (self-defending mirror)

- [x] 2.1 Pass-through-cache upstream packages — done: `modules/npm-cache-node/server/src/index.ts` (packument + tarball proxy on miss, `handlePackumentRequest`/`handleTarballRequest`)
- [ ] 2.2 Scheduled scan of served content against supply-chain-attack feeds — NOT-DONE: no scan code
- [ ] 2.3 Quarantine matches and notify; fail loud on request — NOT-DONE: no `quarantine` in `server/src/`

## 3. Peer-to-peer trust chaining

- [ ] 3.1 Support `upstream: <list>` pointing at a peer cache node before npmjs — NOT-DONE: single upstream only; only a "Phase 5 will…" comment (`server/src/upstream.ts:10`)
- [ ] 3.2 Re-validate `sha512` integrity at every hop — PARTIAL: single-hop integrity IS validated on cache store (`storage.ts:125-128`, mismatch throws loud); but there is no peer chain, so "every hop" is not exercised
- [ ] 3.3 Carry trust one hop only (a peer never inherits the operator's upstream tokens) — NOT-DONE (no peer chain)

## 4. Publish-event build-bus flow

- [ ] 4.1 Emit `publish.npm.*` events when the node accepts a publish — NOT-DONE: `handlePublish` (`server/src/index.ts:192-238`) emits no bus event. (The event-bus build-bus already models npm registry events — `packages/event-bus/src/build-bus/types.ts:64` — but the node does not emit onto it.)
- [ ] 4.2 Let downstream consumer modules subscribe, verify, and file a verification signal — NOT-DONE (no `PATCH /signal`, no consumer verify path in the node)
- [ ] 4.3 Feed accumulated verification signals into promote/forward timing — NOT-DONE

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration` — (manual/runtime — not verified here)
- [ ] 5.2 cele2e: publish-to-node flow, quarantine loud-fail, peer-chain integrity, downstream verify signal — (manual/runtime; only publish-to-node/serve-local is implemented — `modules/npm-cache-node/e2e/npm-cache-deploy.test.ts`)
