# Forgejo Runner — Self-hosted CI worker as a celilo module

## Status

**Phases A+B SHIPPED 2026-06-14 — cele2e-green.** The `source_forge` capability
(commit 5528baa) + `modules/forgejo-runner` light module (commit 259a513):
deploys to a dmz LXC, pulls a registration token via `source_forge`, SSH-registers
against the real forge, and runs as a systemd daemon — verified end-to-end in
`forgejo-deploy.test.ts` stage 7b. **Next: Phase C** (`.forgejo/workflows/ci.yml`).
The Docker `builder` profile (D) and runner deregistration (ISS-0110) are
deferred.

Originally drafted 2026-06-14 as a focused spin-out of [[v2/CI_PIPELINE.md]] Phase 2,
which named the runner but only sketched it (~10 bullets, "~1 day") after
spending ~700 lines on the *server*. The server (Phase 1) is **shipped**
(`modules/forgejo` v0.1.2 — OIDC, SSH, e2e-green incl. real git push; the
`infra` repo now lives on it, and `lunacycle` will join the same `celilo`
org). This doc designs the runner properly before any code lands, and per the
operator's standing requirement it must be **fully exercised in the cele2e e2e
framework before it sees production**.

## Context

A Forgejo Actions runner (`act_runner`, Forgejo's act-based worker) polls the
forgejo server for jobs and executes `.forgejo/workflows/*.yml`. We have none
yet. Standing this up is the **strategic unblocker** the roadmap calls
"immediate next": it gates [[v2/PUBLILO_CLI.md]] Phase 5 (CI consumer test),
[[v2/BUILD_BUS.md]] Phase 5 (publish-event emission from CI),
[[v2/NPM_CACHE_NODE.md]] Phase 4 (an `npm_registry` capability the runner
consumes), and [[v2/MODULES_SHIP_E2E_FIXTURES.md]] Phase 2 (module-fixture
rebuilds).

The runner is a **shared, org-scoped pool serving every repo in the `celilo`
org** — `infra`, `lunacycle`, and whatever follows — not an infra-only fixture
(see "Multi-repo & the consumer-verify loop").

The hard part is *not* registering a runner. It is that celilo's own test
surface is two very different tiers:

- **Light** — `bun run setup && bun test`, `biome check`, `tsc --noEmit`,
  publish dry-runs, `.deb` builds. Minutes, small footprint.
- **Heavy** — `bun run test:integration` and especially **cele2e**: a Docker
  Compose topology of ~15 containers, GBs of RAM, 45–60 min.

A single "4 GB LXC co-located with forgejo" (the Phase-2 sketch) runs the light
tier and **cannot** run cele2e. The design below splits these explicitly.

## Strategic Design Decisions

### 1. New module `modules/forgejo-runner/`, NOT folded into the server

The runner is a **separate celilo module**, and the existing `forgejo` server
module grows a `provides: source_forge` capability (Decision 2). Reasons:

- **Different lifecycle.** The server is stateful (sqlite, git data, OIDC
  client, public-web route, SSH DNAT, backups). The runner is **stateless and
  outbound-only** — it holds nothing precious, so `module remove` + redeploy is
  cheap and lossless. This is *statelessness*, not a new "ephemeral module"
  lifecycle: v1 runners are ordinary long-lived modules running a `systemd`
  daemon. Truly ephemeral, per-job, auto-recreated runners *would* need a model
  celilo doesn't have yet — they're a v1 Non-goal. Conflating server and runner
  would couple a careful stateful service to a throwaway worker.
- **Different sizing & placement.** Server: 4 GB app-zone LXC. Heavy runner:
  big RAM/CPU + Docker (Decision 4). A single module can't represent
  "1 server + N runners across 2 size profiles."
- **Scaling is N:1.** You will want more than one runner, and more than one
  *kind* (light vs builder). Separate module → deploy as many instances as you
  like; the server stays one.
- **It's the idiomatic dogfood.** Server `provides: source_forge`, runner
  `requires: source_forge`. The registration token crosses the boundary through
  celilo's capability + secret system instead of a hand-copied UI token. This
  is exactly the cross-module wiring celilo exists to demonstrate — and it's
  what [[v2/CI_PIPELINE.md]] already anticipated ("Phase 2 … likely declares a
  `source_forge` capability dep — meaning Phase 1's forgejo module starts
  providing `source_forge` at this point"; manifest comment at
  `modules/forgejo/manifest.yml:44`).

The "co-located runner" v1 footprint is preserved: a separate *module* can
still land on the *same machine* via the universal infra-selection (or be
earmarked there). Separate module ≠ separate machine.

### 2. The `source_forge` capability (added to the server module)

Modeled on authentik's `idp` (`modules/authentik/manifest.yml` →
`scripts/idp-functions.ts` → `packages/capabilities/src/idp.ts`). The server's
`provides` block gains:

