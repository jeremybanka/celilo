# E2E Test Updates Plan

## Context

This plan captures hygiene fixes, architecture cleanups, and new e2e tests
that came out of the multi-domain DDNS work (see
`apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md`) and the round of
forensics that followed. Each item is a self-contained chunk that can land
on its own.

Each item is labelled `H#` (Hygiene) or `T#` (Test), with a rough effort
estimate. The "Suggested order" section at the bottom proposes a sequence
that lets each PR be small and independently valuable.

---

## Tier 1 — Hygiene (low risk, can land in any order)

### H1. Delete `greenwave.json`

**What.** A one-time output of probing the user's real home router. Sits
at the repo root. Contains real-world data: `admin.example.net`,
`www.example.net`, live router state. No code references it (verified
via `grep -r greenwave.json`).

**Why.** Real-world data shouldn't be in a public source tree as a
default. The file's purpose was diagnostic; it served that purpose months
ago and is now a leak vector.

**Acceptance.** File removed; `grep -rn 'greenwave\.json'` returns zero
hits.

**Effort.** 2 minutes.

---

### H2. Loud warning comments on the `celilo.computer` override (interim, until H6 lands)

**What.** Replace the one-line comments in
`packages/e2e/config/resolver/unbound.conf` and
`packages/e2e/config/routing/resolver-internal-routes.sh` with a
visually-loud block:

```
# ⚠️ celilo.computer is RESERVED for the e2e public-registry container.
#
# Do NOT use celilo.computer as a customer domain in any test. The
# override below makes `celilo module import <foo>`
# work without caddy being deployed first; using the same name for a
# customer site creates a head-on collision (the test's DNS lookup
# resolves celilo.computer → registry container, ACME's HTTP-01
# challenge then 404s on /.well-known/acme-challenge/...).
#
# Once H6 in E2E_TEST_UPDATES.md lands the registry will move to
# `e2e-registry.local` and this override will be deleted.
```

**Why.** The override took an hour of forensics to find when the
cross-domain test first hit it. The block is purely a tripwire for the
next person.

**Acceptance.** Comment block appears verbatim in both files.

**Effort.** 5 minutes. Becomes obsolete once H6 ships — at that point
the override line itself is gone.

---

### H3. Add `net.zone` for proper TLD delegation

**What.** Mirror the existing `com.zone` / `org.zone` for `.net`:

```
$ORIGIN net.
@ IN SOA tld-dns.lab. admin.lab. ( ... )
net.        IN NS   tld-dns.lab.
lunacycle   IN NS   ns1.example.net.
ns1.example.net. IN A 100.64.0.55
```

Then:
- Add `- domain: "net"` to `knot-tld.conf`.
- Add `net. IN NS tld-dns.lab.` (and `tld-dns.lab. IN A 100.64.0.54`) to
  `root.zone`.
- Mount the file in `docker-compose.shared.yml` and the equivalent
  block in `docker-compose-generator.ts`.

**Why.** Today `example.net` only resolves because both unbound configs
have explicit stub-zones bypassing recursion. If anyone deletes those
stubs (cleanup, refactor) or changes comcast-resolver to do proper root
recursion, lookups silently break. The TLD delegation gives us
belt-and-suspenders.

**Acceptance.** Removing the `example.net` stub-zone from
`unbound.conf` (locally, not committed) still resolves
`www.example.net` end to end. (Don't actually remove the stub on land
— keep both.)

**Effort.** 20 minutes.

---

### H4. Slim per-test subdomains out of `iamtheinternet.org.zone`

**What.** Current zone:

```
caddy       IN A    203.0.113.100
www         IN A    203.0.113.100
deathstar   IN A    203.0.113.100
auth        IN A    203.0.113.100
registry    IN A    203.0.113.100
test        IN A    0.0.0.0
@           IN A    0.0.0.0
```

Drop `caddy`, `deathstar`, `auth`, `registry`, `test`. Keep `@`, `ns1`,
`www`. Same shape going forward for `example.net.zone` and any future
test zones.

**Why.** Every new test that picks a unique subdomain has been adding a
line here. The static seeds get DDNS-overwritten at runtime, so they're
load-bearing only for the brief window before DDNS runs — which means
they're essentially decoys. The accretion makes the file look meaningful
and couples zone-file maintenance to test additions.

