# V2 Roadmap — How the v2 Design Docs Fit Together

claude --resume 2ed3f4c6-7880-4778-b389-781caa55bdb8

## Status

**Updated 2026-05-27.** Coordinating doc for the v2 design documents.
This page tracks what's shipped, what's pending, and what's next.

Originally drafted 2026-05-13 with six docs and a four-wave plan; the
real implementation order diverged as a few specs grew
(MANAGEMENT_AS_NETAPP needed SYSTEM_BACKUP first; the publish work
shipped ahead of build-bus; CELILO_BASE was spun out mid-stream when
forgejo's aspect needs surfaced). The current state below replaces the
original wave assignments.

## The docs

| Doc | One-line | Status |
|---|---|---|
| [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] | `--alpha` / `--promote` flags in `scripts/publish.ts`. | **Shipped.** `-beta` extension still pending build-bus signals. |
| [[v2/PUBLILO_CLI.md]] | Graduate `scripts/publish.ts` into a real CLI. Plan/execute split, changesets. | **Phases 1-5 shipped.** Phase 6 (`celilo publish e2e`) moved into MODULES_SHIP_E2E_FIXTURES. |
| [[v2/BUILD_BUS.md]] | Cross-machine publish-event flow via signed HTTP webhooks. | **Phases 1-4 + 6 shipped.** Phase 5 (cross-machine fan-out) pending. |
| [[v2/MANAGEMENT_AS_NETAPP.md]] | celilo-mgmt becomes a real module. | **Phases 1, 2, 3, 5, 6 shipped.** Phase 4 (backup/restore) moved into SYSTEM_BACKUP — also shipped. |
| [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] | Management-server backup as celilo-mgmt's `on_backup` hook. New doc; spun out of MANAGEMENT_AS_NETAPP Phase 4. | **Phases 1-4 shipped.** Phase 5 (scheduled backups) deferred (needs cron in events daemon). |
| [[v2/CELILO_BASE.md]] | Base-module aspects — per-zone fleet configuration via module composition. Spun out of forgejo's OIDC-issuer-resolution needs. | **Phases 1 + 1b shipped** (aspect mechanism + knot-unbound-internal aspect + forgejo e2e using it). **Phase 1c** (Proxmox terraform persistence) and **Phase 2** (additional triggers, fleet command surface) pending. |
| [[v2/CI_PIPELINE.md]] | Forgejo as a celilo module + runner + workflows. Merged with the former FORGEJO.md. | **Phase 1 shipped** (forgejo server module, 1.1 through 1.6 — OIDC, SSH, e2e green incl. real git push). Phases 2-6 (runner, repo migration, publish workflow, build-bus emit, public mirror) pending. **Phase 2 is next up.** |
| [[v2/MODULES_SHIP_E2E_FIXTURES.md]] | Modules own their e2e variants; cele2e fetches from celilo.computer. | **Design open.** Architectural questions still to resolve. Absorbed PUBLILO Phase 6. |
| [[v2/NPM_CACHE_NODE.md]] | Self-hosted npm proxy + write-through publish. | **Phase 1 shipped** (read-through cache, e2e green). Phases 2-5 (security-scan daemon, write-through publish, `npm_registry` capability, peer chaining) pending. |
| [[v2/E2E_STATIC_CHECK.md]] | Catch ordering / config mistakes in cele2e tests before Docker boots. New doc; spun out of forgejo-deploy.test.ts iteration. | **Design captured.** Not implemented. |
| [[v2/CELILO_MGMT_MIGRATION.md]] | Playbook: move production celilo state from `turnip` (laptop) to `celilo-mgr` (10.0.120.10). First real production deploy of MANAGEMENT_AS_NETAPP. | **Draft — blocked on prereqs.** Gated on apt package (P2 below) and migration e2e test (P5 below). |
| [[v2/CELILO_APT_PACKAGE.md]] | `apt install celilo` as the canonical production install path. Local install at `/var/celilo`, mise-pinned bun, signed apt repo at apt.celilo.computer. | **Draft.** Hard prereq for CELILO_MGMT_MIGRATION. 5 phases planned; first 4 land before migration, CI publish (Phase 5) lands last. |
| [[v2/CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md]] | `celilo-bootstrap` meta-package — combines `celilo` + management-server defaults. `apt install celilo-bootstrap` produces a working mgmt box in one step. | **SHIPPED (2026-05-30) — validated end-to-end.** Zero-prompt design (no debconf). Full `apt install celilo-bootstrap` cele2e is GREEN (`e2e/tests/bootstrap-apt.test.ts`, ~76s): a vanilla box installs from a simulated apt repo (`apt.celilo.lab`, mirrors `apt.celilo.computer`) and self-deploys celilo-mgmt over the local connection (machine add 127.0.0.1 → no SSH/key, `ansible_connection=local`), running as the unprivileged celilo user and `become: root` via the shipped broad sudo grant. The e2e surfaced + fixed four real bugs: (1) the deploy can't run synchronously in the postinst (apt-inside-dpkg reentrancy) → now DEFERRED via a systemd-oneshot-or-detached `deploy-once.sh` that waits for the apt lock; (2) `apt-key` is gone in Debian trixie → role uses the signed-by keyring + native arch; (3) deb⟂module state-dir split → reconciled on `/var/celilo` (deb `CELILO_DATA_DIR`, module `db_path`, role no longer chowns the dir to root); (4) the role's `bun add -g` clobbered the deb's celilo wrapper → skipped when celilo is present. `install_docker`/`install_terraform` now default false (the deb provides docker.io; terraform on-demand). Built on the localhost local-connection deploy core (also SHIPPED). |
| [[v2/E2E_NETWORK_RANDOMIZATION.md]] | Randomize the e2e harness's `internal` /24 per run so no specific address range can be hard-coded into celilo. Stronger, integration-level version of NETWORK_CONFIG_TO_FIREWALL's product-level fix. | **Draft — deferred.** ~97 internal-IP hard-codings across ~15 test files + generator; do only on a green honest-harness baseline. Cheap product-level guarantee (randomized discovery unit test) ships with NETWORK_CONFIG_TO_FIREWALL Phase 1. |
| [[v2/NETWORK_CONFIG_TO_FIREWALL.md]] | Progressive zone disclosure: celilo-mgmt discovers only the `internal` zone (+ DNS) it sits on; `dmz`/`app`/`secure` appear only when a firewall (`iptables`) provides them. Stops defaulting network addressing; makes celilo-mgmt question-free. Prerequisite for a silent `apt install celilo-bootstrap`. | **Phases 1+2 SHIPPED 2026-05-30** (commits 7ff94a5 + e55d324): stop-defaulting + discovery, iptables `provided_networks`, honest e2e harness (`deployFirewall`; full 21/21 regression green), celilo-mgmt deploy e2e (surfaced+fixed 8 latent bugs incl. 3 privilege-check blind spots that would have broken the migration). **Phase 3 SHIPPED 2026-05-30**: `dns_internal` handoff — deploying knot-unbound-internal repoints system `dns.primary` at it (prior upstream → `dns.fallback`); validated in aspect-fanout. **Phase 4** (unblocks `celilo-bootstrap`) pending. Deferred: DHCP coordination in `internal`; e2e internal-subnet randomization ([[v2/E2E_NETWORK_RANDOMIZATION.md]]). |
| [[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]] | First-class `hook:`/`hook_inputs:` subscription mode — a module reacts to an event by running one of its own hooks, via a single generic `celilo events run-hook` subprocess runner (fault-isolated). Replaces the bespoke `celilo internal-dns handle-event` command. Spun out of INTERNAL_DNS D5. | **SHIPPED (2026-06-02).** Schema + generic `events run-hook` runner + subscribe-time synthesis; subscriber-is-provider deleted the DNS bridge; backfill at deploy. L6 e2e dispatcher in; `technitium-pipeline` (+ a register/deregister stage) and `knot-unbound-dns` green. Surfaced+fixed 5 latent bugs (dispatcher SQLITE_MISMATCH, e2e npm CA trust, 3 homebridge deploy bugs); filed ISS-0008/0009. |
| [[v2/ISSUE_DATABASE.md]] | Tracked tech-debt / audit / design-defect database — a directory of YAML files at `v2/issues/`, one defect *class* per file, with a definition-of-done that includes a recurrence gate. Distinct from `KNOWN_TEST_FAILURES.md` (transient). | **Accepted — schema settled.** `v2/issues/` seeded with ISS-0001..0006 (hand-rolled hook types, string-vs-literal-union, exterminate `primary_domain`, "no surprises" vs best-effort, module scripts not tsc-gated, imports typed `unknown`). Sequential ids, no `owner:`/build-bus-emit. Generator interface→type fix (part of ISS-0005) landed alongside. |

## What's shipped (since the original roadmap)

Major bodies of work landed:

**Publishing pipeline.**
- `bun run publish --alpha` / `--promote` (FIRST_PUBLILO).
- `scripts/publish.ts` graduated to a real plan/execute CLI with
  changesets, dry-run, stale-detection (PUBLILO 1-5).

**Build bus.**
- Signed HTTP webhook receiver behind Caddy.
- Per-module `on_upstream_publish` hook contract.
- Local hook dispatcher.
- Subscriber/delivery store (BUILD_BUS 1-4 + 6).

**celilo-mgmt as a module.**
- `modules/celilo-mgmt/` with manifest, ansible role, on_install hook
  that wires DNS / SSH / DB init / self-machine-registration.
- `bootstrap.sh` on celilo.computer replaces `install.sh` for the
  fresh-mgmt-box flow.
- `celilo system apply-config` headless config writer.
- `celilo system init` deprecation banner.
- `on_upstream_publish` self-update hook (MANAGEMENT_AS_NETAPP
  1-3 + 5-6).

**Backup + restore.**
- `module_operations` table + in-flight refusal across deploy /
  uninstall / backup / restore.
- Self-describing backup envelope (manifest.json + schemaVersion
  inside the encrypted tar).
- `cross_module_read` privilege + allow-list (celilo-mgmt only).
- celilo-mgmt's `on_backup` / `on_restore` hooks gather and lay
  down DB + master.key + machine pool + every module's TF state.
- `celilo restore --from <file>` top-level command with
  non-destructive pre-flight + post-hook system-file swap +
  Drizzle migration run (SYSTEM_BACKUP 1-4).

**Base-module aspects.**
- Manifest schema for `base_modules:` aspect declarations + a
  per-zone fan-out engine in the framework.
- Operator approval at `celilo module import` time (security-
  conscious consent — no opt-in step at deploy time).
- `knot-unbound-internal` ships the first real aspect: every
  system in app/secure/internal/dmz zones gets its `/etc/resolv
  .conf` rewritten to point at knot, plus a base `unbound`
  stub for non-LAN names.
- `ansible_vars` plumbing on aspects + shared template resolver
  so aspect bodies can use the same `$self:` / `$capability:`
  surface module hooks do.
- e2e: forgejo deploys after knot and inherits the LAN DNS
  config via the aspect mechanism (CELILO_BASE Phase 1b).

**Forgejo CI pipeline — Phase 1.**
- `modules/forgejo/` complete: manifest, terraform LXC, Ansible
  role wiring SQLite + Forgejo binary + systemd.
- `setup.ts` on_install hook: public_web reverse-proxy + dns_registrar
  A record + dns_internal split-horizon (forgejo.<domain> internal
  → caddy DMZ) + Authentik OIDC client creation + group-mapping
  admin auth + `firewall.exposeService` for git over SSH:2222 +
  internal SSH via `git-ssh.<fqdn>` dedicated hostname.
- e2e green: stages 1-6 incl. bootstrap-admin login, OIDC sign-in
  via Authentik, git clone over HTTPS, git push over SSH (both
  external/fw-ext vantage and internal/management vantage),
  real bun-project push (not just a README).
- Three celilo framework defects fixed along the way:
  `flattenPorts` now throws on invalid spec (was returning `[]`);
  `firewall.exposeService` now throws when no rules can be
  installed (was silently succeeding); `module_configs` storage
  uses `valueJson` consistently for type fidelity (numbers and
  booleans no longer round-trip as strings).

**NPM cache node — Phase 1.**
- `modules/npm-cache-node/` complete: manifest + Ansible role +
  systemd unit (hardened, mode-3000 unprivileged port) + Bun
  proxy server (Bun.serve, 4 routes: `/-/ping`, packument fetch,
  tarball fetch, scoped + unscoped).
- Storage layout: `<dataDir>/<scope>/<name>/<version>.tgz` with
  atomic .tmp+rename writes and sha-512 integrity verification.
- Setup hook wires public_web reverse-proxy + dns_registrar
  A record + optional dns_internal split-horizon
  (`npm-internal.<fqdn>` for in-LAN consumers).
- e2e green: prereqs → pass-through cache populates → second
  install is a cache hit (zero new upstream MISS) → uncached
  install fails loudly when upstream is unreachable → clean
  uninstall.

**CLI surface.**
- `celilo module backup <id>` replaces `celilo backup create <id>`
  (deprecation banner on the old form for one release).
- `celilo restore` top-level command.

## What's pending

**Immediate next.** [[v2/CI_PIPELINE.md]] Phase 2 — self-hosted
forgejo-runner module. Estimated ~1 day. Strategic unblocker —
PUBLILO Phase 5's CI consumer test, BUILD_BUS Phase 5 publish-event
emission from CI, NPM_CACHE_NODE Phase 4 (`npm_registry` capability
that the runner consumes), and MODULES_SHIP_E2E_FIXTURES Phase 2 all
need the runner to exist.

**After the runner.** CI_PIPELINE Phases 3-6: repo migration (~0.5d),
publish workflow (~1d), build-bus emission (~0.5d), GitHub mirror
(trivial). ~2 days additional after Phase 2 lands.

**Open-design work.** MODULES_SHIP_E2E_FIXTURES — needs an
architectural conversation (Path A vs B for fixture ownership;
local-dev shape; caching policy). The doc is "more survey than
commitment" today. Schedule a focused design session before any
implementation.

**Adjacent to CI work.** NPM_CACHE_NODE Phases 2-5:
- Phase 2 (security-scan daemon — cron walks cache, matches
  versions against advisory feeds, quarantines bad ones).
- Phase 3 (write-through publish — `PUT /publish`, forwarding
  policy, debounce/hold-alpha).
- Phase 4 (`npm_registry` capability — runner declares it as a
  dependency; cache emits registry URL + publish-token data).
  **Naturally pairs with CI_PIPELINE Phase 4** since the
  publish workflow needs `npm_registry` to know where to push.
- Phase 5 (peer chaining — `upstream_registry` points at another
  cache node; ties into BUILD_BUS Phase 5 fan-out).

**Foundational follow-ups.** CELILO_BASE Phase 1c (Proxmox
terraform aspect persistence — D5 second half) and Phase 2
(additional triggers like `on_capability_data_change`, fleet
command surface). Not blocking other v2 work today but will be
needed before more modules declare aspects.

**Quality-of-life.** [[v2/E2E_STATIC_CHECK.md]] — implement the
static-check pass for cele2e test files. Catches "deploy without
prerequisite imported," "deploy without required config set,"
etc. before Docker boots. ~0.5d. Pays back fast given how often
the operator + Claude iterate on e2e tests during module bring-up.

**Deferred.** SYSTEM_BACKUP Phase 5 (scheduled backups via events
daemon) needs cron-like scheduling in the events daemon, which
doesn't exist yet. The operator can wire their own crontab to run
`celilo module backup celilo-mgmt` until a scheduler lands.

**Deferred.** FIRST_PUBLILO_ALPHA_TAGGING `--promote-beta` — needs
verify.passed / verify.failed signals on the build bus, which is
BUILD_BUS Phase 5 territory.

**Production cutover initiative (new, 2026-05-28).** Three coupled docs
land together to put celilo into real production on `celilo-mgr` for
the first time:

1. **CELILO_APT_PACKAGE** Phases 1-4 — `apt install celilo` works
   end-to-end, manually-built debs uploaded to the apt repo (no CI
   automation yet). Estimated ~3-5 days.
   - **Phase 1 SHIPPED 2026-05-28** — nfpm-built `celilo_0.3.30_<arch>.deb`
     (4.5 KB), validated end-to-end in Ubuntu 24.04 container: postinst
     creates `celilo` user + `/var/celilo`, mise downloads pinned bun
     + terraform, `bun add @celilo/cli` produces working install,
     `celilo --version` → `celilo 0.3.30`.
   - **Phase 2 SHIPPED 2026-05-28** — both arm64 + amd64 debs build
     via `bun run build:deb`.
   - **Phase 3 SHIPPED 2026-05-28** — `modules/celilo-apt-repo/`
     scaffolded: manifest with `apt_publish` capability + caddy/dns
     requires, Ansible role (reprepro + GPG import + Bun systemd unit),
     on_install hook (caddy reverse_proxy + dns_registrar A record).
     Module imports cleanly via `celilo module import`. Needs Proxmox
     deploy + Phase 4 cele2e to fully validate.
   - **Phase 4 SHIPPED 2026-05-29** — 6-stage cele2e test
     (`modules/celilo-apt-repo/e2e/celilo-apt-deploy.test.ts`) green
     (6/6, 4m20s): deploy → DNS+TLS → /gpg → upload .deb (reprepro
     `includedeb` populates `pool/`) → apt update → `apt install
     celilo` → `celilo --version` = 0.3.30. Known limitation: the
     install client is `fw-ext` (external vantage) because an internal
     node hits hairpin NAT reaching `apt.<domain>`; production
     internal-client access needs `dns_internal` split-horizon (the
     npm-cache-node pattern). All apt-package prereqs for the migration
     are now cleared.
2. **CELILO_MGMT_MIGRATION** — backup turnip → bootstrap celilo-mgr
   via apt → restore. Runs once the above is green. Estimated ~1
   day (the migration window itself), preceded by the e2e test
   prerequisite (~1-2 days).
3. **CELILO_APT_PACKAGE** Phase 5 — CI automation via
   forgejo-runner + build-bus webhook + `apt_publish` capability.
   Runs AFTER migration is live; needs CI_PIPELINE Phase 2 as a
   prereq. Estimated ~1-2 days after CI_PIPELINE Phase 2 lands.
4. **CELILO_BOOTSTRAP_VIRTUAL_PACKAGE** — v1.1 follow-up; not
   blocking. Adds the meta-package for one-step mgmt-box installs.
   Estimated ~0.5 day.

This initiative is what graduates celilo from "dev laptop with real
state" to "production fleet with a real management server." After it
lands, every production deploy uses the apt-install path; turnip
becomes a dev-only client.

## Dependency snapshot (current)

```
       ┌───────────────────────┐
       │   CI_PIPELINE         │ ◄── Phase 1 SHIPPED.
       │   Phase 2 (runner)    │ ◄── NEXT UP.
       └────────┬──────────────┘
                │ enables
        ┌───────┼────────────────────────┬────────────────────────┐
        ▼       ▼                        ▼                        ▼
  PUBLILO     BUILD_BUS                MODULES_SHIP_E2E_      CI publish
  Phase 5     Phase 5 (cross-machine    FIXTURES Phase 2+    workflows
  (CI         publish events fan-out)                       (CI_PIPELINE
  consumer                                                   Phase 4 — needs
  test)                                                      NPM_CACHE_NODE
                                                             Phase 4 capability)
```

NPM_CACHE_NODE Phase 4 (`npm_registry` capability) and CI_PIPELINE
Phase 4 (publish workflow) want to land together — the workflow
consumes the capability. Other pending work has fewer dependencies:
CELILO_BASE Phases 1c+2 and E2E_STATIC_CHECK ship independently;
MODULES_SHIP_E2E_FIXTURES depends on a design conversation more
than on other v2 specs.

## What this roadmap does NOT commit to

- **A start date for anything beyond CI_PIPELINE Phase 2.** That one
  is the next-up; subsequent work is operator-driven prioritization.
- **The order of NPM_CACHE_NODE Phases 2-5.** Phase 4 pairs with
  CI_PIPELINE Phase 4; the other three are unscheduled.
- **MODULES_SHIP_E2E_FIXTURES path resolution.** Q1 + Q2 + Q3 stay
  open until a focused design session.
- **Whether the events daemon gets cron scheduling.** Punted from
  SYSTEM_BACKUP Phase 5. Operator's crontab covers the gap.

## Related

- All v2/*.md design docs.
- [[project-publilo-vision]] — the memory entry for the publish
  initiative.
- [[project-build-bus-vision]] — the memory entry for the bus.
- [[project-management-as-netapp]] — celilo-mgmt as a module.
