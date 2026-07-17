# NPM Cache Node — Decentralized npm Mirror as a Celilo Module

## Status

**Reviewed; ready for implementation.** Captured 2026-05-12 during
the PUBLILO design conversation. Revised 2026-05-26 to add the CI
publish use-case (`npm_registry` capability, split-horizon DNS via
`npm.<fqdn>`/`npm-internal.<fqdn>`, bootstrap chicken-and-egg,
runner-driven publish flow, workspace-bundle atomicity for
publish_set_id, full end-to-end CI scenario, expanded testing
strategy with 14 stages). Operator review pass on the same day
resolved/deferred all blocking questions; remaining items are
follow-on (post-v1) or non-blocking observations.

**2026-07-03 — Phase 3 split.** Phase 1 (read-through cache) shipped and is
e2e-green. Phase 3 is now split into **3.1 — Private fleet registry**
(self-host `@celilo/*`, no npmjs forwarding) and **3.2 — Upstream-forwarding
gateway**. **3.1 is the current priority** and is tracked as its own epic with
sub-beads; it turns the existing read-cache into a private registry the fleet
publishes to, without any of Phase 3's forwarding/atomicity machinery.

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
   mirror. Three consequences:
   - The cache node holds credentials it has to protect. Same
     SHA-256-token auth for writing to the cache; the upstream
     npmjs token sits in the cache node's secrets store. Rotate it
     per the operator's normal secret-rotation cadence.
   - Operators who don't want to host their own write-credential can
     still use the cache node as read-only and publish to npmjs
     directly. The write path is opt-in.
   - **Workspace-bundle atomicity.** The celilo monorepo publishes
     `@celilo/cli`, `@celilo/event-bus`, `@celilo/e2e`,
     `@celilo/capabilities`, `@celilo/cli-display` together in one
     `scripts/publish.ts` run. The forwarding policy must treat
     a sequence of publishes tagged with the same `publish_set_id`
     (passed as an `npm-publish-set-id` header on each publish, or
     equivalent) as ONE logical release: forward all or none, never
     partial. Half-forwarded sets leave downstream installs broken —
     consumers' `bun install` resolves some packages from npmjs and
     others from the cache, and lockfile resolution diverges.
     The publish-set ID generation lives in `celilo publish` (see
     [[v2/PUBLILO_CLI.md]]); the cache node honors the header.

9. **Provides `npm_registry` capability.** The cache node is a
   first-class capability provider — other modules (notably the
   Forgejo Actions runner from [[v2/CI_PIPELINE.md]] Phase 2)
   declare `requires: npm_registry` and the framework injects
   resolved registry URL + auth token into their hook context.
   Capability shape:

   ```yaml
   provides:
     capabilities:
       - name: npm_registry
         version: 1.0.0
         data:
           # Both URLs always populated; consumers pick by vantage.
           # External: what reaches the cache from outside the LAN
           # (via firewall NAT). Internal: direct to the container,
           # for consumers on the customer LAN that would otherwise
           # need hairpin NAT. See decision 10 for the split-horizon
           # DNS that backs these.
           url_external: https://npm.${self:fqdn}
           url_internal: https://npm-internal.${self:fqdn}
           # Whether read access requires a token. Default false
           # (it's a mirror); flip true for paranoid setups.
           public_read: $self:public_read
           # Scopes this cache node will accept publishes for. The
           # `managed_scope` ensure (below) extends this list when a
           # consumer module declares it needs to publish a scope
           # not yet on the list.
           allowed_publish_scopes: $self:allowed_publish_scopes
         functions:
           - issue_publish_token
           - revoke_publish_token
         ensures:
           - id: managed_scope
             description: >-
               Add an npm scope (e.g. `@celilo`) to the set this
               cache node accepts publishes for. Fires the
               cross-module config-interview when a consumer
               declares a `requires.capabilities[name:
               npm_registry].scope` that isn't already in the
               cache node's allowed_publish_scopes list.
             inputs:
               - kind: append_to_array
                 target: config.allowed_publish_scopes
             post: redeploy_self
   ```

   The two `function`s let consumers mint and revoke short-lived
   publish tokens on demand. The runner's per-job token is minted
   at deploy time (or at job-start, if we wire that path), scoped
   to the consumer's npm scopes, and revoked when the consumer
   module is uninstalled.