**Dependency.** Should land with H5 (zone-scrub between tests). Without
H5, a previous test's DDNS-written subdomain leaks into the next test's
state.

**Acceptance.** Existing tests still pass after slimming. (DDNS creates
the entries dynamically; the static seeds were just tutorial.)

**Effort.** 30 minutes including a confirmation test run.

---

### H5. Test harness scrubs DNS zone files between tests

**What.** Before each test starts (or after each finishes — TBD), copy
slim "template" zone files (from H4) over the live ones inside the
`namecheap-dns` container, then `knotc zone-reload`. Templates live at
`packages/e2e/config/dns/templates/<domain>.zone`. The runtime files
under `/config/<domain>.zone` get reset.

```
config/dns/
  templates/
    iamtheinternet.org.zone   # slim baseline (just @, ns1, www)
    example.net.zone        # slim baseline
  iamtheinternet.org.zone     # → bind-mounted ro from templates/ at start
  example.net.zone          # ditto
```

Implementation lives in `packages/e2e/src/container-manager.ts` next to
the existing setup orchestration. The scrub fires before each test by
default; tests can opt out (e.g., for `--reuse` debugging).

**Why.** Two benefits:
1. Tests don't share DNS state — a flake in test A doesn't pollute B.
2. `--keep` users get a clean baseline each run, not the accumulated
   DDNS-written records from every test that's ever run.

**Acceptance.** Run `cele2e run caddy-direct-internet` then
`cele2e run caddy-custom-hostname --keep`; inspect the kept namecheap-dns
container — `iamtheinternet.org.zone` should reflect ONLY the second
test's DDNS writes, not the first.

**Effort.** 1–2 hours. The non-trivial bit is deciding scrub timing
(before-test vs after-test) and how it interacts with `--reuse`.

---

## Tier 2 — Architecture cleanups (medium-size, land separately)

### H6. Move e2e registry off `celilo.computer`

**What.** Pick an unambiguously-internal hostname for the e2e registry
container. Proposed: `e2e-registry.local`. Then:

- `packages/e2e/src/docker-compose-generator.ts`: change
  `CELILO_REGISTRY_URL: 'http://celilo.computer'` (in the management
  service env) to `http://e2e-registry.local`.
- `packages/e2e/config/resolver/unbound.conf`: replace
  `local-data: "celilo.computer. IN A 100.64.0.56"` with
  `local-data: "e2e-registry.local. IN A 100.64.0.56"`.
- `packages/e2e/config/routing/resolver-internal-routes.sh`: same swap.
- Delete H2's warning block (no longer needed).
- Tests that import modules from the e2e registry should keep working
  with no change — `celilo module import <name>` resolves the registry
  URL through the same configured-registry plumbing regardless of which
  hostname backs it.

**Why.** `celilo.computer` is the user's real production registry
hostname. Reserving it inside the e2e simulator collides with using it
as a regular customer domain (which is exactly what the cross-domain
test wanted to do). An internal hostname has zero collision surface.

**Risk surface.** The celilo CLI's *production* default registry URL is
`https://celilo.computer/registry` (in `apps/celilo/src/cli/index.ts`
help text). H6 only changes the *test-harness* override, not the
production default. Tests already opt in to the override via the
`CELILO_REGISTRY_URL` env var passed to the management container.