```yaml
provides:
  capabilities:
    - name: source_forge
      version: 1.0.0
      data:
        instance_url:   https://$self:forgejo_fqdn/
        ssh_clone_base: "ssh://git@$self:forgejo_fqdn:$self:ssh_external_port/"
      functions:
        - issue_runner_token     # mint a (scoped) runner registration token
        - revoke_runner          # deregister a runner by name (teardown)
```

- `issue_runner_token({ scope: 'repo'|'org'|'global', owner?, repo? })` returns
  a **short-lived registration token**. Implemented in
  `modules/forgejo/scripts/source-forge-functions.ts` by invoking the forgejo CLI
  inside the LXC (the same `become_user: forgejo` path the OIDC source uses) —
  `forgejo actions generate-runner-token`, or the scoped REST endpoints
  (`POST /api/v1/{orgs,repos}/.../actions/runners/registration-token`).
  **Decided: org-scoped** (`celilo` org) — least privilege beyond global, and a
  single org-scoped runner pool then serves every repo in the org (`infra`,
  `lunacycle`, …) with no extra runners.
- `revoke_runner({ name })` lets `forgejo-runner`'s `on_uninstall` hook delete
  its server-side registration so removed runners don't linger as "offline."

This keeps the token handoff inside celilo: the runner's `on_install` hook
calls `issue_runner_token`, celilo stores the result in the encrypted vault,
and the runner's Ansible role consumes it for a one-time `act_runner register`.

### 3. Execution model: **host-mode**, not Docker-job-mode

`act_runner` maps workflow labels to execution environments — either
`docker://<image>` (each job runs in a fresh container) or **`host`/`native`**
(steps run directly on the runner machine). We choose **host-mode**:

- The runner machine is provisioned with the full celilo toolchain (Decision 5),
  so jobs have bun/node/git/terraform/ansible/docker available natively — no
  per-job image to maintain.
- **DB isolation.** Jobs that invoke `celilo` (publish, e2e) run against an
  **isolated, throwaway data dir** (`CELILO_DB_PATH` / `CELILO_DATA_DIR` per
  job) — never the production celilo-mgr fleet DB. `celilo publish` is
  repo-local; cele2e builds its own isolated test DBs. The runner shares no
  database state with the production management plane.
- **Testability is the deciding factor.** Docker-job-mode would require Docker
  *inside* the runner, and the runner itself runs inside the cele2e Docker
  simulation → Docker-in-Docker just to run `bun test`. Host-mode means the
  e2e sim needs **no nested Docker** for the light tier (Decision 6 / E2E plan).
- **Host-mode is the production execution model, not an e2e-only shortcut.**
  Production and e2e deploy the runner via the same module/Ansible and run jobs
  the same way, so the e2e exercises the *real* path — not a divergent one. The
  single intentional gap is the `builder`'s nested Docker (cele2e-inside-cele2e,
  the documented boundary below) — a matter of test *depth*, not a different
  execution model.
- It also cleanly serves the heavy tier: a cele2e job in host-mode shells out to
  the **host's** Docker daemon (the one the builder runner already has), rather
  than nesting a second daemon.

Label scheme: light runners advertise e.g. `native:host`; the heavy builder
adds `docker:host` / `celilo-builder:host`. Workflows pin jobs with
`runs-on: native` vs `runs-on: celilo-builder`.

### 4. Two runner profiles (one module, two instances)

`forgejo-runner` takes a `profile` variable:

| profile | sizing | has Docker? | runs | trigger cadence |
|---|---|---|---|---|
| `light` (default) | 2 vCPU / 2–4 GB LXC | no | unit tests, biome, tsc, publish dry-run, `.deb` build | **every push / PR** |
| `builder` | 4–8 vCPU / 8–16 GB, Docker, **nesting LXC or a VM** | yes | `test:integration`, full cele2e, fixture image builds | **on-demand / schedule / label**, never per-commit |

Rationale: gating every commit on a 45–60 min Docker suite is the iteration pain
[[v2/CI_PIPELINE.md]] set out to remove; the roadmap already says e2e should not
run on every commit. The split makes that a property of the topology, not a
convention people forget. Start with **one `light` runner**; add the `builder`
as a deliberate fast-follow once the light loop is proven.

> **Proxmox note for `builder`.** Docker inside a Proxmox **LXC** needs a
> nesting-enabled (and typically privileged) container; the cleaner-but-heavier
> alternative is a **VM**. This is a real decision deferred to the builder
> phase, flagged in Open Questions — the `light` runner sidesteps it entirely.

### 5. Provisioning: reuse `apt install celilo`, pin the runner version

The runner host needs bun (mise-pinned, matching the repo), node, git, and —
for `builder` — Docker + terraform. You already ship all of that:
[[v2/CELILO_APT_PACKAGE.md]]'s `celilo` deb installs bun + docker.io + the CLI in
one step. So the runner's Ansible role is mostly *"install celilo (or just its
toolchain), drop the `act_runner` binary, register, enable the systemd unit"* —
not a bespoke runner image. The `builder` profile additionally ensures the
Docker daemon and the cele2e prerequisites are present.

**Decided: pin `runner_version`.** The Ansible role takes a `runner_version`
variable and installs that exact `act_runner` release (not "latest"); the
operator bumps the default after verifying a new release locally — the same
policy as `forgejo_version`.

### 6. Outbound-only → `dmz`, with egress worth controlling

Unlike the server (public HTTPS + SSH DNAT, which triggered the app-zone-exposure
unease in `CI_PIPELINE.md`), the runner **needs zero inbound** — it polls the
server for jobs. It needs *outbound* (the forgejo instance, npm/registry, apt,
GitHub mirror, action images). So:

- **No `firewall.exposeService` call at all.** One fewer hole in the edge.
- **Placement: `dmz`.** The runner executes code — the operator's today, but
  it's *the* box where untrusted code would run if PRs ever open, so it belongs
  in the lowest-trust zone that can still reach what it needs. `dmz`→`app` is
  allowed (it reaches the forgejo server + celilo-registry there), and `dmz`
  adds no inbound. **`internal` is the wrong call** — that's the trusted-client
  network; running CI code next to clients is a lateral-movement risk for no
  benefit.
- **Egress control is the real prize, and it's `dmz`-only.** The sharpest
  defense against a supply-chain attack (a poisoned dependency trying to
  exfiltrate the publish tokens) is an **outbound allow-list** on the runner
  machines — let them reach only npm / the registry / apt / forgejo and nothing
  else. That is controllable in `dmz` (it sits behind the firewall's egress
  policy); it is **not** controllable from `internal`. Treated as a follow-up
  (Open Questions), but it is a decisive reason `dmz` beats `internal`.
- The `builder` (which spins its own Docker networks) likely wants **its own
  machine** for blast-radius — see Open Questions.

### 7. Secrets: registration via capability, publish tokens in forgejo

Two distinct secret classes, kept separate (matches `CI_PIPELINE.md` open-Q 3):

- **Runner registration token** — transient, issued by `source_forge.issue_runner_token`,
  stored in celilo's vault, consumed once at register. Module-managed.
- **Publish credentials** (npm token, celilo-registry token, apt-repo signing
  key) — used *inside* workflows, stored as **forgejo repo/org secrets**,
  independent of celilo's secret store. CI tokens live in CI. A future
  `source_forge.set_secret` could sync them, but v1 sets them once via the forgejo
  UI/API out of band.

## Worked examples — `light` and `builder` in action

### Story 1 — the `light` runner (a cross-cutting PR)

*Peter merges a PR fixing an IPAM bug that touches `@celilo/cli`, every
production `.netapp`, and the `celilo` `.deb`.*

