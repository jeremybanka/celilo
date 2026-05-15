# NPM Cache Node — Decentralized npm Mirror as a Celilo Module

## Status

**Draft.** Captured 2026-05-12 during the PUBLILO design conversation. Not yet
reviewed; not yet on the roadmap. Treat as vision, not commitment.

## Context

Today every celilo machine reaches the public npm registry directly:
- `install.sh` does `bun add -g @celilo/cli @celilo/event-bus @celilo/e2e`.
- The npm-registry-sim in e2e is a stand-in that serves a private tarball
  cache — but production has no analogue. Production trusts npmjs.com.

Single-point-of-trust on a public, centralized registry is poor home-lab
hygiene. npm has been compromised before (event-stream, ua-parser-js,
colors/faker sabotage, etc.) and the attack surface keeps growing with every
new dependency. A home-lab operator should not have to choose between
"convenient package management" and "I run my own infrastructure."

## User's Vision (verbatim)

> i want to host my own npm registry as a module. i want it to be
> high-security and peer-to-peer. please forgive the profanity: fuck npm. no
> more centralized registries. that's garbage. fuck that. Host your own npm.
> you have npm now. pnpm and bun let you define your own registry servers.
> Super easy. add an .npmrc file or some shit. You go to your own repository
> FIRST. And you just act as a passthrough for npmjs.com. BUT, you cache all
> the things you passthrough, and you SCAN that shit for alerts. Maybe you
> have an AI agent scan through your fucken repository for you every night
> and match that up against any supply-chain attacks that have been made,
> and if it SERVED that to you, guess what, it isolates it ITSELF and it
> sends you a MESSAGE. how about that?
>
> And how about, if YOU get good at doing that, maybe better than me, then
> maybe I trust YOU more than npmjs.org, and so I'm using you as a proxy
> instead of npmjs. that's way more secure. And maybe I'm adding a little
> value too in checking security or adding caching, and so Moira trusts me
> more than you and starts using me as her pass-through. soon it's all
> decentralized NPM. This is what everyone should do on their home-labs.

## Design Decisions (provisional)

1. **It's a celilo module.** The npm cache lives at
   `modules/npm-cache-node/` and ships as a `.netapp` like any other module.
   Operators deploy it via `celilo module deploy npm-cache-node` onto a
   machine in their topology.

2. **Bun-native registry protocol.** Implements the npm registry HTTP
   protocol (packuments + tarball download) so any `.npmrc`-configured
   client (`bun`, `pnpm`, `npm`, `yarn`) just works. Reuse
   `packages/registry-server/` shape where possible — both serve content
   over HTTP with a sparse-index-like façade.

3. **Pass-through cache with provenance.** On miss, fetch from upstream
   (default npmjs.com; configurable to another cache node). Store the
   tarball + integrity hash + upstream provenance metadata
   (origin URL, fetch time, fetched-by-token). Serve hits straight from
   disk. Never re-fetch a version that's already cached unless explicitly
   purged.