**Acceptance.** Grep `celilo.computer` in all of `packages/e2e/` returns
zero hits in resolver configs and management env. The cross-domain test
could legitimately reuse `celilo.computer` (we keep it on `example.net`
for fidelity to the user's real prod setup).

**Effort.** 1–2 hours.

---

### H7. Single source of truth for simulator container IPs

**What.** Today the IPs `100.64.0.{53,54,55,56,57,100}` are hand-typed
across:
- `docker-compose.shared.yml`
- `docker-compose-generator.ts`
- `config/dns/iamtheinternet.org.zone` (and example.net, celilo.computer)
- `config/dns/com.zone`, `org.zone`, `root.zone`
- `config/resolver/unbound.conf`
- `config/routing/resolver-internal-routes.sh`

Renumbering one means tracking down all of them. Proposed:

```
# packages/e2e/config/simulator-ips.env
SIM_ROOT_DNS=100.64.0.53
SIM_TLD_DNS=100.64.0.54
SIM_NAMECHEAP_DNS=100.64.0.55
SIM_REGISTRY=100.64.0.56
SIM_ISITUP=100.64.0.57
SIM_PEBBLE=100.64.0.100
```

- Compose files: use `${SIM_NAMECHEAP_DNS}` etc. (docker-compose
  natively supports env interpolation).
- Resolver configs: generated at container startup from a template
  (extends `resolver-internal-routes.sh`'s existing pattern).
- Zone files: hardest case — Knot zone format doesn't interpolate. Two
  options:
  - (a) Generate zones from templates at container startup.
  - (b) Keep the duplication, add a CI sanity check that all
    zone-file IPs match the env (one shell script in CI).

(a) is cleaner; (b) is a one-day-vs-half-day tradeoff.

**Why.** Self-explanatory. Also makes adding a new simulator container
a 2-line change instead of an 8-file change.

**Priority.** Annoying-not-broken. Worth doing when we add the next
simulator (or for a routine cleanup pass).

**Effort.** Half-day for option (a), 1–2 hours for option (b).

---

## Tier 3 — New e2e tests (each is a self-contained file)

### T1. `on_uninstall` round-trip — split into three sub-items

When investigating T1 we found that `module remove` does NOT currently
invoke any module's `on_uninstall` hook. The hook is documented (in the
manifest schema, in `hooks/types.ts`'s `HookName` union, in
`apps/celilo/src/manifest/contracts/v1.ts`), and authentik already ships
a `scripts/teardown.ts` that *expects* to be invoked — but
`apps/celilo/src/cli/commands/module-remove.ts` only does
infrastructure destruction (terraform destroy), DNS deregistration,
IPAM deallocation, and the row delete. The hook is dead code today.

So T1 is actually three pieces, landed in order:

#### T1a. Wire `on_uninstall` into `module remove` (framework gap)

**Files.**
- `apps/celilo/src/cli/commands/module-remove.ts` — call the hook
  before deleting the module row (and before terraform destroy if we
  decide that's the right order).
- Probably a new helper in `apps/celilo/src/hooks/` that loads + invokes
  a single hook script the same way deploy's executor does (capability
  loader path, secrets injected, logging wrapped). Most of the
  scaffolding already exists for `on_install`; this is generalizing it
  to `on_uninstall`.

**Open questions to settle before implementing.**
- *Before or after `terraform destroy`?* on_uninstall typically wants
  the machine still up so it can talk to remote services; favour
  before.
- *Failure semantics.* If on_uninstall throws, do we still proceed with
  removal? Operators removing a broken module probably want
  best-effort cleanup, not a hang. Probably: log the error, prompt
  unless `--force`, continue.
- *Capability availability.* on_uninstall sees the same capabilities
  on_install saw. If a dependency is already removed, optional
  capabilities surface as undefined — teardown scripts should be
  defensive (authentik's already is).

**Acceptance.** Integration test: import + deploy authentik, then
`module remove authentik`, assert `web_routes` table has no rows for
authentik (proving its teardown ran and called
`public_web.unregister_routes()`).

**Effort.** 3–4 hours.

---

#### T1b. Add `modules/caddy/scripts/teardown.ts`

**Files.**
- `modules/caddy/scripts/teardown.ts` — new script.
- `modules/caddy/manifest.yml` — register `on_uninstall: ./scripts/teardown.ts`.
- `modules/caddy/scripts/teardown.test.ts` — unit tests with mocked
  capabilities.

**What it does.**
- Calls `firewall.unexposeService({ internalIp, ports: [80, 443] })`
  to remove the DNAT + FORWARD rules iptables installed during deploy.
- Resets `/etc/caddy/Caddyfile` to the bootstrap (or just stops the
  service — whichever leaves the next deploy in a clean state).
- Stops + disables the caddy systemd unit.
- Drops `/var/lib/caddy/.local/share/caddy/certificates/` so a redeploy
  doesn't reuse stale certs.

The script follows authentik's teardown.ts shape: `defineHook` with
`hook: 'on_uninstall'`, optional capabilities listed in `optional: ['firewall']`.

**Acceptance.** Unit tests cover: firewall present (calls
unexposeService once with [80,443]), firewall absent (logs warning,
continues), systemd ssh failure (logs warning, continues — we want
best-effort).

**Depends on.** T1a — until on_uninstall is actually invoked, this
script is dead code.

**Effort.** 1–2 hours.

---

#### T1c. E2E uninstall round-trip

**File.** `modules/caddy/e2e/caddy-uninstall.test.ts`.

**Test outline.**
```ts
deploy namecheap + iptables + caddy
verify https://www.iamtheinternet.org responds OK from fw-ext
celilo module remove caddy --force
assert state has been cleaned:
  - no DNAT rule for caddy's port 80/443 on fw-main
    (`iptables -t nat -L -n` returns no entries to 10.226.10.10:80|443)
  - caddy systemd service stopped (or container shut down)
  - /var/lib/caddy/.local/share/caddy/certificates/ is empty
  - public DNS for www.iamtheinternet.org is unchanged
    (DDNS records persist by design — note this in the test)
re-deploy caddy from scratch
verify cert re-issuance succeeds and HTTPS works again
```

**Why.** Symptoms of a broken uninstall (orphaned DNAT, stale Caddyfile
entries, dangling certificates) are subtle and only show up the *next*
time you deploy. T1c makes them loud immediately, end-to-end.

**Depends on.** T1a + T1b.

**Effort.** 3–4 hours. Trickiest part is writing precise "should be
zero" assertions — needs a clean spec for what state survives.

---

### T2. Cross-module ensure interview — automating the interactive path

**Decision: drive this from `apps/celilo/test-integration/`, not from
the e2e suite.** The interview is logic-shaped (config-driven decision
tree, prompts user, mutates state, redeploys), not
infrastructure-shaped. The e2e suite's job is "everything wired up
correctly across containers"; the interview belongs in integration
tests.

There's already a working pattern at
`apps/celilo/test-integration/interactive-prompts-example.test.ts`
(referenced in CLAUDE.md). It uses `CLIContext` to drive the celilo CLI
as a child process and respond to `@clack/prompts` programmatically.

**File.** `apps/celilo/test-integration/cross-module-ensure-interview.test.ts`.

**Test outline.**
```ts
import namecheap with domains=["iamtheinternet.org"]
import caddy
module config set caddy hostnames '["foo.example.net"]'
module deploy caddy   // interactive — no --no-interactive
expect prompt: "Add example.net to namecheap.domains?"
respond: yes
expect prompt: "Namecheap DDNS password for example.net:"
respond: test789
assert:
  - namecheap.domains is now ["iamtheinternet.org", "example.net"]
  - namecheap.ddns_passwords now has example.net key
  - namecheap was redeployed (capability registry shows newer revision)
  - caddy deploy completed successfully
```

**Alternatives considered (rejected):**
- *Pty + expect for full e2e.* Faithful but brittle — every prompt-text
  drift breaks the test, and timing is finicky in containers.
- *`--scripted-answers <file>` flag.* Mechanical and reliable but tests
  a special path, not the real interactive code.

The integration-test approach exercises the real interactive code, and
the existing harness already handles it.

**Why.** This is the headline workflow of commit `18772d8`
(cross-module config interview). We currently exercise it by absence —
`--no-interactive` always succeeds in tests because we pre-populate
everything. T2 proves it actually works when invoked.

**Effort.** 4–6 hours. Bulk is in matching prompt patterns and writing
the assertions about post-state.

---

### T3. Capability ABI mismatch

**File.** `apps/celilo/test-integration/capability-abi-mismatch.test.ts`
(integration, not e2e — this is a startup/import-time check).

**Test outline.**
```ts
import a hand-crafted module manifest declaring requires.dns_registrar version 5.0.0
import namecheap (which provides 4.0.0)
attempt module deploy → assert refusal with clear, actionable error citing:
  - the requiring module
  - the version it asks for (5.0.0)
  - the version actually present (4.0.0)
  - what to do about it
```

**Why.** The `dns_registrar 4.0.0` cut from this round was a hard break.
Future capability bumps will be similar. T3 is a regression guard that
the framework refuses mismatched versions loudly, not silently.

**Effort.** 2 hours.

---

### T4. Idempotent re-deploy

**File.** Either a stage in T1 or a standalone
`apps/celilo/test-integration/idempotent-redeploy.test.ts`.

**Test outline.**
```ts
deploy caddy → success
deploy caddy again (no config changes) → success, exit 0, no errors
state-diff between the two runs should be empty:
  - same Ansible `changed=N` count (ideally 0 on the second run)
  - no new capability registrations
  - no new ipam allocations
  - same Caddyfile contents
```

**Why.** "Re-running a deploy should be safe" is one of those
contracts that's easy to break with a single `iptables -A` (instead of
`-A` with idempotence check) and subtle — the only symptom is a
slowly-corrupting state. Pairs naturally with T1.

**Effort.** 2–3 hours, mostly defining what "no state change" means
precisely.

---

### T5. Mid-life config delta

**File.** Standalone, or stage of T1/T4.

**Test outline.**
```ts
deploy caddy with hostnames=["www.iamtheinternet.org"]
verify https://www.iamtheinternet.org works
verify https://api.iamtheinternet.org does NOT work
module config set caddy hostnames '["www.iamtheinternet.org","api.iamtheinternet.org"]'
module deploy caddy
verify both hostnames work
```

**Why.** A common operator workflow ("I added a hostname; redeploy")
that we don't test. If a deploy step caches its inputs and skips when
"nothing changed", a config delta that *should* trigger a Caddyfile
rewrite gets dropped silently.

**Effort.** 2 hours. Pairs with T4.

---

### T6. Multi-instance of a single capability

**File.** `e2e/tests/multi-service-firewall.test.ts` (or extend
`full-stack-pipeline.test.ts`).

**Test outline.**
```ts
deploy iptables + caddy   # caddy calls firewall.exposeService for 80, 443
deploy authentik          # authentik calls firewall.exposeService for, e.g., 389 (LDAP outpost)
verify from fw-ext:
  - caddy still serves on 443
  - authentik's LDAP port reachable through DNAT
  - both DNAT rules are present in `iptables -t nat -L`
```

**Why.** Today nothing explicitly proves that a *second*
`firewall.exposeService` call doesn't trample the first's rule. The
full-stack-pipeline test deploys both caddy and authentik but doesn't
externally probe authentik's directly-exposed port — only what Caddy
proxies.

**Priority.** Lower — defensive against a class of bug that hasn't been
seen. Worth landing if we accumulate modules that expose multiple
ports for different reasons (e.g., authentik's LDAP outpost, a
mail-relay's SMTP).

**Effort.** 2–3 hours.

---

## Suggested order

A landing sequence where each PR is independently valuable and small:

| # | Item | Tier | Effort |
|---|------|------|--------|
| 1 | H1 (delete greenwave.json) | hygiene | 2 min |
| 2 | H2 (loud comments on celilo.computer override) | hygiene | 5 min |
| 3 | T1a (wire `on_uninstall` into `module remove`) | framework fix | 3–4 h |
| 4 | T1b (caddy teardown script) | module | 1–2 h |
| 5 | T1c (e2e uninstall round-trip) | test | 3–4 h |
| 6 | H6 (move registry off celilo.computer) | refactor | 1–2 h |
| 7 | H4 + H5 (slim zones + harness scrub) | hygiene | 1.5–2.5 h |
| 8 | H3 (net.zone) | hygiene | 20 min |
| 9 | T3 (ABI mismatch) | test | 2 h |
| 10 | T2 (interview integration test) | test | 4–6 h |
| 11 | T4 + T5 (idempotency + mid-life delta) | test | 4–5 h |
| 12 | H7 (sim IPs SoT) | refactor | 4 h |
| 13 | T6 (multi-instance) | test | 2–3 h |

Rationale for the order:
- H1 and H2 are 7 minutes total; clear them first.
- T1a-c land in dependency order: framework wiring → caddy script →
  e2e test. T1a alone has standalone value (turns authentik's
  teardown.ts from dead code into something that runs).
- H6 unblocks future use of `celilo.computer` and obsoletes H2.
- H4 and H5 should land together — H4 alone makes earlier tests' DDNS
  writes leak into later tests if the harness doesn't scrub.
- H3 is small but easier to verify after H4/H5 settles.
- T3 is small; T2 is bigger but well-scoped.
- T4/T5 pair naturally.
- H7 and T6 are nice-to-haves — land when convenient.