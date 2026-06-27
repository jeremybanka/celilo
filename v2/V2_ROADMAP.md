# V2 Roadmap — How the v2 Design Docs Fit Together

claude --resume 2ed3f4c6-7880-4778-b389-781caa55bdb8

## Status

**Updated 2026-06-14.** Coordinating doc for the v2 design documents.
This page tracks what's shipped, what's pending, and what's next.

**Headline since the last refresh: the production cutover happened.**
`celilo-mgr` is now the production management plane — the migration
playbook ran (2026-05-31), the fleet reconciled to 7/7 under
celilo-mgr, and the first post-migration coordinated publish landed
2026-06-10 (`@celilo/cli 0.5.0-alpha.0` + 15 modules). turnip is
functionally a dev client; the formal Phase G cutover (dev-only
docs/config) is the only migration step still open. The migration
shook out ~45 issues (ISS-0048..0092); the resolved ones live in
`v2/issues/archive/`. The known open wound is the event-bus
subscription chain on celilo-mgr (ISS-0086/0088/0091).

**Newer (2026-06-14): the forge self-hosts now.** The `infra` repo
graduated from private GitHub to a public, history-scrubbed repo on the
celilo-deployed Forgejo (`celilo/celilo`, AGPL) — [[v2/CI_PIPELINE.md]]
Phase 3's repo-migration push. The self-hosted runner (Phase 2) is
freshly designed in [[v2/FORGEJO_RUNNER.md]] and is next-up.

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
| [[v2/BUILD_BUS.md]] | **Reworked** to forge-CI → celilo-registry → poll-CD (the signed-webhook relay was rejected — celilo-mgr polls, no inbound port). `module upgrade` verb + registry-poll CD + scoped publish tokens + `source_forge.registerRepo`. | **Phases 1-3 shipped to the live fleet (2026-06-23):** celilo-mgr on cli 0.6.0 + capabilities 0.5.0, all 6 modules VERIFIED, forge token re-minted (write:repository), poll-CD wired (`timer.tick.15m`), e2e-proven. **Phase 4 (lunacycle reference) in progress** — publish/deploy lunacycle + the builder VM (ISS-0129) remain. |
| [[v2/MANAGEMENT_AS_NETAPP.md]] | celilo-mgmt becomes a real module. | **Phases 1, 2, 3, 5, 6 shipped.** Phase 4 (backup/restore) moved into SYSTEM_BACKUP — also shipped. |
| [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] | Management-server backup as celilo-mgmt's `on_backup` hook. New doc; spun out of MANAGEMENT_AS_NETAPP Phase 4. | **Phases 1-4 shipped.** Phase 5 (scheduled backups) deferred (needs cron in events daemon). |
| [[v2/CELILO_BASE.md]] | Base-module aspects — per-zone fleet configuration via module composition. Spun out of forgejo's OIDC-issuer-resolution needs. | **Phases 1 + 1b shipped** (aspect mechanism + knot-unbound-internal aspect + forgejo e2e using it). **Phase 1c** (Proxmox terraform persistence) and **Phase 2** (additional triggers, fleet command surface) pending. |
| [[v2/CI_PIPELINE.md]] | Forgejo as a celilo module + runner + workflows. Merged with the former FORGEJO.md. | **Phase 1 shipped** (forgejo server module, 1.1-1.6 — OIDC, SSH, e2e green incl. real git push). **Phase 3 repo-migration push DONE (2026-06-14): the public, history-scrubbed `infra` repo now self-hosts on the forge at `celilo/celilo`** (AGPL, 838 commits; `.forgejo/workflows/*` await the runner). Runner (Phase 2) **SHIPPED (2026-06-14)** — `source_forge` capability + `modules/forgejo-runner` (light, host-mode), cele2e-green incl. real registration against the forge ([[v2/FORGEJO_RUNNER.md]] Phases A+B). **Next: Phase C** (`.forgejo/workflows/ci.yml`). Phases 4-6 (publish workflow, build-bus emit, GitHub mirror) pending. |
| [[v2/FORGEJO_RUNNER.md]] | Self-hosted Forgejo Actions runner as a celilo module (CI_PIPELINE Phase 2, expanded). New `modules/forgejo-runner/` + a `source_forge` capability on the server; host-mode execution; light/builder profiles. | **Phases A+B SHIPPED (2026-06-14):** `source_forge` capability (5528baa) + `modules/forgejo-runner` light module (259a513), cele2e-green — deploys, SSH-registers against the real forge, runs as a daemon. **Phase C (CI workflow) next**; the Docker `builder` profile (D) + ISS-0110 (runner deregistration) deferred. |
| [[v2/MODULES_SHIP_E2E_FIXTURES.md]] | Modules own their e2e variants; cele2e fetches from celilo.computer. | **Design open.** Architectural questions still to resolve. Absorbed PUBLILO Phase 6. |
| [[v2/NPM_CACHE_NODE.md]] | Self-hosted npm proxy + write-through publish. | **Phase 1 shipped** (read-through cache, e2e green). Phases 2-5 (security-scan daemon, write-through publish, `npm_registry` capability, peer chaining) pending. |
| [[v2/E2E_STATIC_CHECK.md]] | Catch ordering / config mistakes in cele2e tests before Docker boots. New doc; spun out of forgejo-deploy.test.ts iteration. | **Design captured.** Not implemented. |
| [[v2/CELILO_MGMT_MIGRATION.md]] | Playbook: move production celilo state from `turnip` (laptop) to `celilo-mgr` (10.0.120.10). First real production deploy of MANAGEMENT_AS_NETAPP. | **EXECUTED (2026-05-31).** celilo-mgr controls the fleet 7/7; first post-migration publish landed 2026-06-10. Phase G (cut turnip to dev-only) pending. The run surfaced ~45 issues (ISS-0048..0092); biggest open gap: event-bus subscriptions didn't survive (ISS-0086/0088/0091). |
| [[v2/CELILO_APT_PACKAGE.md]] | `apt install celilo` as the canonical production install path. Local install at `/var/celilo`, mise-pinned bun, signed apt repo at apt.celilo.computer. | **Phases 1-4 SHIPPED** (debs build for both arches, celilo-apt-repo module deployed, 6-stage cele2e green; the migration installed from it). Phase 5 (CI-automated deb publish) pending — needs CI_PIPELINE Phase 2. |
| [[v2/CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md]] | `celilo-bootstrap` meta-package — combines `celilo` + management-server defaults. `apt install celilo-bootstrap` produces a working mgmt box in one step. | **SHIPPED (2026-05-30) — validated end-to-end.** Zero-prompt design (no debconf). Full `apt install celilo-bootstrap` cele2e is GREEN (`e2e/tests/bootstrap-apt.test.ts`, ~76s): a vanilla box installs from a simulated apt repo (`apt.celilo.lab`, mirrors `apt.celilo.computer`) and self-deploys celilo-mgmt over the local connection (machine add 127.0.0.1 → no SSH/key, `ansible_connection=local`), running as the unprivileged celilo user and `become: root` via the shipped broad sudo grant. The e2e surfaced + fixed four real bugs: (1) the deploy can't run synchronously in the postinst (apt-inside-dpkg reentrancy) → now DEFERRED via a systemd-oneshot-or-detached `deploy-once.sh` that waits for the apt lock; (2) `apt-key` is gone in Debian trixie → role uses the signed-by keyring + native arch; (3) deb⟂module state-dir split → reconciled on `/var/celilo` (deb `CELILO_DATA_DIR`, module `db_path`, role no longer chowns the dir to root); (4) the role's `bun add -g` clobbered the deb's celilo wrapper → skipped when celilo is present. `install_docker`/`install_terraform` now default false (the deb provides docker.io; terraform on-demand). Built on the localhost local-connection deploy core (also SHIPPED). |
| [[v2/E2E_NETWORK_RANDOMIZATION.md]] | Randomize the e2e harness's `internal` /24 per run so no specific address range can be hard-coded into celilo. Stronger, integration-level version of NETWORK_CONFIG_TO_FIREWALL's product-level fix. | **Draft — deferred.** ~97 internal-IP hard-codings across ~15 test files + generator; do only on a green honest-harness baseline. Cheap product-level guarantee (randomized discovery unit test) ships with NETWORK_CONFIG_TO_FIREWALL Phase 1. |
| [[v2/NETWORK_CONFIG_TO_FIREWALL.md]] | Progressive zone disclosure: celilo-mgmt discovers only the `internal` zone (+ DNS) it sits on; `dmz`/`app`/`secure` appear only when a firewall (`iptables`) provides them. Stops defaulting network addressing; makes celilo-mgmt question-free. Prerequisite for a silent `apt install celilo-bootstrap`. | **Phases 1+2 SHIPPED 2026-05-30** (commits 7ff94a5 + e55d324): stop-defaulting + discovery, iptables `provided_networks`, honest e2e harness (`deployFirewall`; full 21/21 regression green), celilo-mgmt deploy e2e (surfaced+fixed 8 latent bugs incl. 3 privilege-check blind spots that would have broken the migration). **Phase 3 SHIPPED 2026-05-30**: `dns_internal` handoff — deploying knot-unbound-internal repoints system `dns.primary` at it (prior upstream → `dns.fallback`); validated in aspect-fanout. **Phase 4 SHIPPED** with CELILO_BOOTSTRAP_VIRTUAL_PACKAGE — the zero-prompt `apt install celilo-bootstrap` e2e is exactly Phase 4's done-when. Deferred: DHCP coordination in `internal`; e2e internal-subnet randomization ([[v2/E2E_NETWORK_RANDOMIZATION.md]]). |
| [[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]] | First-class `hook:`/`hook_inputs:` subscription mode — a module reacts to an event by running one of its own hooks, via a single generic `celilo events run-hook` subprocess runner (fault-isolated). Replaces the bespoke `celilo internal-dns handle-event` command. Spun out of INTERNAL_DNS D5. | **SHIPPED (2026-06-02).** Schema + generic `events run-hook` runner + subscribe-time synthesis; subscriber-is-provider deleted the DNS bridge; backfill at deploy. L6 e2e dispatcher in; `technitium-pipeline` (+ a register/deregister stage) and `knot-unbound-dns` green. Surfaced+fixed 5 latent bugs (dispatcher SQLITE_MISMATCH, e2e npm CA trust, 3 homebridge deploy bugs); filed ISS-0008/0009. |
| [[v2/ISSUE_DATABASE.md]] | Tracked tech-debt / audit / design-defect database. Distinct from `KNOWN_TEST_FAILURES.md` (transient). | **Migrated to Forgejo 2026-06-27.** The 162 local `v2/issues/` YAML tickets were moved to issues in the `celilo/celilo` Forgejo project (https://git.celilo.computer/celilo/celilo/issues); the local YAML database is retired. See [[v2/ISSUE_DATABASE.md]] (now a tombstone) and CLAUDE.md → Issue Filing Protocol. |
| [[v2/PROXMOX_CAPACITY_AND_LIFECYCLE.md]] | Capacity-aware placement, safe resize, node cordon, LXC migration between nodes — plus a high-fidelity Proxmox e2e simulator as an explicit goal. New doc (2026-06, reviewed); spun out of live-migration pain (destructive terraform REPLACE, ISS-0055/0057). | **Design reviewed; phased into tickets ISS-0059..0062.** Phase 0 (`requires.machine` → `requires.system` rename, ISS-0059) **shipped**; redeploy-keeps-node + ssh-key-drift fixes (ISS-0089/0090) shipped 2026-06-10. Remaining phases unscheduled. |

## What's shipped (since the original roadmap)

Major bodies of work landed:

**Publishing pipeline.**
- `bun run publish --alpha` / `--promote` (FIRST_PUBLILO).
- `scripts/publish.ts` graduated to a real plan/execute CLI with
  changesets, dry-run, stale-detection (PUBLILO 1-5).

**Build bus.** (Reworked — the signed-webhook relay was rejected for forge-CI →
registry → poll-CD. Phases 1-3 shipped to the live fleet 2026-06-23.)
- ✅ `module upgrade` verb + deploy-posture classifier (ISS-0138, resolved).
- ✅ Registry-poll CD job — `celilo-mgmt.registry-poll → timer.tick.15m → module upgrade` (ISS-0139, resolved).
- ✅ Scoped publish tokens + `source_forge.registerRepo` + `registry_publish` capability (ISS-0140, resolved).
- ⏳ lunacycle reference app: publish/deploy + `register-forge` in prod; builder VM (ISS-0129); first full merge→publish→poll→fleet demo (ISS-0141, in-progress).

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

**Forgejo — public repo now self-hosted (2026-06-14).**
- The `infra` repo graduated from private GitHub to a public,
  history-scrubbed repo on the celilo-deployed forge (`celilo/celilo`,
  AGPL-3.0, 838 commits). `git filter-repo` removed the home-lab lineage
  (`reference_implementation/` + the pre-rename root `ansible/`/`terraform/`)
  and genericized real IPs / domains / author identity; the real config
  moved to a private `forgejo-admin/infra-private`. This is CI_PIPELINE
  Phase 3's repo-migration push — the forge now hosts its own source.
  `.forgejo/workflows/*` still await the runner (Phase 2).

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

**Production cutover (2026-05-28 → 2026-06-10) — the big one.**
- CELILO_APT_PACKAGE Phases 1-4: nfpm-built `celilo` deb (both
  arches), `modules/celilo-apt-repo/` (reprepro + GPG behind Caddy),
  6-stage cele2e green ending in `apt install celilo` on a vanilla
  box.
- CELILO_BOOTSTRAP_VIRTUAL_PACKAGE: zero-prompt
  `apt install celilo-bootstrap` self-deploys celilo-mgmt over a
  local Ansible connection; e2e green. This also closed
  NETWORK_CONFIG_TO_FIREWALL Phase 4.
- CELILO_MGMT_MIGRATION executed 2026-05-31: backup on turnip →
  bootstrap celilo-mgr via apt → `restore --force`. celilo-mgr now
  controls the fleet 7/7.
- Hardening fallout: the migration + first weeks of production
  surfaced ~45 issues (ISS-0048..0092). Landed fixes include
  self-contained module backups + restore source-path reconcile
  (ISS-0051/0052), redeploy pinning a container to its actual node
  (ISS-0090), ssh-key drift ignored on redeploy (ISS-0089),
  prerelease publish tagging (ISS-0083), fail-loud zero-provider
  route reconcile (ISS-0087), authentik LXC resize (ISS-0054), and
  the `requires.machine` → `requires.system` rename (ISS-0059).
- First post-migration coordinated publish (2026-06-10):
  `@celilo/cli 0.5.0-alpha.0` + 15 modules.

## What's pending

**Immediate next.** [[v2/CI_PIPELINE.md]] Phase C / [[v2/FORGEJO_RUNNER.md]]
Phase C — `.forgejo/workflows/ci.yml` (`bun run setup` + test + biome + tsc on
push), now that the runner exists. Phases A+B (the `source_forge` capability + the
host-mode `light` runner module) **shipped 2026-06-14, cele2e-green** — the
runner deploys, SSH-registers against the real forge, and runs as a daemon.
That unblocks PUBLILO Phase 5's CI consumer test, BUILD_BUS Phase 5
publish-event emission, NPM_CACHE_NODE Phase 4 (`npm_registry` the runner
consumes), MODULES_SHIP_E2E_FIXTURES Phase 2, and the now-live forge's own
`.forgejo/workflows/*`.

**After the runner.** CI_PIPELINE Phases 3-6: repo migration **(push
done 2026-06-14; `.forgejo/workflows/*` remain)**, publish workflow
(~1d), build-bus emission (~0.5d), GitHub mirror (trivial — the private
GitHub repo can flip to a read-only mirror). ~1.5 days additional after
Phase 2 lands.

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

**Production cutover initiative — DONE (2026-05-31), tail items open.**
The three coupled docs landed and the migration ran: apt packages
(CELILO_APT_PACKAGE 1-4), the bootstrap meta-package
(CELILO_BOOTSTRAP_VIRTUAL_PACKAGE), and the migration itself
(CELILO_MGMT_MIGRATION). celilo graduated from "dev laptop with real
state" to "production fleet with a real management server" — every
production deploy now uses the apt-install path. Remaining tail:

1. **Migration Phase G** — formally cut turnip over to dev-only.
2. **CELILO_APT_PACKAGE Phase 5** — CI automation via forgejo-runner
   + build-bus webhook + `apt_publish` capability. Needs CI_PIPELINE
   Phase 2. Estimated ~1-2 days after the runner lands.
3. **Event-bus subscription gap (production deficiency).** The
   migration dropped event-bus subscriptions: celilo-mgr has no
   running event dispatcher (ISS-0086), backup omits the
   subscribers table (ISS-0088), and `module update` doesn't
   (re)register subscriptions (ISS-0091). Until fixed, the
   `on_upstream_publish` self-update flow and hook subscriptions
   are dark in production. Competes with CI_PIPELINE Phase 2 for
   "next" — it's a regression, not new capability.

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
                                                             Phase 4 capability;
                                                             CELILO_APT Phase 5
                                                             deb publish)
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