1. **Trigger.** The merge to `main` fires `.forgejo/workflows/ci.yml`
   (`on: push`). Forgejo queues the job for a runner advertising `native`; the
   idle `light` runner, polling the server, claims it.
2. **CI gate (every push).** Host-mode: checkout → `bun run setup` →
   `bun test` + `biome check` + `tsc --noEmit`. The IPAM change passes the gate
   or the PR goes red here. No artifacts yet.
3. **Publish (release tag / `publish.yml`).** `bun run publish`
   (`scripts/publish.ts`) detects what changed and uploads — all **outbound
   HTTP**, each gated by a forgejo secret:
   - `@celilo/cli` → **npmjs.com** via `bun publish` (`NPM_TOKEN`).
   - every changed `.netapp` → the **celilo.computer module registry**
     (`CELILO_REGISTRY_TOKEN`).
   - the `.deb` → **apt.celilo.computer**: `bun run build:deb` (nfpm, both
     arches) then `apt_publish` into the `celilo-apt-repo` (reprepro+GPG),
     signed with the repo key (a forgejo secret).
4. **Result.** npm has the new cli; the registry has the new netapps; the apt
   repo has the new deb. **Nothing has touched the running fleet.**

The boundary this surfaces: **the light runner *publishes artifacts*; it does
not *deploy to celilo-mgr*.** The rollout half of the release→rollout chain
(`apt upgrade` on celilo-mgr → `module update`/`deploy` → verify) stays a
**separate, gated action** — CI never auto-deploys prod on a merge. It can later
become a manual `workflow_dispatch` "promote" job or a build-bus-driven flow,
but blind fleet redeploy is out of scope.

### Story 2 — the `builder` runner (nightly full-regression)

1. **It already exists, idle.** In v1 the builder is deployed **once** —
   `celilo module deploy forgejo-runner` with `profile: builder` — onto a
   Docker-capable host (nesting LXC or VM), registered with label
   `celilo-builder:host`, running as an idle `act_runner` daemon. ("On-demand"
   describes the *jobs*; the runner instance is long-lived. Per-run provisioning
   is the ephemeral Non-goal.)
2. **Trigger.** `.forgejo/workflows/nightly-e2e.yml` with `on: schedule` (cron)
   and `runs-on: celilo-builder`. At the cron tick forgejo queues it; the
   builder, polling and matching the label, claims it (the `light` runner can't
   — wrong label).
3. **Run.** Host-mode job: checkout → `bun run setup` → `./cele2e build-infra`
   → full cele2e suite. cele2e spins its ~15-container Compose topology on the
   **builder host's own Docker daemon** — the runner is on the host, host-mode
   uses host Docker directly, no nesting within the job. ~45–60 min.
4. **Report.** Pass/fail + logs become the forgejo job conclusion; on failure,
   notify (forgejo notification now, a build-bus event later).

## Multi-repo & the consumer-verify loop

The runner pool is **org-scoped** (Decision 2) and serves every repo in the
`celilo` org — `infra`, `lunacycle`, and whatever follows — with one `light`
+ one `builder`. lunacycle's light checks ride the `light` runner; its heavy
`cele2e-run.sh deploy` rides the `builder`.

lunacycle matters more than "another repo": it is celilo's **canonical
downstream consumer**, and its CI closes a loop three v2 docs have been waiting
on. With both projects on one forge plus the build bus:

1. `infra`'s publish workflow ships `@celilo/cli@x.y.z-alpha.N` (Story 1).
2. It emits a publish event on the build bus ([[v2/CI_PIPELINE.md]] Phase F /
   [[v2/BUILD_BUS.md]] Phase 5).
3. lunacycle's repo reacts → its CI pulls the alpha (via the lab npm cache),
   builds its netapp, runs its e2e.
4. lunacycle CI **PATCHes `verify.passed` back** → gating the alpha→beta
   `--promote-beta` flow ([[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]]).

That is [[v2/PUBLILO_CLI.md]] Phase 5's "CI consumer test" and the
alpha-promotion signal, made concrete and **local** — the loop runs entirely on
the self-hosted forge, no GitHub in the path. It's the strategic payoff that
makes the runner the roadmap's "immediate next."

## Module shape