<!--COMMENT
Great. agreed.
-->
10. **Split-horizon DNS via two hostnames.** Mirror the same
    pattern forgejo uses for `git-ssh.<fqdn>` ([[v2/CI_PIPELINE.md]]
    follow-up; landed 2026-05-26):
    - `npm.<forgejo_fqdn-style-name>` — external. dns_registrar
      registers it pointing at the firewall public IP. External
      `bun publish` hits the firewall, DNAT to caddy, caddy
      reverse-proxies to the cache.
    - `npm-internal.<…>` — internal. dns_internal registers it
      pointing at the cache container's IP directly. Internal
      consumers (the Forgejo Actions runner, the operator's
      laptop on the LAN, other celilo machines in app/secure/
      internal zones) hit the cache without hairpin NAT.

    Manifest requires both `dns_registrar` AND `dns_internal`
    (the latter as `optional` per the dns_internal access-control
    pattern we discovered with forgejo — see commit `f730c47`).
    Cache node setup hook calls registerHost / registerRecord for
    both names, mirroring `modules/forgejo/scripts/setup.ts`.

    Caddy serves both names with the same reverse-proxy backend
    (the cache container's :3000 or similar) — clients hit
    different IPs but the cache process is single. No protocol
    difference between internal and external paths.

<!-- COMMENT
Yes, of course.
-->

11. **Bootstrap chicken-and-egg.** A fresh celilo machine fetches
    `@celilo/cli` from npmjs.com via the existing `install.sh`. If
    `install.sh` pointed at the cache node from the first byte,
    operators couldn't bootstrap a machine before the cache node
    was deployed — and they can't deploy the cache node without a
    machine. The fix:
    - **`install.sh` stays npmjs-bound, permanently.** It's the
      cold-start path; trusting npmjs for the FIRST install on a
      brand-new machine is acceptable (no worse than the status
      quo, plus operators can verify the installed `@celilo/cli`
      binary's integrity hash against a known-good list before
      doing anything else).
    - **Deployed modules that need npm at runtime** (Forgejo
      Actions runner, anything else) get `.npmrc` written by their
      Ansible role from the `npm_registry` capability data. They
      use the `url_internal` value to avoid hairpin NAT.
      (Follow-on: this fleet-wide `.npmrc` distribution could
      eventually be a base-module aspect, mirroring the
      knot-unbound-internal pattern we landed for internal DNS —
      see commit `556eda4`. Out of scope for v1.)
    - **The cache node itself bootstraps from npmjs** on its first
      deploy (it has to fetch its own dependencies). Subsequent
      deploys could pull through a peer cache (decision 6) if the
      operator has one. v1: just go to npmjs on the cache node's
      own machine.

    Deliberately NOT in v1: rewriting the operator's `~/.npmrc`
    during `celilo system init`. Not useful yet — operators who
    want to point their laptop at the cache can edit .npmrc
    themselves. Revisit if this becomes painful.

12. **Runner-driven publish flow.** When a Forgejo Actions workflow
    publishes (the `bun run publish` step at the end of
    `.forgejo/workflows/publish.yml`):
    - The runner module's manifest declares `requires.capabilities:
      [{name: npm_registry, scope: "@celilo"}]`. At deploy time the
      framework runs the `managed_scope` ensure to add `@celilo` to
      the cache node's `allowed_publish_scopes` (no-op on
      re-deploy).
    - The runner's deploy hook calls `npm_registry.issue_publish_token`
      to mint a per-runner publish token scoped to `@celilo`. The
      token lands in the runner's secrets store as
      `npm_publish_token`.
    - The runner's Ansible role writes `/etc/forgejo-runner/.npmrc`
      with `//npm-internal.<fqdn>/:_authToken=$NPM_PUBLISH_TOKEN`
      and `@celilo:registry=https://npm-internal.<fqdn>`. Workflow
      jobs inherit this via the bind-mount the runner sets up for
      job containers.
    - The workflow runs `bun run publish` (the existing
      [[v2/PUBLILO_CLI.md]] entry point). publilo reads the
      registry target from .npmrc, publishes to the cache, and the
      cache applies forwarding policy per decision 8.
    - On module uninstall (or runner-decommission), the on_uninstall
      hook calls `npm_registry.revoke_publish_token` to invalidate
      the token. Same idempotency pattern as forgejo's OIDC client.


    This means a complete CI publish flow stays inside the lab:
    runner → cache (internal DNS) → eventually npmjs (external,
    via cache node's upstream credential). The runner never needs
    direct npmjs credentials.

<!-- COMMENT
Yes, exactly
-->

## End-to-end CI publish scenario (the use case this section unlocks)

A worked example, end to end, of what the cele2e e2e test should
exercise once the cache node + runner are both deployable. Numbered
so the test stages have a 1:1 mapping.

1. **Operator pushes a feature branch to forgejo.** PR opens with a
   tag-version bump in `apps/celilo/package.json`.
2. **Forgejo's webhook fires the test workflow.** Runner picks it
   up; runs `bun test src/` + `bun run test:integration` inside a
   bun-ready container. PASS.
3. **PR is merged to main.**
4. **The publish workflow fires.** Runner picks it up.
5. **Runner has `.npmrc` already configured** (decision 12) pointing
   at `https://npm-internal.<fqdn>` with the runner's publish
   token. The workflow runs `bun run publish` — invoking
   `scripts/publish.ts`, which generates a `publish_set_id` and
   loops through all `@celilo/*` packages, publishing each with
   that header (decision 8).
6. **Cache node receives N publishes with matching set IDs.** Holds
   the alphas back (decision 8 hold-alphas policy). Stores each
   tarball with the integrity hash + the publish_set_id metadata.
7. **Cache node emits one build-bus event per package** (`publish.
   npm.alpha.@celilo/cli@1.2.3-alpha.0`, etc — see
   [[v2/BUILD_BUS.md]]).
8. **The celilo-website module's Forgejo Actions runner is
   subscribed** to `publish.npm.alpha.@celilo/*` events on the
   build bus. It receives the publish event and starts a
   downstream verification job: `bun add @celilo/cli@1.2.3-alpha.0`,
   rebuilds the website, runs its own test suite against the new
   alpha. (Picked celilo-website as the poster-child consumer
   because it lives in this repo and the cele2e suite can drive
   it end-to-end. lunacycle is an external third-party consumer
   in production but isn't usable as the test reference.)
9. **Verification passes.** celilo-website's runner files a
   `verify.passed` signal back at the cache node (via the Phase 5
   `PATCH /signal/<pkg>@<version>` endpoint). For the e2e test,
   the same celilo-website module would file this signal too.
10. **Operator runs `celilo publish --promote @celilo/cli`**
    ([[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]]). This tells the cache
    node: forward the held publish_set as a real version (without
    the `-alpha.N` suffix) to npmjs.com.
11. **Cache node forwards all N packages atomically to npmjs.com.**
    Workspace-bundle atomicity guarantees the operator's downstream
    consumers see the new version on npmjs as a complete set —
    never half-published.

This is the loop that closes "you can ship a release without ever
touching npmjs.com from a developer machine." The cache node is the
load-bearing piece in the middle.

## Implementation Plan (sketch)

**Phase 1 — Pass-through cache.**
- `modules/npm-cache-node/` skeleton with manifest, Ansible role,
  Caddyfile (TLS via Pebble in test / Let's Encrypt in prod).
- Manifest declares `requires.capabilities: [public_web,
  dns_registrar, dns_internal (optional), firewall]`. Setup hook
  registers `npm.<fqdn>` (external) and `npm-internal.<fqdn>`
  (internal) per decision 10 — same shape as forgejo's setup
  hook for `git-ssh.<fqdn>`.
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

**Phase 3 — Write-through publish.** *Split into two independently-shippable
deliverables. 3.1 is prioritized: it makes the cache a private registry the
fleet publishes `@celilo/*` to, with zero npmjs involvement. 3.2 adds the
upstream-forwarding gateway on top, and can land much later (or never, for
operators who only want a private registry).*

**Phase 3.1 — Private fleet registry (PRIORITIZED, standalone deliverable).**
Goal: `celilo publish` ships `@celilo/*` to the cache, and any fleet machine
with `.npmrc` → the cache resolves those packages. No forwarding to npmjs.
- Add a `PUT /<pkg>` endpoint (the standard npm publish protocol) that accepts
  tarballs from authenticated publishers.
- **Local-origin storage**, distinct from cached-upstream tarballs — a locally
  published `@celilo/cli@1.2.3` is authoritative, never re-validated against or
  overwritten by npmjs.
- **Serve local before upstream.** On `GET` packument, build/serve a packument
  from local-origin versions (merged over upstream for the same name, if the
  name also exists on npmjs — local wins). On `GET` tarball, serve the local
  copy. So `bun add @celilo/cli` from a fleet machine resolves to the locally
  published version.
- **Publish auth.** A `publish_tokens` secret (SHA-256 token model, same as
  `packages/registry-server/src/auth.ts`). Writes require a valid token; reads
  follow `public_read`. *Static operator token only — on-demand token
  minting/revocation is the `npm_registry` capability (Phase 4), not needed to
  self-publish.*
- **PUBLILO target.** `celilo publish` points `bun publish --registry` at the
  cache for `@celilo/*` (per [[v2/PUBLILO_CLI.md]] decision 10). This is the
  path that actually gets `@celilo/*` onto the cache.
- Explicitly OUT of 3.1: forwarding to npmjs, hold-alpha/debounce policy,
  publish-set atomicity, the `npm_registry` capability, the runner-driven flow.
  Those are 3.2 / Phase 4.

**Phase 3.2 — Upstream-forwarding gateway (write-through to npmjs).** Built on
3.1 once a real need to relay outward exists.
- Apply forwarding policy (debounce / hold-alpha / etc. per decision 8). On
  policy-pass, push to npmjs.com using the configured upstream credential.
- Store forwarding state per `<pkg>@<version>` so the cache knows whether each
  version is local-only or also-on-npmjs.
- Honor the `npm-publish-set-id` header (decision 8) — group publishes with the
  same ID into atomic forwarding units. (Header mechanism still unresolved —
  see Follow-on #1.)

**Phase 4 — `npm_registry` capability.**
- Implement the capability per decision 9. Functions
  (`issue_publish_token`, `revoke_publish_token`) live alongside
  the publish endpoint in the cache-node server. The capability
  data (`url_external`, `url_internal`, `allowed_publish_scopes`)
  is generated by setup.ts from module config and emitted into
  the celilo capability table.
- Implement the `managed_scope` ensure interview so consumer
  modules can extend the cache node's allowed scope list at
  deploy time.
- Smoke test: a fake consumer module declaring `requires:
  npm_registry, scope: '@test'` should trigger the ensure on
  first install if `@test` isn't already in the cache's list.

**Phase 5 — Peer chaining.**
- Add `upstream: <list>` config support to the proxy (a cache node can
  pull-through-via another cache node before falling back to npmjs).
- Verify integrity hashes are preserved through the chain.

**Phase 6 — Validation-signal endpoint.**
- Add the `PATCH /signal/<pkg>@<version>` endpoint for downstream
  consumers to file `verify.passed` / `verify.failed`. See
  [[v2/BUILD_BUS.md]] for the signal flow.
- Forwarding policy can read accumulated signals to decide
  promote-to-real timing.

**Phase 7 — LLM scan (optional).**
- Background pass that runs an LLM over newly-fetched tarballs to
  flag suspicious patterns. Out of scope until v1-6 are in production.

(Phase 4 used to be peer chaining; renumbered. The `npm_registry`
capability got promoted to Phase 4 because the Forgejo Actions
runner blocks on it — peer chaining is a v2 nicety.)

## Testing Strategy

End-state target: full coverage of the CI scenario above. The cele2e
test file `modules/npm-cache-node/e2e/npm-cache-deploy.test.ts`
should walk these stages.

### Foundational stages (cache by itself)

1. **Prerequisites.** Boot network. Deploy
   namecheap → iptables → caddy → knot-unbound-internal →
   npm-cache-node. Verify the cache process is up.
2. **`npm_registry` capability registered.** Query celilo's
   capability table; assert `npm_registry@1.0.0` exists with both
   `url_external` and `url_internal` populated.
3. **External cache pass-through.** From `fw-ext`: configure a
   throwaway `.npmrc` pointing at `npm.<domain>` (external);
   `bun add chalk@5.3.0` (or any small public package). Verify
   (a) bun reports the install succeeded, (b) the cache node has
   `chalk-5.3.0.tgz` on disk, (c) the cache node logged ONE
   upstream fetch.
4. **Cache hit, no upstream call.** Same install on a different
   container (or after clearing `~/.bun`); assert the cache node
   logs ZERO additional upstream fetches.
5. **Internal cache pass-through.** From `management`: configure
   `.npmrc` pointing at `npm-internal.<domain>`; install the same
   package. Verify it works without traversing the firewall (probe
   firewall counters before/after to assert no extra packets on
   the external NAT path).
6. **Upstream-down resilience.** Break the upstream link via
   `iptables` (block egress to `npmjs-sim`); attempt to install a
   cached package. Should succeed from cache. Attempt to install
   an UNCACHED package. Should fail loudly (not silently serve a
   stale or wrong version).

### CI publish stages (the use case)

7. **Forgejo Actions runner deploy.** Deploy
   `modules/forgejo-actions-runner` (CI_PIPELINE Phase 2; not
   yet built). Verify its `/etc/forgejo-runner/.npmrc` points at
   `https://npm-internal.<fqdn>` with a valid publish token, and
   the cache node's `allowed_publish_scopes` includes `@celilo`
   (from the `managed_scope` ensure firing during runner deploy).
8. **Workflow-driven publish (alpha hold).** Run a synthetic
   workflow inside the runner that builds a `@celilo/dummy@0.1.0-alpha.0`
   tarball and runs `bun run publish`. Verify (a) the cache node
   accepts the publish, (b) the held-alpha policy keeps it on the
   cache only, (c) `bun add @celilo/dummy@0.1.0-alpha.0` from
   `management` (LAN-internal) succeeds, (d) the same install from
   `fw-ext` after configuring `.npmrc` against the public name ALSO
   succeeds, (e) npmjs-sim has NOT received the publish (held-alpha
   policy at work).
9. **Build-bus event emission.** Assert one
   `publish.npm.alpha.@celilo/dummy@0.1.0-alpha.0` event landed on
   the bus (subscribe a test consumer ahead of time).
10. **Downstream verify signal.** PATCH a `verify.passed` signal at
    the cache node for the alpha. Verify it's recorded.
11. **Promote → upstream forward.** Run `celilo publish --promote
    @celilo/dummy` (or whichever shape lands per PUBLILO_CLI). The
    cache should send the held-alpha as a real version (no alpha
    suffix) to `npmjs-sim`. Assert npmjs-sim received the tarball.
12. **Workspace-bundle atomicity.** Re-run with a multi-package
    publish (synthesize `@celilo/dummy` + `@celilo/dummy-utils`
    sharing one `publish_set_id`). Verify both are held on the
    cache, both forward together on promote, neither forwards in
    isolation. Break the upstream mid-forward (kill npmjs-sim
    after the first package) and verify the cache catches the
    failure and stops — operator gets a clear error, not a half-
    pushed set.

### Security stages

13. **Security scan happy path.** Plant a known-bad package
    version in the cache; trigger the scan; assert (a) the tarball
    moves to `.quarantine/`, (b) a
    `npm.cache.quarantine.<pkg>@<version>` bus event fires.
14. **Quarantine serves loud failure.** After step 13, attempt
    `bun add` for the quarantined version. Should get an explicit
    error from the cache, not a 404 ("looks like cache miss, fall
    through to upstream"); the operator must be alerted to the
    compromise, not silently routed around it.

### Vantage notes

The CI scenarios (stages 7-12) require the Forgejo Actions runner
module to be deployable. That module is its own design doc
(CI_PIPELINE Phase 2). Until then, stages 1-6 + 13-14 are doable
standalone — they cover the cache as a read-mirror + as a security
boundary. Stages 7-12 ship in lockstep with the runner.

## Critical Files (when this exists)

**New (eventual):**
- `modules/npm-cache-node/manifest.yml` — module declaration with
  `provides.capabilities: [npm_registry]` and `requires:
  [public_web, dns_registrar, dns_internal (optional), firewall]`.
- `modules/npm-cache-node/server/` — the proxy + publish code.
- `modules/npm-cache-node/scripts/setup.ts` — on_install hook;
  mirrors `modules/forgejo/scripts/setup.ts` for the public_web +
  firewall + dns_registrar + dns_internal wiring. Adds capability
  function implementations (`issue_publish_token`,
  `revoke_publish_token`) and `managed_scope` ensure handler.
- `modules/npm-cache-node/ansible/` — install + service config.
- `packages/capabilities/src/npm-registry.ts` — TypeScript shape of
  the `npm_registry` capability (interface + request/response
  types) for consumers to import.
- `packages/e2e/simulators/npm-cache-node/` — e2e simulator.
- `modules/forgejo-actions-runner/` — separate module per
  [[v2/CI_PIPELINE.md]] Phase 2; consumes `npm_registry`.

**Modified:**
- `apps/celilo/src/cli/commands/system-init.ts` — write `~/.npmrc`
  pointing at the cache node's `url_external` when one is deployed
  (per decision 11). On systems without a deployed cache node,
  leave `.npmrc` alone (defaults to npmjs.com).
- `apps/celilo/src/install.sh` (or wherever it lives) — explicitly
  document that it stays npmjs-bound for cold-start. Comment block
  pointing at decision 11 of this doc.
- `packages/capabilities/src/capability-registry.ts` — add
  `npm_registry` to the registry.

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
  publish protocol" — Phase 3 verifies. Confirmed direction; no
  blocker on starting implementation.

## Follow-on items (deferred, post-v1)

Not blocking implementation. Captured here so they're not lost.

- **Workspace-bundle atomicity via header is uncertain.** bun's
  publish HTTP path may or may not let us add an `npm-publish-set-id`
  header per request. If it doesn't, the publish_set_id has to come
  through some other side channel (e.g. `publilo` POSTs the set
  manifest to a sibling cache-node endpoint immediately before/after
  the publish stream). Flagged to revisit after Phase 3 lands and we
  have hands-on experience with bun's publish path.
- **GPG-signed tarballs**: npm doesn't sign by default. Should cache
  nodes optionally re-sign with their own key before serving
  downstream? (Defends against compromised upstream +
  operator-published private packages.) Probably YAGNI; flag for
  reconsideration if a real threat scenario surfaces.
- **Cache invalidation on upstream unpublish**: when npmjs.com
  publishes a version, we cache it, then npm un-publishes (it
  happens — e.g. left-pad). Do we keep serving from cache (we've
  insulated the consumer from a network-level incident) or
  invalidate to track upstream? No strong intuition yet — observe
  behavior in production, decide then.
- **Hot reload of `allowed_publish_scopes`**: the `managed_scope`
  ensure (decision 9) sets `post: redeploy_self`, meaning adding a
  scope requires the cache to redeploy. That's a few seconds of
  publish unavailability. A hot-reload SIGHUP pattern is the
  optimization path; deferred.
- **Aspect-based fleet `.npmrc` distribution**: per decision 11,
  individual modules write their own `.npmrc` from the
  `npm_registry` capability today. Once we have more consumers,
  this could promote to a base-module aspect (mirrors what we
  did for internal DNS in `556eda4`). Not blocking; revisit after
  the 2nd or 3rd consumer module materializes.
- **Storage growth**: full npmjs.com mirror is multi-TB. The cache
  never pre-fetches — only fetches on demand — so size grows with
  use. Operator-monitoring concern, not a design blocker.

## Resolved (was previously open)

- **Token scope granularity**: scope-level for v1 (e.g. token grants
  publish access to all `@celilo/*`). Per-package granularity is a
  later refinement; v1 keeps the operational footprint small.

## Related

- `packages/registry-server/` — the celilo module registry, structurally
  similar but serves a different protocol.
- [[v2/PUBLILO_CLI.md]] — the publish CLI; decision 10 there says
  `celilo publish` targets the cache node by default. This doc
  defines what that target's protocol looks like.
- [[v2/BUILD_BUS.md]] — the cache node emits publish events onto the
  bus (Phase 3 implementation, references this doc's
  `npm.cache.quarantine.*` and `publish.npm.*` shapes).
- [[v2/CI_PIPELINE.md]] — Phase 2's Forgejo Actions runner module is
  the primary consumer of `npm_registry` (decision 9). Sibling docs
  block on each other: runner can't ship until the capability
  exists; the cache node has nowhere to publish from inside the lab
  until the runner exists. Suggested co-development sequence below.
- [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] — the alpha-promotion flow
  that decision 8's hold-alpha policy implements the cache-side
  half of.
- The npm-registry-sim in `packages/e2e/docker/Dockerfile.npm-registry-sim`
  is the closest existing thing in the codebase; the cache node can
  reuse its protocol layer.

## Suggested co-development sequence with the Forgejo Actions runner

Both modules block on each other for full end-to-end testing. To
make forward progress without a giant bang-merge:

1. **Cache node Phases 1-3** (pass-through + scan + write-through)
   land first. Tested with stages 1-6 + 13-14 of the testing
   strategy. The cache node is useful standalone — operator can
   point their laptop's `.npmrc` at it for any `bun add`.
2. **Cache node Phase 4** (`npm_registry` capability) lands. Stage
   2 of the testing strategy starts passing.
3. **Forgejo Actions runner module Phase 1** (basic deploy, no
   workflow execution yet). Declares `requires.capabilities:
   [npm_registry]`. Verifies the ensure interview wires up.
4. **Runner Phase 2** (workflow execution). Now stages 7-12 of the
   testing strategy can run. The full CI publish scenario lights up.
5. **Cache node Phase 5-6** (peer chaining, signal endpoint) land
   in parallel with whichever the operator wants to use next.
6. **LLM scan (Phase 7)** when the rest is stable.
