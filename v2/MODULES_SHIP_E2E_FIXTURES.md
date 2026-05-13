# Modules Ship Their Own E2E Fixtures

## Status

**Draft.** 2026-05-12. Eliminates four of the five npm-consumer bug
categories at the root by inverting the current ownership model:
e2e-test-time variants of a module belong to the module, not to the
e2e harness.

## Context

Today, `@celilo/e2e` bundles its own test-time analogues of celilo
modules:

| Production module | E2E analogue (today, inside @celilo/e2e) |
|---|---|
| `modules/celilo-website/` | `packages/e2e/docker/Dockerfile.celilo-website-sim` + `packages/e2e/simulators/celilo-website/` |
| `modules/celilo-registry/` (npm-style) | `packages/e2e/docker/Dockerfile.npm-registry-sim` + `packages/e2e/npm-registry-server/` |
| `modules/namecheap/` | `packages/e2e/docker/Dockerfile.namecheap-dns` + `packages/e2e/config/dns/...` |
| `modules/greenwave/` | `packages/e2e/docker/Dockerfile.greenwave-sim` |
| `modules/iptables/` | `packages/e2e/docker/Dockerfile.firewall` |
| (and so on — ~12 of the 20 dockerfiles in @celilo/e2e are
   per-module-variant fixtures) | |

Every one of these "-sim" variants is a parallel-evolution problem.
When you change `modules/celilo-website/`, you have to remember to
update `packages/e2e/docker/Dockerfile.celilo-website-sim` AND
`packages/e2e/simulators/celilo-website/Caddyfile` etc. The drift
between the two is invisible until a test fails.

It's also the root cause of the npm-consumer bug class we shook out on
2026-05-12. When `@celilo/e2e` ships as an npm package, all the
per-module-variant content has to be either (a) bundled in the tarball
(growing it), (b) staged at publish time and shipped (the
.celilo-website-cache approach we just adopted), or (c) skipped /
broken in consumers. None of these are good.

There's a more obvious option that we haven't taken: **modules already
publish themselves to celilo.computer**. The registry is right there.
`cele2e` could download module artifacts at test-time, not bundle them.

User's framing (2026-05-12):

> seems like a shame that it doesn't download all the modules from the
> celilo registry, since it's right there. cele2e doesn't need to ship
> its own modules baked in.

> I think this might speak to having celilo modules have an "e2e mode"
> whatever this "-sim" variant of "celilo-website" is, I bet it could
> just be something the normal module does, and that way `cele2e` can
> just DOWNLOAD the module from celilo.computer rather than have a
> bundled tarball.

## User's Vision

A celilo module ships its own e2e-mode artifacts. `cele2e` downloads
them from celilo.computer at build-infra time. `@celilo/e2e` becomes a
thin orchestrator — it owns topology generation (DNS hierarchy,
firewalls between zones, the simulated public/private boundary) but
NOT module-specific test fixtures.

Third parties — lunacycle today, anyone tomorrow — can author their own
e2e-simulator modules (nuget-mirror, pip-mirror, IPsec-tunnel) and
publish them to celilo.computer. `cele2e` picks them up alongside the
first-party ones via the same code path.

## Design Decisions

1. **Modules grow an `e2e/` directory in their source layout.**
   Inside `modules/<name>/`, alongside `manifest.yml`, `ansible/`,
   `terraform/`:
   ```
   modules/celilo-website/
     manifest.yml
     ansible/
     site/
     e2e/
       fixture.yml                # declares the e2e variant
       Dockerfile                 # optional: build a sim image
       (or) oci.ref               # optional: pull a pre-built image
       caddy/Caddyfile            # config files copied at e2e-time
       entrypoint.sh              # the sim's entrypoint
   ```

I don't know why we'd want caddy/Caddyfile kind of things. celilo-website HAS all the information in it already for deploying itself on caddy. Are you concerned about the fact that celilo-website wants a separate caddy server to use?