```
modules/forgejo-runner/
├── manifest.yml                      # requires source_forge (+ optional npm_registry); profile var
├── schema/
│   └── user_config.json              # profile, labels, concurrency, runner_name
├── terraform/
│   ├── main.tf.tpl                   # proxmox_lxc (light) — builder may need a VM variant
│   └── variables.tf.tpl
├── ansible/
│   ├── playbook.yml.tpl
│   └── roles/forgejo_runner/
│       ├── tasks/main.yml.tpl        # toolchain, act_runner binary, register (one-time), systemd
│       ├── templates/
│       │   ├── config.yaml.j2        # labels (host-mode), concurrency, cache
│       │   └── act_runner.service.j2 # systemd unit (daemon)
│       └── handlers/main.yml.tpl     # restart act_runner
├── scripts/
│   ├── setup.ts                      # on_install: source_forge.issue_runner_token → vault
│   ├── teardown.ts                   # on_uninstall: source_forge.revoke_runner
│   └── health-check.ts               # runner registered + daemon active + last-poll fresh
└── e2e/
    └── runner.test.ts                # see E2E Test Plan
```

### manifest.yml (sketch)

```yaml
id: forgejo-runner
version: 0.1.0
description: Self-hosted Forgejo Actions runner (host-mode) for celilo CI.

requires:
  capabilities:
    - name: source_forge
      version: ^1.0.0
    # - name: npm_registry        # optional; consumed once NPM_CACHE_NODE Phase 4 lands
    #   version: ^1.0.0
  system:                          # NB: requires.system, not requires.machine (ISS-0059)
    cpu: 2
    memory: 4096
    disk: 40
    zone: dmz                      # outbound-only; dmz so egress can be allow-listed

variables:
  declares:
    - { name: target_ip,    source: infrastructure, derive_from: $infrastructure:target_ip }
    - { name: instance_url, source: capability,      derive_from: "$capability:source_forge.instance_url" }
    - name: profile
      source: user
      default: light               # light | builder
    - name: runner_name
      source: user
      required: true
      description: Stable name shown in Forgejo's runner list (e.g. celilo-light-1).
    - name: labels
      source: user
      default: "native:host"       # builder adds celilo-builder:host
    - name: concurrency
      source: user
      default: 1                   # decided: start at 1
    - name: runner_version
      source: user
      required: true
      description: Pinned act_runner release; operator bumps after local verification.

secrets: []                        # registration token comes via the capability, not user input

hooks:
  on_install:   { script: scripts/setup.ts,        timeout: 120000 }
  on_uninstall: { script: scripts/teardown.ts,     timeout: 60000 }
  health_check: { script: scripts/health-check.ts, timeout: 15000 }
```

### setup.ts (on_install hook, sketch)

```typescript
import type { HookContext } from '@celilo/capabilities';

export async function runnerSetup(ctx: HookContext): Promise<void> {
  const { config, capabilities, logger } = ctx;

  // Mint a SCOPED registration token via the server's source_forge capability.
  const { token } = await capabilities.source_forge.issue_runner_token({
    scope: 'org',           // least-privilege: serves every repo in the celilo org
    owner: 'celilo',
  });

  // Hand it to Ansible (celilo stores it in the encrypted vault for the run).
  ctx.setOutput('runner_registration_token', token);
  ctx.setOutput('forgejo_instance_url', capabilities.source_forge.data.instance_url);

  logger.success(`Runner '${config.runner_name}' will register against ${capabilities.source_forge.data.instance_url}`);
}
```

The Ansible role then performs a **one-time** `act_runner register --instance
<url> --token <token> --labels <labels> --name <runner_name>` guarded by
`creates: /var/lib/act_runner/.runner`, generates `config.yaml` (host-mode
labels, concurrency, optional npm cache), and enables the `act_runner daemon`
systemd unit. Re-deploy is idempotent: if `.runner` exists, registration is
skipped; the token (regenerated each deploy) is simply unused.

## E2E Test Plan

Single file `modules/forgejo-runner/e2e/runner.test.ts`, building on the
already-green `modules/forgejo/e2e/deploy.test.ts` (reuse its server bring-up).
**Host-mode (Decision 3) is what makes this tractable** — the light runner runs
`bun`/shell steps directly, so the cele2e sim needs no Docker-in-Docker.

