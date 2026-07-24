## Why

Today every celilo machine reaches the public npm registry directly (`install.sh` does
`bun add -g @celilo/cli …`). Single-point-of-trust on a public, centralized registry is poor
home-lab hygiene — npm has been compromised repeatedly (event-stream, ua-parser-js,
colors/faker) and the attack surface grows with every dependency. The `npm-cache-node` module
turns a self-hosted mirror into the fleet's primary registry: pass-through cache, a private
registry the fleet publishes `@celilo/*` to, background security scanning, and eventual
upstream-forwarding + peer chaining.

**Already shipped:** Phase 1 (read-through pass-through cache) is e2e-green — the module
exists, registers `npm.<fqdn>` (external) and `npm-internal.<fqdn>` (internal) split-horizon
DNS, and proxies packuments + tarballs from npmjs on miss. This change scopes the **unshipped
remainder**, with **Phase 3.1 (private fleet registry) as the current priority**.

**The vision (folded in from the former `publilo-npm-registry` change):** publishing is a
**flow**, not a one-shot — a publish event is emitted, flows through registries (npm, apt, the
celilo module registry), and downstream consumers verify they still work in that flow (the
"build bus"). The load-bearing piece is this self-hosted registry becoming the operator's
**primary** publish target, with npmjs relegated to a policy-forwarded upstream (never a direct
developer-machine target). As operators come to trust each other's scanners, nodes chain
**peer-to-peer** into a decentralized npm where every hop re-validates `sha512` integrity and
trust carries **one hop only** (a peer never inherits the operator's upstream tokens).

Overlaps with `publilo-cli` — the `celilo publish` CLI that starts the flow (the write-side
client); this change is the concrete `npm-cache-node` module + `npm_registry` capability + the
peer-trust/build-bus flow that the CLI publishes into.

## What Changes

- **Private fleet registry (Phase 3.1, prioritized):** add a `PUT /<pkg>` publish endpoint,
  **local-origin storage** distinct from cached-upstream tarballs (a locally published
  `@celilo/cli@1.2.3` is authoritative, never re-validated against or overwritten by npmjs),
  and **serve-local-before-upstream** packument/tarball resolution (local wins on name
  collision). Publish requires a valid SHA-256 token; reads follow `public_read`.
- **`npm_registry` capability (Phase 4):** provide `url_external` / `url_internal` /
  `public_read` / `allowed_publish_scopes` data, `issue_publish_token` /
  `revoke_publish_token` functions, and a `managed_scope` ensure that extends the accepted
  scope list when a consumer declares a scope not yet allowed.
- **Security scan daemon (Phase 2):** a scheduled pass matches cached `<pkg>@<version>`
  against known-bad lists (GitHub Advisory DB first), quarantines matches to `.quarantine/`,
  emits an `npm.cache.quarantine.<pkg>@<version>` bus event, and notifies the operator; a
  quarantined version SHALL fail loud, never fall through to upstream.
- **Upstream-forwarding gateway (Phase 3.2):** apply per-package forwarding policy (immediate
  / debounce / hold-alpha / hold-for-validation / quarantine) and honour `npm-publish-set-id`
  for all-or-none workspace-bundle atomicity.
- **Peer-to-peer trust chaining (Phase 5):** `upstream: <list>` may point at a peer cache node
  before npmjs; every hop re-validates `sha512` integrity; trust carries one hop only (a peer
  never inherits the operator's upstream tokens).
- **Publish-event build-bus flow (Phase 6):** the node emits `publish.npm.*` events on the
  celilo bus when it accepts a publish; downstream consumer modules subscribe, verify against
  the new version, and file a verification signal (`PATCH /signal/<pkg>@<version>`) that can
  inform promote/forward timing.

## Capabilities

### New Capabilities

- `private-npm-registry`: the self-hosted registry behaviours — private fleet publish,
  the `npm_registry` capability contract, security-scan quarantine, upstream forwarding.

### Modified Capabilities

<!-- none: Phase 1 pass-through cache is already shipped and unchanged here. -->

## Impact

- `modules/npm-cache-node/server/` — add `PUT /<pkg>` publish, local-origin storage, serve-
  local-before-upstream, forwarding state, `PATCH /signal`, capability functions.
- `modules/npm-cache-node/scripts/setup.ts` — emit `npm_registry` capability data; add
  `issue_publish_token` / `revoke_publish_token` and the `managed_scope` ensure handler.
- `packages/capabilities/src/npm-registry.ts` + `capability-registry.ts` — new capability type.
- Security-scan daemon (cron/event-bus triggered) + `.quarantine/` handling + bus events.
- `install.sh` stays npmjs-bound permanently (cold-start bootstrap); deployed modules that
  need npm at runtime write `.npmrc` from the capability's `url_internal`.
- Primary consumer: the Forgejo Actions runner (`forgejo-runner`) — blocks on `npm_registry`.