2. **`fixture.yml` is the module's e2e contract.** It declares:
   - Which networks this fixture wants to land on (e.g.
     `internet-external` for a public DNS sim).

<!--COMMENT
that's odd. it already declares this in the `manifest.yml` flie.
-->
    
   - Which IP it claims (or asks the harness to assign).

<!--COMMENT
Okay, sounds good. I'm not sure why it would ever be a good idea for a module to declare what IP address it wants. That is asking for trouble and conflicts.
-->
  
   - What environment variables it needs.

<!--COMMENT
Example?
-->
  
   - What test entrypoint (a smoke-test script) the harness can run to
     verify the fixture started.

<!--COMMENT
interesting. say more about this.
-->
    
   - Bootstrap data: e.g. for the namecheap-DNS fixture, the zone files
     to seed.

<!--COMMENT
Great. Definitely this. But can this really be described in a .yml file? I suspect not. This sounds like a hook. It could also just be a backup. Seed data might just be a variant of backup data
-->

<!--COMMENT
so far, everything you have described so far seems to just be added to the top-level `manifest.yml` file and we employ additional hooks. Why don't we, have cele2e

1. build the basic simulated network environment, including pebble server, transparent proxy, dns server-- just the most fundamental infrastructure.
2. If an e2e test wants a certain module added to the environment, it can ask for it, cele2e will download the module, provision a machine for it in the environment it wants, and run through that package's installation, and restore a "seed backup" for it.
3. Then the system can save off that docker container for future tests.


Alternatively:
when the module runs its own e2e tests, it has the ability to have a "test" which is special and is for the purpose of generating a Docker OCI image. That image is bundled and shipped with the module. Whenever cele2e wants to add that module to the e2e test environment, it uses that pre-built image.
-->

3. **`cele2e build-infra` becomes a celilo-registry consumer.**
   Today:
   ```
   for each Dockerfile in packages/e2e/docker/: docker build
   ```
   Future:
   ```
   for each module that declares an e2e fixture:
     celilo module fetch <name>          # download .netapp from celilo.computer
     extract <name>/e2e/                 # peel off the e2e variant
     if Dockerfile: docker build → tag as celilo-e2e/<name>
     if oci.ref:    docker pull <ref>   → tag as celilo-e2e/<name>
   ```
   The harness walks a list of fixtures to load, fetches each from the
   registry, builds/pulls the image, generates the compose snippet.

4. **What stays in `@celilo/e2e`.** The package owns:
   - Topology generation (`docker-compose-generator.ts`): which networks
     exist, which gateways NAT into which, where the
     internet/private boundary is. This is generic infrastructure, not
     module-specific.
   - Bootstrap orchestration: `bin/cele2e`, `bin/e2e-bake-management`,
     `src/cli/build.ts`, the test runner.
   - A small set of truly-generic Dockerfiles: `Dockerfile.management`
     (the test-side celilo CLI runner), `Dockerfile.target-machine`
     (the SSH-target stub), `Dockerfile.pebble` (third-party ACME
     image), `Dockerfile.apt-cache` (third-party apt-cacher-ng).

<!--COMMENT
yes
-->

   The package shrinks substantially. The tarball drops from 3.2 MB
   back toward 200-500 KB.

5. **OCI images as one viable shape for fixture artifacts.** A module
   author can choose:
   - **Build from source**: ship a `Dockerfile` in `e2e/`. cele2e runs
     `docker build` locally. Best for small / dev fixtures.
   - **Pre-built OCI image**: ship an `oci.ref` (e.g.
     `celilo.computer/images/celilo-website-sim:1.0.0`) pointing at an
     already-built image. cele2e `docker pull`s it. Best for fixtures
     with heavy build steps (astro builds, etc.).

   The OCI image registry can live at celilo.computer/images (an OCI
   distribution-spec endpoint added to celilo-registry; same auth
   model, same trust chain). Or use DockerHub for v1 if the
   operator-hosted OCI registry isn't ready yet.