| # | Stage | Timeout | Purpose |
|---|---|---|---|
| 1 | Prereqs + server | reuse | Bring up (or `CELILO_E2E_REUSE`) the forgejo server from the Phase-1 e2e: namecheap → iptables → caddy → authentik → forgejo, TLS-ready. |
| 2 | Deploy runner | 300s | `celilo module deploy forgejo-runner` (profile `light`). Assert systemd `act_runner` is active inside the LXC. |
| 3 | Registration visible server-side | 60s | From `management`: query the forgejo API runners list (admin token); assert a runner named `celilo-light-1` shows **online** with label `native:host`. Proves the `source_forge.issue_runner_token` handoff worked end-to-end. |
| 4 | Hello-world workflow | 180s | Push a scratch repo containing `.forgejo/workflows/hello.yml` (`runs-on: native`, one `echo` step) via git-over-SSH; poll the run via API; assert conclusion `success`. |
| 5 | Real toolchain job | 240s | A workflow step `bun --version && node --version && git --version` on `runs-on: native`; assert success — proves the toolchain provisioning (Decision 5). |
| 6 | Uninstall cleanly | 120s | `celilo module remove forgejo-runner`. Assert: daemon stopped, and `source_forge.revoke_runner` removed the server-side registration (runner no longer listed). |

Gating + reach patterns mirror the forgejo server test (`requireStage()`,
`net.exec` from `management`, `CELILO_E2E_REUSE=1`). Invocation per
[[infra/docs/RUNNING_CELE2E_TESTS.md]]:
`./scripts/cele2e-run.sh forgejo-runner [--keep] [--reuse]`.

**Pre-flight build-infra:** the runner module adds files only under
`modules/forgejo-runner/`; it does not touch `packages/e2e/docker|config|simulators/`.
So **no `cele2e build-infra` is needed** for runner-module-internal iteration —
unless/until the `builder` profile work adds a simulator or modifies the e2e
images.

### The honest boundary: the `builder` profile can't be fully e2e'd

Stages 1–6 cover the **light, host-mode** runner thoroughly. The **`builder`**
profile runs cele2e — and running cele2e *inside* a cele2e job means Docker
Compose inside the e2e simulation: turtles all the way down. We do **not**
attempt full cele2e-inside-cele2e. Instead:

- e2e validates the `builder` only as far as **"a `runs-on: celilo-builder`
  job can execute `docker run --rm hello-world`"** (proves Docker is wired and
  the label routes) — a minimal nested-Docker check, gated behind a capability
  flag so it skips where the sim host can't nest Docker.
- Full `builder` validation (actually running the cele2e suite as a CI job) is
  done **manually against a `--keep` staging stack** before the builder profile
  is declared production-ready. This is a conscious, documented boundary, not a
  gap we're pretending away.

## Implementation Phases

- **A — `source_forge` capability on the server.** Add `provides: source_forge`
  (data + `issue_runner_token`/`revoke_runner`) to `modules/forgejo`;
  `scripts/source-forge-functions.ts` + `packages/capabilities/src/source-forge.ts`;
  unit tests. Bump forgejo module minor. *No runner yet — testable in isolation
  via a hook that calls the function and asserts a token comes back.*
- **B — `forgejo-runner` module, `light` profile.** Scaffold module; `setup.ts`
  + Ansible register/daemon; e2e stages 1–6 green. **This is the ~1-day core.**
- **C — Real CI workflow.** `.forgejo/workflows/ci.yml`: `bun run setup`,
  `bun test`, `biome check`, `tsc --noEmit` on push/PR — added to both `infra`
  and `lunacycle`. The first dogfood — every push to an org repo gets checked.
- **D — `builder` profile.** Nesting-LXC-or-VM decision; Docker + cele2e
  toolchain; minimal nested-Docker e2e check; staging validation. Enables
  `test:integration` + scheduled cele2e in CI (for both `infra` and lunacycle).
- **E — Publish workflow + secrets.** `.forgejo/workflows/publish.yml` running
  `bun run publish` with forgejo-stored tokens; unblocks
  [[v2/CELILO_APT_PACKAGE.md]] Phase 5 (CI-automated deb publish).