4. **Background security scan.** A daemon (running on the same machine,
   triggered by the celilo event bus or a cron) walks the cache against
   known-bad lists:
   - npm advisories (GitHub Advisory Database).
   - Snyk vuln feed.
   - npm security alerts via npm's audit API.
   - Optionally, an LLM-driven semantic scan ("does this newly-published
     `package@version` look like a known-typosquat / suspicious diff
     from prior version / does it have anomalous postinstall behavior?")
     for the highest-trust mirrors.

5. **Quarantine + notify.** If a cached tarball matches a known
   compromise, the cache atomically renames it to a `.quarantine/`
   directory (so subsequent requests for that exact version fail loud
   instead of serving poison), emits an event on the celilo bus
   (`npm.cache.quarantine.<package>@<version>`), and notifies the
   operator (Pushover/email/whatever push channel the operator wired up).

6. **Peer-to-peer trust.** Each cache node has a config entry
   `upstream: [<other-cache>, npmjs.com]`. If `<other-cache>` is the
   operator's friend whose security scanner they trust, packages get
   pulled-through-via-them first. Cache nodes can be chained
   indefinitely. Each link in the chain re-validates integrity hashes
   before serving — a compromised intermediate can't silently swap
   bytes without breaking the chain of `sha512` integrity.

7. **Auth.** Operators publish to their cache node with a token (same
   model as `packages/registry-server/src/auth.ts`). Read access can be
   public (it's a mirror) or token-gated for paranoid setups. Trust
   chains carry tokens forward only one hop — if Moira trusts me, I
   don't get Moira's upstream tokens.

8. **Cache nodes accept publishes and forward upstream under policy.**
   The cache node is the operator's *primary* publish target — not
   npmjs.com directly. The operator's `celilo publish` (see
   [[v2/PUBLILO_CLI.md]]) targets the cache node; the cache node owns
   the upstream-publish credential (an npm token, or ideally an OIDC
   connection to npmjs.com) and decides when and what to forward.

   The forwarding policy is per-cache-node-config and per-package:
   - **Immediate forward** — security-critical releases, hotfixes,
     anything tagged with a `priority: immediate` changeset note.
   - **Debounce** — for normal releases, hold for N minutes and
     coalesce multiple back-to-back publishes into one upstream push.
     Reduces churn on npmjs's version history when the publisher is
     iterating.
   - **Hold back alphas** — `-alpha.*` pre-releases stay on the cache
     node and don't flow upstream. They're visible to operators who
     point `.npmrc` at the cache node, but not to the general public on
     npmjs.com. Promotion to a real version (via
     [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]]'s `--promote`) triggers the
     upstream push.
   - **Hold for validation** — when [[v2/BUILD_BUS.md]]'s downstream
     validation signal lands, the cache node can hold a `-beta` until
     N consumers have PATCHed `verify.passed`. Then forward.
   - **Quarantine on integrity mismatch** — if anything's off, the
     publish stops at the cache node and an operator notification
     fires.

   This makes the cache node a real publish gateway, not just a read
   mirror. Two consequences:
   - The cache node holds credentials it has to protect. Same
     SHA-256-token auth for writing to the cache; the upstream
     npmjs token sits in the cache node's secrets store. Rotate it
     per the operator's normal secret-rotation cadence.
   - Operators who don't want to host their own write-credential can
     still use the cache node as read-only and publish to npmjs
     directly. The write path is opt-in.

## Implementation Plan (sketch)

**Phase 1 — Pass-through cache.**
- `modules/npm-cache-node/` skeleton with manifest, Ansible role,
  Caddyfile (TLS via Pebble in test / Let's Encrypt in prod).
- Server: a Bun service that proxies `GET /<scope>/<pkg>` and
  `GET /<scope>/<pkg>/-/<pkg>-<version>.tgz` to npmjs.com on miss,
  serves from disk on hit.
- Storage layout: `<dataDir>/<scope>/<pkg>/<version>.tgz` + a
  `metadata.json` per package recording integrity hashes and fetch
  provenance.

**Phase 2 — Security scan daemon.**
- Cron job (`every 6h` or similar) walks cache, fetches latest
  advisories, matches `<pkg>@<version>` pairs against known-bad lists,
  quarantines + notifies.
- Configurable scan sources (start with GitHub Advisory Database — it's
  free, well-curated, public).

**Phase 3 — Write-through publish.**
- Add a `PUT /publish` endpoint (the standard npm publish protocol)
  that accepts tarballs from authenticated operators.
- Store the publish locally first; serve it to anyone querying the
  cache.
- Apply forwarding policy (debounce / hold-alpha / etc. per
  decision 8). On policy-pass, push to npmjs.com using the configured
  upstream credential.
- Store forwarding state per `<pkg>@<version>` so the cache knows
  whether each version is local-only or also-on-npmjs.

**Phase 4 — Peer chaining.**
- Add `upstream: <list>` config support to the proxy (a cache node can
  pull-through-via another cache node before falling back to npmjs).
- Verify integrity hashes are preserved through the chain.

**Phase 5 — Validation-signal endpoint.**
- Add the `PATCH /signal/<pkg>@<version>` endpoint for downstream
  consumers to file `verify.passed` / `verify.failed`. See
  [[v2/BUILD_BUS.md]] for the signal flow.
- Forwarding policy can read accumulated signals to decide
  promote-to-real timing.

**Phase 6 — LLM scan (optional).**
- Background pass that runs an LLM over newly-fetched tarballs to
  flag suspicious patterns. Out of scope until v1-5 are in production.

## Testing Strategy

- **e2e:** Add `npm-cache-node` to the simulated internet topology in
  `packages/e2e/`. Wire up a test where the management container's
  `.npmrc` points at the cache node, exercise `bun add` of an arbitrary
  package, verify (a) it works, (b) the cache node has the tarball, and
  (c) a second request serves from cache (no upstream call). Use
  `iptables` rules to break the upstream link mid-test to verify the
  cache-only path.
- **Security scan e2e:** Plant a known-bad package version in the cache,
  trigger the scan, assert it lands in `.quarantine/` and a bus event
  fires.

## Critical Files (when this exists)

- `modules/npm-cache-node/manifest.yml` — module declaration.
- `modules/npm-cache-node/server/` — the proxy code.
- `modules/npm-cache-node/ansible/` — install + service config.
- `packages/e2e/simulators/npm-cache-node/` — e2e simulator.

## How this affects PUBLILO

With write-through publishing (decision 8), the relationship inverts:
`publilo` publishes to the cache node **first** and the cache node
forwards upstream. `publilo`'s registry-target config points at
`https://npm.<your-celilo-host>/` rather than `https://registry.npmjs.org/`.

Specifically:
- `celilo publish` reads its registry target from local config; default
  is the cache node when one is configured.
- The cache node receives the publish, stores locally, applies policy
  (debounce, hold-alpha, etc.), forwards to npmjs.
- For operators with no cache node, `celilo publish` falls back to
  publishing directly to npmjs.com (current behavior).

## Open Questions

- **Bun publish to a private registry**: bun supports `--registry` and
  this is the path we're taking — per
  [[v2/PUBLILO_CLI.md]] decision 10, `celilo publish` reads
  `npm_publish_target` from config and points `bun publish` at the
  cache node when one is configured. Question reduces to "does
  `bun publish --registry` work cleanly against our cache node's
  publish protocol" — needs verification in NPM_CACHE_NODE Phase 3.
- **GPG-signed tarballs**: npm doesn't sign by default. Should cache
  nodes optionally re-sign with their own key before serving downstream?
  (Defends against compromised upstream + operator-published private
  packages.)
- **Storage size**: full npmjs.com mirror is multi-TB. A cache node
  should not pre-fetch — only fetch on demand. Size grows with use.
- **Cache invalidation**: how do we handle the case where npmjs.com
  publishes a version, we cache it, then npm un-publishes (it happens —
  e.g. left-pad). Do we keep serving from cache (we've insulated the
  consumer from a network-level incident) or invalidate to track
  upstream?

## Related

- `packages/registry-server/` — the celilo module registry, structurally
  similar but serves a different protocol.
- `design/PUBLILO_CLI.md` (TBD) — the publish-command-as-real-CLI design.
- The npm-registry-sim in `packages/e2e/docker/Dockerfile.npm-registry-sim`
  is the closest existing thing in the codebase; the cache node can
  reuse its protocol layer.