<!--COMMENT
sounds bad.
-->

   **This is opt-in per fixture.** Default (Dockerfile-from-source)
   works for everything; OCI ref is an optimization for slow builds.

6. **Third-party fixtures are unprivileged.** A module's `e2e/`
   directory has the same trust level as the module itself —
   token-authenticated publish to celilo.computer, public read. There
   is no "first-party blessed" vs. "third-party untrusted" tier. If
   you trust a module's production code to deploy on your network, you
   trust its e2e fixture to run in your simulator.

<!--COMMENT
if they're bundled with a module, then that's taken care of
-->

7. **Fixture composition.** A test scenario picks fixtures by name:
   ```yaml
   # in packages/e2e/tests/lunacycle-deploy.test.ts or similar
   fixtures:
     - celilo-website         # default version: latest
     - namecheap-dns
     - npm-registry
     - lunacycle@1.2.3-alpha.0   # pin if needed
   ```
   The harness fetches each from celilo.computer (or local module-source
   in monorepo dev mode — see decision 8), builds/pulls, generates the
   compose snippet.
<!--COMMENT
great
-->

8. **Monorepo dev mode is opt-in via flag, not implicit detection.**
   When iterating on a module in the monorepo, you don't want to
   publish every iteration to celilo.computer just to e2e-test it.
   Explicit override:
   ```
   cele2e build-infra --local modules/celilo-website
   ```
   For each `--local <path>`: packages that module locally (`celilo
   package`), uses the local `.netapp` instead of fetching. Multiple
   `--local` flags supported. Without `--local`, always fetches from
   celilo.computer (the consumer behavior — same code path, same bugs
   surface).

   This kills the implicit "am I in a monorepo or not" detection
   (npm-consumer bug variants #1 and #5 above). cele2e behavior is
   deterministic.

<!--COMMENT
I like this
-->

## Implementation Plan

**Phase 1 — Fixture format.**
- Define `fixture.yml` schema (TypeScript types + JSON schema for
  IDE validation).
- Add `e2e/` support to `celilo package` (include in netapp if
  present).
- Migrate `modules/celilo-website/` first: move
  `packages/e2e/docker/Dockerfile.celilo-website-sim` and
  `packages/e2e/simulators/celilo-website/` into
  `modules/celilo-website/e2e/`. Update its `manifest.yml` to declare
  the e2e variant. Verify `cele2e run` against the migrated layout.

**Phase 2 — Registry-fetching build-infra.**
- New CLI command (or new mode of `build-infra`):
  `cele2e build-infra --from-registry`. Reads fixture list, fetches
  each from celilo.computer, builds/pulls, generates compose.
- `--local <path>` flag for monorepo dev (decision 8).
- Keep the existing in-package Dockerfiles working as a fallback so
  the migration can happen incrementally.

**Phase 3 — Migrate remaining first-party fixtures.**
- `modules/namecheap/` ← absorbs `packages/e2e/docker/Dockerfile.namecheap-dns`
  + config/dns/knot-namecheap.conf.
- `modules/greenwave/` ← absorbs Dockerfile.greenwave-sim.
- `modules/iptables/` ← absorbs Dockerfile.firewall.
- (etc. — one fixture per PR for reviewability.)

**Phase 4 — OCI image option.**
- Spec `oci.ref` field in `fixture.yml`.
- Stand up `celilo.computer/images/` OCI distribution endpoint (or use
  DockerHub for v1).
- Document how a module author publishes a pre-built OCI image.

**Phase 5 — Third-party fixture validation.**
- Author one external example (lunacycle ships its own
  `lunacycle-mock-stripe` simulator?) to prove the model end-to-end
  without monorepo access.

## Testing Strategy

- **Per-module fixture self-test**: every module with an `e2e/`
  directory ships a smoke test inside the fixture
  (`fixture.yml: smoke_test: ./smoke.sh`). cele2e runs the smoke test
  immediately after starting the fixture; failure = "this fixture
  doesn't work on its own" before any downstream test that depends on
  it is even attempted.
- **No-monorepo regression test**: `cd /tmp/freshdir && bun add -g
  @celilo/e2e@<just-published> && cele2e build-infra` should succeed
  end-to-end. This was the manual gap we identified at the end of the
  npm-consumer bug shakeout. Once Phase 2 lands, this becomes a real CI
  step.

## Migration Notes

Big rip. ~12 Dockerfiles move out of `packages/e2e/docker/` into module
sources. Sequencing matters:
- Phase 1 + Phase 2 add the new mechanism but keep the old one working.
- Phase 3 migrates fixtures one at a time. Each migration: move files,
  update `cele2e build-infra` to fetch from registry for that fixture
  only, run full e2e, confirm. Then remove the old Dockerfile.
- Phase 4 is purely additive.

No flag day. Both mechanisms can coexist indefinitely if we want to
be conservative.

## Open Questions

- **Versioning fixtures vs. versioning modules.** A module at `1.2.3`
  is the production code. The fixture inside it is also at `1.2.3`. If
  the operator pins `lunacycle@1.2.3` for testing but the *real*
  lunacycle release shipped is `1.2.5`, the fixture is out of date.
  Auto-bump on every revision? Track separately? Probably: fixture is
  versioned with the module (one knob), and tests pin module versions
  explicitly when version-sensitive.

- **What about non-Docker simulators?** A fixture today is always a
  Dockerfile. What if a fixture wants to run as bare bun? Probably:
  every fixture must ship as a container. Keeps the harness uniform.

- **Network ownership.** Today `docker-compose-generator.ts` knows about
  every fixture and assigns IPs. If fixtures self-describe in
  `fixture.yml`, the harness needs to merge constraints (e.g. two
  fixtures both want `100.64.0.10` → conflict resolution). Probably:
  IP allocation moves to the harness, fixtures just declare network
  membership.

## Critical Files

**New:**
- `modules/<name>/e2e/fixture.yml` — schema TBD in Phase 1.
- `packages/e2e/src/fixture-loader.ts` — fetches + materializes fixtures
  from celilo.computer.

**Modified:**
- `apps/celilo/src/cli/commands/module-package.ts` — include `e2e/` if
  present.
- `packages/e2e/src/cli/build.ts` — fetch-from-registry path.
- `packages/e2e/src/docker-compose-generator.ts` — accept fixtures as
  input rather than hardcoding service definitions.

**Removed (eventually):**
- `packages/e2e/docker/Dockerfile.celilo-website-sim`,
  `Dockerfile.npm-registry-sim`, `Dockerfile.namecheap-dns`,
  `Dockerfile.greenwave-sim`, `Dockerfile.firewall`, etc. (~12 files).
- `packages/e2e/simulators/<name>/` (per-fixture config dirs).
- `packages/e2e/scripts/pack-celilo-packages.ts` (no longer needed —
  fixtures don't depend on workspace tarballs being staged).

## Related

- [[v2/PUBLILO_CLI.md]] — `publilo` understands per-module fixture
  publishing (in addition to source-module publishing). Probably a
  single publish action ships both.
- [[v2/NPM_CACHE_NODE.md]] — overlap with OCI image distribution.
  celilo.computer's OCI endpoint and the npm cache node share a
  storage substrate.
- [[v2/BUILD_BUS.md]] — when a fixture's source module publishes, the
  fixture's downstream tests can subscribe to the publish event and
  auto-re-run.
- `docs/CLAUDE_HARNESS_OOM_INVESTIGATION.md` — orthogonal but related;
  Phase 2's fetch-from-registry shouldn't change the OOM characteristics.