- **F — Build-bus emission + consumer loop.** Once [[v2/BUILD_BUS.md]] lands,
  the publish workflow emits publish events; lunacycle's CI reacts, verifies the
  alpha, and PATCHes `verify.passed` back to gate `--promote-beta` (see
  "Multi-repo & the consumer-verify loop").

## Non-goals (v1)

- **Ephemeral per-job runners.** Static long-lived runners first; per-job LXCs
  are a follow-up if/when isolation matters (see public-PR risk below). Needs a
  module lifecycle celilo doesn't have yet (Decision 1).
- **Public PRs on self-hosted runners.** With the forge now public, untrusted
  PR code on a self-hosted runner could exfiltrate publish secrets. v1 is
  solo/private; opening PRs later **requires** ephemeral/isolated runners +
  secret-gating. Door left deliberately shut.
- **Autoscaling / runner fleets.** One light runner, optionally one builder.
- **Caching service beyond `npm_registry`.** Forgejo Actions cache + the lab npm
  cache are enough at first.

## Open Questions

- **`builder` host: nesting LXC vs VM vs dedicated machine?** Docker-in-LXC needs
  nesting/privileged; a VM is cleaner but heavier; a dedicated builder box gives
  the best blast-radius isolation for cele2e's own Docker networks. **Deferred
  to Phase D** (operator is open to a VM, not committed). The `light` runner
  sidesteps this entirely.
- **Egress allow-listing on the runner machines (supply-chain exfil defense).**
  Restrict outbound from the runner to only npm / registry / apt / forgejo, so a
  poisoned dependency can't phone home with the publish tokens. Only
  controllable because the runner lives in `dmz` (behind the firewall's egress
  policy) — a decisive reason for `dmz` over `internal`. **Follow-up**, not v1.
- **Publish-secret rotation / `source_forge.set_secret` sync.** Forgejo org secrets
  for v1; revisit a celilo→forgejo sync if double-entry becomes annoying.

## Related

- [[v2/CI_PIPELINE.md]] — parent doc; this is its Phase 2, expanded. Server
  design (shipped) lives there.
- [[v2/CELILO_APT_PACKAGE.md]] — the deb the runner reuses for provisioning;
  its Phase 5 (CI deb publish) is unblocked by runner Phase E.
- [[v2/PUBLILO_CLI.md]] — `celilo publish` is what the publish workflow runs;
  its Phase 5 consumer test runs as lunacycle's CI (consumer-verify loop).
- [[v2/BUILD_BUS.md]] — CI is the publish-event emitter (Phase F); the bus
  carries the event lunacycle's CI reacts to.
- [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] — the alpha→beta promotion that
  lunacycle's `verify.passed` signal gates.
- [[v2/NPM_CACHE_NODE.md]] — the `npm_registry` capability the runner can consume.
- [[v2/MODULES_SHIP_E2E_FIXTURES.md]] — module-fixture rebuilds are runner-triggered.
- `modules/authentik/manifest.yml` + `scripts/idp-functions.ts` — the
  action-bearing capability pattern `source_forge` copies.
- `modules/forgejo/scripts/setup.ts` — the server hook the capability impl sits beside.

## Critical Files (eventual)

**Server module (Phase A — `source_forge`):**
- `modules/forgejo/manifest.yml` (add `provides: source_forge`)
- `modules/forgejo/scripts/source-forge-functions.ts`
- `packages/capabilities/src/source-forge.ts`

**Runner module (Phases B–D):**
- `modules/forgejo-runner/manifest.yml`, `schema/user_config.json`
- `modules/forgejo-runner/terraform/{main,variables}.tf.tpl`
- `modules/forgejo-runner/ansible/playbook.yml.tpl`
- `modules/forgejo-runner/ansible/roles/forgejo_runner/tasks/main.yml.tpl`
- `modules/forgejo-runner/ansible/roles/forgejo_runner/templates/{config.yaml.j2,act_runner.service.j2}`
- `modules/forgejo-runner/scripts/{setup,teardown,health-check}.ts`
- `modules/forgejo-runner/e2e/runner.test.ts`

**Workflows (Phases C, E) — in both `infra` and `lunacycle`:**
- `.forgejo/workflows/ci.yml`
- `.forgejo/workflows/publish.yml` (infra) / consumer-verify workflow (lunacycle)
