# E2E install.sh Verification

## Context

The published "first-touch" install path for Celilo is:

```
curl -fsSL https://celilo.computer/install.sh | bash
```

This script lives at `modules/celilo-website/site/public/install.sh`. It is the
single piece of code every new user runs. It:

1. Verifies `curl` and `unzip` exist
2. Installs Bun if missing
3. `bun add -g @celilo/cli @celilo/event-bus @celilo/e2e`
4. Optionally runs `celilo system init`

**Today nothing runs this script.** The e2e management container bypasses it
entirely — `Dockerfile.management` does `bun add -g @celilo/cli@0.1.5` directly,
on a pinned version, with a `/celilo` source-mount shim for the dev loop. The
published install.sh therefore has no automated coverage. A typo, a missing
flag, an `apt`-vs-`brew` regression, or a stale package list could all ship and
land on real users before anyone notices.

This design adds e2e coverage for install.sh by simulating the parts of the
public internet it depends on (`celilo.computer`, the npm registry for
`@celilo/*`), then routing `cele2e build-infra` through that simulated install
path so every downstream test boots a management container that was *itself*
provisioned via install.sh.

## User's Vision

> I want to ensure that the documentation in the celilo.computer website is
> correct and always tested. […] I'd like to do some retooling of our e2e test
> environment so that the management server, when it's being set up, uses the
> same script.

Concretely:

- The script under `modules/celilo-website/site/public/install.sh` is the
  artifact under test. We do not modify it to pass the test.
- The simulated environment must be faithful enough that a regression in
  install.sh fails the test. Cheating (stubbing the script, hand-installing
  before invoking it, etc.) defeats the purpose.
- Bringup time matters. Per-test cost should remain at "a few seconds" or less
  — install.sh should run *once per build-infra*, not once per test.

## Design Decisions

### D1. Two new shared-infra simulators on `internet-external`

The simulated install path requires two new containers in shared infra:

| Container | IP | Purpose |
|---|---|---|
| `celilo-website-sim` | `100.64.0.58` | Serves `https://celilo.computer/install.sh` (and the rest of the static site) |
| `npm-registry-sim` | `100.64.0.59` | Hosts `@celilo/*` tarballs that `bun add -g` resolves against |

Both live in `packages/e2e/src/simulator-ips.ts` alongside the existing
simulators. Both are declared in `generateSharedInfraComposeYaml`, not in the
per-test compose generator — they need to outlive a single test.

**We are not deploying these via Celilo modules in this iteration.** The
celilo-website and celilo-registry modules already exist and could in principle
deploy themselves, but doing so creates a chicken-and-egg: install.sh has to
run *before* celilo can deploy anything. A future "Digital Ocean container
service simulator" could break this loop (registry hosted outside the home lab,
brought up before the home lab management station boots). That is explicitly
out of scope here. Tracked as a future improvement, not a blocker.

### D2. Public DNS / firewall fidelity is preserved

`celilo.computer` is a public site, not a customer-deployed one — it is not
behind any home-lab firewall. The honest simulation puts it at a public IP
on `internet-external`. We update both DNS layers:

- `config/dns/celilo.computer.zone` (public, served by `namecheap-dns`):
  `@` and `www` → `100.64.0.58` (the new website-sim's public IP). Removes
  the legacy `100.100.0.100` (customer firewall) value, which only made
  sense back when celilo.computer was used as a stand-in customer domain.
- `config/routing/resolver-internal-routes.sh` (`dns-int`): no override
  needed — public DNS resolves correctly and the destination IP is
  directly routable from `internal` via `fw-isp → fw-ext`.

Rule 1 (no RFC 1918 leaks past the public boundary) and Rule 3 (public IPs
only on `internet-external`/`isp-external`) both hold. **No firewall DNAT
is added.** The existing chicken-and-egg with `iptables.exposeService`
DNAT is unaffected — that's per-test customer-deployed infrastructure;
celilo-website-sim is shared-infra public infrastructure.

`npm-registry-sim` is reached by hostname `http://npm-registry.lab`. The
record is added to `dns-int`'s simulator override block, the same pattern
that makes `e2e-registry.lab → 100.64.0.56` work today.

### D3. HTTPS via Pebble for the website simulator

`celilo.computer` is HTTPS in production. The simulator must serve HTTPS too,
or the test is misleading (a curl regression that breaks redirect handling, or
a TLS-only flag elsewhere, would be missed).

`celilo-website-sim` runs Caddy with the same Pebble-cert pattern that test
caddies already use:

```
{
    acme_ca https://100.64.0.100:14000/dir
    email admin@celilo.computer
}

celilo.computer {
    root * /usr/share/caddy/site
    file_server
}
```

The Pebble runtime CA is already trusted in the management container (see
`management-routes.sh` lines 42–54). No new trust setup needed.

### D4. Minimal hand-rolled npm-compat server

The npm registry simulator implements the **two endpoints** `bun add -g`
actually hits:

- `GET /@celilo/<pkg>` → packument JSON listing versions and tarball URLs
- `GET /@celilo/<pkg>/-/<pkg>-<version>.tgz` → the tarball

That's ~150 LOC, modeled on `packages/registry-server/src/server.ts`. We
reject Verdaccio: the dependency footprint (~150 MB image, full Node app) is
not justified when we only need read endpoints for one scope.

**Tarballs are produced at `cele2e build-infra` time** by running `bun pm pack`
on each workspace package that install.sh references transitively:

- `@celilo/cli` (`apps/celilo`)
- `@celilo/event-bus` (`packages/event-bus`)
- `@celilo/e2e` (`packages/e2e`)
- plus any workspace deps these declare (`@celilo/capabilities`,
  `@celilo/cli-display`, etc.)

A small build script enumerates packages from `bun.lock` / workspace globs,
packs each, and stages the tarballs into the simulator image. The simulator
synthesizes packuments at startup by reading each tarball's `package.json`.

This doubles as a sanity check: any package that fails to pack (missing
files, broken `exports`, unresolved workspace dep) breaks `cele2e build-infra`
loudly, instead of failing months later when someone runs `npm publish`.

### D5. Bun scope override via `~/.bunfig.toml` — no install.sh edits

install.sh runs `bun add -g @celilo/cli @celilo/event-bus @celilo/e2e` exactly
as published. We redirect the resolution by dropping a bunfig at
`/root/.bunfig.toml` in the management base image:

```toml
[install.scopes]
"@celilo" = "http://npm-registry.lab"
```

`@celilo/*` resolves to the simulator. Any other scope (Bun's own `bun-types`,
etc.) goes to real npm via the apt-cache / forward-proxy path that already
works in e2e.

We considered overriding `registry.npmjs.org` in `namecheap-dns` and giving
the simulator a Pebble cert for it — workable, but bunfig is one line of
config vs. a moving part in DNS.

### D6. install.sh runs once, at `cele2e build-infra` time

The biggest design choice. Three options were considered:

**Option A — at docker build time.** Cleanest mental model, but `docker build`
networking does not have access to running compose simulators. Would require
build-time host networking and a separate orchestration step. Not practical.

**Option B — at every container start (in `management-routes.sh`).** Each
test pays ~5–10 s. Predictable. But runs install.sh 30+ times per full test
sweep, all for the same outcome.

**Option C — once, during `cele2e build-infra`, then committed into the
management image.** The build-infra script:

1. Builds all simulator images
2. Brings up shared infra (just the two new simulators are needed for this step)
3. `docker run`s a "vanilla" management container (bun + ca-certs + bunfig,
   no celilo) attached to the shared-infra networks
4. Inside that container, runs:
   ```
   curl -fsSL https://celilo.computer/install.sh | bash -s -- --skip-init -y
   ```
5. `docker commit`s the result as the `celilo-e2e/management` image tag
6. Tears down the builder container

After build-infra: per-test cost is zero. Every test runs an image that was
itself provisioned via install.sh. **This is the chosen approach.**

Tradeoffs:
- `cele2e build-infra` becomes mandatory after touching any workspace package
  (already true for `@celilo/cli` source — this just extends the surface).
  Add to CLAUDE.md trigger list.
- The image's celilo version ≠ what's currently in the source tree if the
  user edits source after build-infra. The existing `/celilo` source-mount
  shim still applies, so the dev loop works the same way it does today.
- A failed install.sh fails build-infra loudly, with the script's own output.
  This is the correct failure mode.

### D7. No changes to the published install.sh

The whole point is that install.sh under test is bit-for-bit the same as
what's served from production. Modifications to make tests easier defeat the
test. The only knobs we use are ones install.sh already exposes: `--skip-init`
and `-y`.

## Implementation Plan

Three phases. Phase 1 is foundation. Phase 1.5 is a standalone test that
exists *before* we touch any existing test path. Phase 2 wires it into
build-infra so every test benefits.

### Phase 1 — Build the simulators

1. **`packages/e2e/src/simulator-ips.ts`** — add `WEBSITE` (`100.64.0.58`)
   and `NPM_REGISTRY` (`100.64.0.59`).

2. **`packages/e2e/docker/Dockerfile.celilo-website-sim`** — Caddy base,
   Caddyfile that serves on `celilo.computer` with Pebble-issued cert,
   `COPY` of `modules/celilo-website/site/dist/` into `/usr/share/caddy/site/`.
   Build prerequisite: `bun run build` in `modules/celilo-website/site/`. The
   `cele2e build-infra` script must run that build before invoking
   `docker compose build`.

3. **`packages/e2e/docker/Dockerfile.npm-registry-sim`** — Bun base, the
   minimal npm-compat server (new file: `packages/e2e/npm-registry-server/`,
   patterned on `packages/registry-server/`). At build time, `bun pm pack`
   each `@celilo/*` workspace package; tarballs land in `/var/lib/npm/`.
   Server reads `/var/lib/npm/*.tgz` at startup and synthesizes packuments.

4. **`packages/e2e/scripts/pack-celilo-packages.ts`** — small script that
   enumerates the workspace packages install.sh references (transitively)
   and runs `bun pm pack` for each, depositing tarballs into a staging
   directory consumed by the simulator's Dockerfile. Wired into
   `cele2e build-infra`.

5. **`packages/e2e/src/docker-compose-generator.ts`** —
   `generateSharedInfraComposeYaml` adds the two services. Both are on
   `internet-external` only.

6. **`config/dns/celilo.computer.zone`** — repoint `@` and `www` from
   `100.100.0.100` (legacy customer-firewall stand-in) to `100.64.0.58`
   (website-sim public IP). Honest simulation: celilo.computer is a public
   site, not a customer-deployed one.

7. **Internal resolver / `dns-int`** — add `npm-registry.lab → 100.64.0.59`
   the same way `e2e-registry.lab → 100.64.0.56` is wired today.

8. **Sanity check script** — a short bash wrapper run by `cele2e build-infra`:
   from a throwaway container on `internal`, verify
   `curl https://celilo.computer/install.sh` returns 200 and the body matches
   the on-disk file. Verify `curl http://npm-registry.lab/@celilo/cli`
   returns a parseable packument. Fails build-infra if either is broken.

### Phase 1.5 — Standalone install.sh smoke test

This phase **does not modify any existing test or the management Dockerfile**.
It adds one new test that proves the simulated install path works
end-to-end, in isolation. If this test passes, Phase 2 is safe to roll out.

1. **`packages/e2e/tests/install-sh.test.ts`** — single test:
   - Spin up shared infra (no per-test compose; this test only needs the
     two new simulators plus DNS/firewall path).
   - Launch a fresh **vanilla management** container — same as the regular
     management base but with the `bun add -g @celilo/cli@0.1.5` line and the
     shim removed. Achieved via a build arg (`MANAGEMENT_VARIANT=vanilla`)
     in `Dockerfile.management`, defaulted to the current behavior so
     existing tests are unaffected.
   - Inside the container, run
     `curl -fsSL https://celilo.computer/install.sh | bash -s -- --skip-init -y`.
   - Assert `celilo --version` succeeds.
   - Assert the printed version matches what's in the workspace
     (`apps/celilo/package.json`'s `version`) — proves it came from the
     simulated registry, not a baked-in fallback.
   - Run `celilo system init --accept-defaults` and assert the database is
     created and `celilo system status` is healthy.

2. **No other test file is touched.** No existing test changes behavior.

### Phase 2 — Make it the default management bringup

Once Phase 1.5 is green and stable:

1. **`Dockerfile.management`** — drop the `bun add -g @celilo/cli@0.1.5` and
   `mv /usr/local/bin/celilo /usr/local/bin/celilo-npm` lines. Keep bun, the
   trust-CA setup, the `/celilo` source-mount shim. The shim's npm-fallback
   branch (`exec /usr/local/bin/celilo-npm "$@"`) is replaced by
   `exec /root/.bun/bin/celilo "$@"` (the path install.sh writes to).

2. **`cele2e build-infra`** — orchestration step:
   - Build images (existing behavior)
   - Bring up shared infra
   - Run the install.sh-via-vanilla-container step from Phase 1.5
   - `docker commit` the result onto the `celilo-e2e/management` image tag
   - Tear down builder

3. **Remove `MANAGEMENT_VARIANT=vanilla` build arg** if it's no longer
   needed, or keep it for the focused install-sh test (preferred — that
   test should keep proving the install path even after build-infra has
   committed an image).

4. **`apps/celilo/CLAUDE.md`** — add to the build-infra trigger list:
   "Any change to `modules/celilo-website/site/public/install.sh`",
   "Any change under `apps/celilo`, `packages/event-bus`, `packages/e2e` that
   would alter the published tarball" (this is a wider trigger than the
   current list — call this out clearly).

5. **`infra/docs/RUNNING_CELE2E_TESTS.md`** — note that the management image
   is now produced by install.sh at build-infra time. Add a short
   "what to do if install.sh changes break build-infra" section pointing at
   the standalone test.

## Testing Strategy

- **Unit-ish**: the npm-registry-sim packument synthesizer has unit tests
  (parse `package.json` from a `.tgz`, render a packument).
- **Build-infra sanity check** (Phase 1, step 8): catches simulator
  configuration drift before any test runs.
- **Standalone smoke** (Phase 1.5): the focused regression test for
  install.sh. Runs as part of every `cele2e run install-sh`. Fast — only
  shared infra plus one container.
- **Integration via build-infra** (Phase 2): every full e2e test run
  proves install.sh works end-to-end as a side-effect of bringing up the
  management image.

## Critical Files

**New:**

- `apps/celilo/designs/E2E_INSTALL_SH_VERIFICATION.md` (this doc)
- `packages/e2e/docker/Dockerfile.celilo-website-sim`
- `packages/e2e/docker/Dockerfile.npm-registry-sim`
- `packages/e2e/npm-registry-server/` (server source + tests)
- `packages/e2e/scripts/pack-celilo-packages.ts`
- `packages/e2e/config/celilo-website/Caddyfile`
- `packages/e2e/tests/install-sh.test.ts`

**Modified:**

- `packages/e2e/src/simulator-ips.ts` (+2 IPs)
- `packages/e2e/src/docker-compose-generator.ts` (+2 shared services)
- `packages/e2e/docker/Dockerfile.management` (Phase 1.5: add `unzip` + bunfig.toml; Phase 2: remove pinned celilo bake)
- `packages/e2e/config/dns/celilo.computer.zone` (repoint to 100.64.0.58)
- `packages/e2e/config/routing/resolver-internal-routes.sh` (npm-registry.lab → 100.64.0.59)
- `cele2e build-infra` orchestration script (pack + commit)
- `apps/celilo/CLAUDE.md` (build-infra trigger list)
- `infra/docs/RUNNING_CELE2E_TESTS.md` (operator notes)

**Reference (read-only):**

- `modules/celilo-website/site/public/install.sh` — artifact under test
- `packages/e2e/src/docker-compose-generator.ts` — existing simulator pattern
- `packages/registry-server/src/server.ts` — pattern to copy for the npm sim
- `packages/e2e/config/routing/management-routes.sh` — Pebble CA fetch pattern
