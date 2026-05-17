# CI Pipeline — Forgejo on Celilo

## Status

**Draft.** 2026-05-17. Survey-grade. We don't have CI yet; the
publish flow ([[v2/PUBLILO_CLI.md]] Phase 5) keeps asking "and on CI
you'd do…" — so let's pin down the CI architecture before that
"someday" lands. Decisions here are tentative; the doc captures the
intended shape so subsequent design docs can reference it without
inventing the answer themselves.

## Context

Today the celilo repo has no CI. Every test, every build, every
publish runs on the operator's laptop (`turnip`). That worked for
Phase 0 but doesn't scale:

- **Publish verification gaps.** [[v2/PUBLILO_CLI.md]] Phase 5
  added verdaccio-backed integration tests, but they only run when
  the operator remembers. The spec calls for "a CI step that does
  `cd /tmp && bun add -g @celilo/cli@<just-published> && celilo
  publish --dry-run` — exercises the consumer-side detection logic
  from §7" which simply hasn't existed because there's nowhere to
  put it.
- **Module-fixture drift.** Once
  [[v2/MODULES_SHIP_E2E_FIXTURES.md]] Phase 2 lands and modules
  ship their own e2e fixtures, fixture-build needs to run per
  module publish — i.e. when the operator commits a change to
  `modules/celilo-website/`, something needs to bake the
  corresponding image and push it to the celilo registry. That
  "something" is CI.
- **Build-bus needs publish events from somewhere.**
  [[v2/BUILD_BUS.md]] is about distributing publish events across
  machines so downstream consumers auto-test. The events have to
  ORIGINATE somewhere; CI is the natural emitter (every publish
  goes through CI → CI emits the event → subscribers react).
- **Solo-operator CI is fine, but not on the laptop.** Running
  the full e2e suite + publish dry-runs locally is what makes
  iteration painful. Push to a CI host, get the result back.

## User's framing

> [The CI pipeline] will come soon. […] We'll be deploying a
> forgejo instance and […] what that will look like when integrated
> with celilo.

Forgejo (a Gitea fork, AGPLv3) is the chosen self-hosted git forge.
It supports Actions-style CI natively (forgejo runners, syntax
compatible with GitHub Actions). The plan is **forgejo deployed AS
a celilo module** — the same way every other piece of infrastructure
in this lab is deployed. CI infrastructure is itself dogfooded
celilo.

## Design Decisions

1. **Forgejo as a celilo module.** Lives at `modules/forgejo/`.
   Standard manifest, standard Ansible role, deploys to a Proxmox
   LXC like every other module. Likely sits on a small DMZ-app
   machine (or the existing `celilo-mgmt` if [[v2/MANAGEMENT_AS_NETAPP.md]]
   has landed by then).

2. **Forgejo Actions for the runner surface.** Uses the same
   `.forgejo/workflows/*.yml` (or `.github/workflows/*.yml` —
   Forgejo accepts both) syntax. Workflows live alongside the code
   they test. No external CI vendor.

3. **Self-hosted runners.** Forgejo runners are Go binaries that
   pull jobs from the forgejo server. They can run anywhere:
   - On the same VM as forgejo (smallest footprint, simplest).
   - On a dedicated "builder" machine in the lab.
   - In ephemeral LXCs spun up per-job (more isolation, more cost).

   Initial path: single static runner co-located with forgejo;
   ephemeral runners are a follow-up if isolation matters.

4. **CI publishes go through the same `celilo publish` flow we
   just built.** No bespoke release pipeline. The CI workflow is
   basically `bun install && bun run publish -y` (or specifically
   `--alpha` for PR-branch builds), with credentials provided via
   forgejo secrets. The verdaccio integration tests we added in
   [[v2/PUBLILO_CLI.md]] Phase 5 run as part of pre-merge CI.

5. **Publish events emit to [[v2/BUILD_BUS.md]] from CI.** When
   `celilo publish` finishes inside a forgejo workflow, it emits
   `publish.npm.<dist-tag>.@celilo/<pkg>@<version>` events to the
   build bus. Downstream consumers (other repos, the
   [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] beta-promotion flow) react
   asynchronously. CI is the emitter; consumers can be anywhere.

6. **Forgejo's own data lives on celilo backup storage.** Its
   sqlite/postgres + git data dirs are owned by the module's
   manifest and roll into the existing backup infra. No special
   CI-data lifecycle to design.

7. **No public exposure (initially).** Forgejo lives behind the
   firewall like the rest of the lab. SSH/HTTPS to the forge is
   internal-only. External contributions (if any) come via mirrored
   PRs from GitHub or by VPN. Reduces the attack surface during
   the "still figuring this out" period; can revisit when the
   operator wants public visibility.

8. **Mirroring strategy.** TBD. Open question whether the
   authoritative copy lives on forgejo (and mirrors to GitHub as
   read-only) or on GitHub (and forgejo is a hot-cache CI runner).
   Probably forgejo-authoritative once the migration is real;
   GitHub mirror for discoverability + open-source social proof.
   The choice doesn't affect CI architecture; it affects "where do
   PRs originate."

## Integration with existing v2 work

The CI pipeline is the operational substrate that several other
v2 specs assume exists:

- **[[v2/PUBLILO_CLI.md]] Phase 5 (test surface)** — "CI step:
  fresh-dir consumer test" was deferred until CI existed. Once
  forgejo is up, this is a 20-line workflow file.
- **[[v2/BUILD_BUS.md]]** — the build bus needs publish events;
  CI is where they originate. The CI workflow's final step is
  `celilo publish` which already knows how to emit events (once
  build-bus lands the emission code).
- **[[v2/MODULES_SHIP_E2E_FIXTURES.md]]** — module changes
  trigger fixture rebuilds. The trigger is a forgejo workflow
  watching `modules/<name>/**` paths.
- **[[v2/MANAGEMENT_AS_NETAPP.md]]** — celilo-mgmt becoming a
  celilo module unblocks a path where forgejo runs alongside
  celilo-mgmt on the same machine (or on its own, but co-located
  with the management plane it tests).
- **[[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]]** — beta-promotion
  needs a place for downstream consumers to PATCH `verify.passed`
  signals. CI workflows in downstream repos (lunacycle, anyone
  else consuming celilo) are the natural emitter of those
  signals.

## Implementation Plan (sketch)

Six phases, ordered for value-per-step. Most are short — the heavy
lift is "deploy forgejo cleanly", which is mostly Ansible work.

**Phase 1 — Module scaffold.**
- `modules/forgejo/manifest.yml` + Ansible role for installing
  forgejo from the apt-cache (or directly from a release
  binary).
- Deploy to a small Proxmox LXC. Verify https://forgejo.<lab>
  resolves and loads the web UI.

**Phase 2 — Self-hosted runner.**
- Add `modules/forgejo-runner/manifest.yml` (or roll into the
  forgejo module if co-located).
- Register the runner with forgejo. Verify a hello-world
  workflow runs end-to-end.

**Phase 3 — Repo migration.**
- Push the `infra` repo to forgejo. Decide
  forgejo-authoritative vs GitHub-authoritative (see §8 above).
- Add `.forgejo/workflows/test.yml` for the existing
  `bun test src/` + `bun run test:integration` flow.

**Phase 4 — Publish workflow.**
- Add `.forgejo/workflows/publish.yml`. Triggers: tag push,
  manual dispatch, possibly main-branch merge.
- Credentials: npm-publish token + celilo-registry token as
  forgejo secrets.
- Runs `bun run publish` (or `bun run publish --alpha` for PR
  builds) inside the workflow.

**Phase 5 — Build-bus emission.**
- After [[v2/BUILD_BUS.md]] lands, the publish workflow's
  final step emits the publish event to the bus. Downstream
  subscribers pick it up.

**Phase 6 — Public mirror (if/when).**
- Read-only mirror of `infra` to GitHub for discoverability.
- One-way sync via a forgejo workflow on push to main.

Estimated effort: ~1–2 days for Phases 1–3 (mostly Ansible),
another 1–2 days for Phases 4–5 (workflow files + plumbing). Phase
6 is optional and trivial once the rest is stable.

## Open Questions

- **Where does the forgejo VM live?** DMZ-app machine, the same
  Proxmox host as celilo-mgmt, or somewhere new? Probably DMZ-app
  for first cut.
- **Resource sizing.** A small forgejo + one runner fits in 4GB
  / 2 vCPUs comfortably. Big test runs (full e2e suite, docker
  builds) might warrant a beefier builder LXC; defer until we
  see actual usage.
- **Forgejo secrets storage.** Encrypted-at-rest in forgejo's
  sqlite/postgres. The publish token lives there. Question: does
  the operator want it MIRRORED into celilo's secret store (so
  the secret has a single source of truth) or independently
  managed? Probably independent for v1 — celilo manages
  application secrets; CI tokens live in CI.
- **GitHub mirror direction.** Forgejo-authoritative + GitHub
  mirror, or GitHub-authoritative + forgejo CI? See §8. The
  former lets us drop the GitHub dependency entirely; the
  latter keeps the social-proof URL stable.
- **Public PRs.** If the repo is internal-only forgejo,
  external contributors can't open PRs directly. Acceptable for
  a homelab project; revisit if the project grows.

## Critical Files (eventual)

**New:**
- `modules/forgejo/` — the module.
- `modules/forgejo-runner/` — possibly separate.
- `.forgejo/workflows/test.yml` — pre-merge tests.
- `.forgejo/workflows/publish.yml` — publish flow.

**Modified:**
- `v2/PUBLILO_CLI.md`'s "CI consumer-side test" item — finally
  achievable.
- Whatever build-bus integration ends up looking like.

## Related

- [[v2/PUBLILO_CLI.md]] — `celilo publish` is the thing CI
  invokes. The verdaccio integration tests added in that doc's
  Phase 5 are what the pre-merge CI step runs.
- [[v2/BUILD_BUS.md]] — CI is the natural source of publish
  events; build-bus is what distributes them.
- [[v2/MODULES_SHIP_E2E_FIXTURES.md]] — module-fixture rebuilds
  are CI-triggered.
- [[v2/MANAGEMENT_AS_NETAPP.md]] — adjacent operational concern;
  the management plane becoming a module overlaps with where CI
  itself ends up running.
- [[v2/V2_ROADMAP.md]] — needs this entry added the next time
  the roadmap doc is refreshed.
