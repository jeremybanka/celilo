# V2 Roadmap — How the v2 Design Docs Fit Together

claude --resume 2ed3f4c6-7880-4778-b389-781caa55bdb8

## Status

**Updated 2026-06-30.** Coordinating doc for the v2 design documents.
This page tracks what's shipped, what's pending, and what's next.

**Headline: the v2 spine is built; the project is now in a
convergence/hardening phase it never originally framed.** Everything the
original v2 plan set out to build is in production — publish pipeline,
celilo-mgmt-as-a-module + backup/restore, `apt install` + bootstrap +
the celilo-mgr cutover, progressive zone disclosure, event-driven hooks,
base-module aspects, the self-hosted Forgejo + runner + repo, and **CI
now runs on a self-hosted `forgejo-builder` VM** (PRs merge through
Forgejo CI daily). That last one is *past* the old "immediate next"
(CI_PIPELINE Phase C). The day-to-day work has shifted from shipping the
plan to making it trustworthy.

**The work today is five hardening fronts + two in-flight
re-architecture initiatives** (see "Where the work is now" below), not
the original four-wave feature plan. In one line each:

1. **DNS split-horizon / `natIp` correctness** — the dominant theme. An
   early wrong turn (modules doing their own DNS-pinning) is being
   unwound in favor of a proper source-based split-horizon resolver.
   "It was DNS." Un-indexed until now: the whole `INTERNAL_DNS_*` /
   addressing doc set (below).
2. **e2e-confidence** — stop the suite from passing through prod bugs;
   assert from a least-privileged vantage, self-diagnosing waits, no
   ambient-red. Nightly may run long; it must be *reliable*.
3. **forgejo-builder hardening** — CI runs on real, slower hardware; 4
   heavy tests are quarantined (see below).
4. **Migration-aftermath regressions** — the reactive/derived-state the
   celilo-mgr cutover silently dropped. Most fixes are *built but not
   yet rolled out*; the gate is completing the celilo-mgr rollout.
5. **`/ponytail` cleanup** — a lazy-code pass that removed real cruft
   (PRs #264 −1397 lines, #276 −215 lines, etc.).

**Two active re-architecture initiatives live on their own branches**
(not in this tree's `v2/` yet): **Unified Management** (`unified-mgmt` —
modules never hand-build SSH; ~done except the firewall) and **API
Communication** (`api-conversion`, #278 — "celilo as a server", NDJSON
over SSH; Slice 1 in progress). Both realize the #181/#196 design bets.

Originally drafted 2026-05-13 with six docs and a four-wave plan; the
real implementation order diverged as specs grew and the DNS/e2e
hardening work emerged from production. The current state below replaces
the original wave assignments. The 162 local `v2/issues/` tickets
migrated to Forgejo 2026-06-27; issues are now numbered `#NNN` at
https://git.celilo.computer/celilo/celilo/issues (old `ISS-NNNN` refs
resolve via issue search).

## The docs

| Doc | One-line | Status |
|---|---|---|
| [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] | `--alpha` / `--promote` flags in `scripts/publish.ts`. | **Shipped.** `-beta` extension still pending build-bus signals. |
| [[v2/PUBLILO_CLI.md]] | Graduate `scripts/publish.ts` into a real CLI. Plan/execute split, changesets. | **Phases 1-5 shipped.** Phase 6 (`celilo publish e2e`) moved into CELE2E_CONSUMER_FIRST. |
| [[v2/BUILD_BUS.md]] | **Reworked** to forge-CI → celilo-registry → poll-CD (the signed-webhook relay was rejected — celilo-mgr polls, no inbound port). `module upgrade` verb + registry-poll CD + scoped publish tokens + `source_forge.registerRepo`. | **Phases 1-3 shipped to the live fleet (2026-06-23):** celilo-mgr on cli 0.6.0 + capabilities 0.5.0, all 6 modules VERIFIED, forge token re-minted (write:repository), poll-CD wired (`timer.tick.15m`), e2e-proven. **Phase 4 (lunacycle reference) in progress** — publish/deploy lunacycle + the builder VM (ISS-0129) remain. |
| [[v2/MANAGEMENT_AS_NETAPP.md]] | celilo-mgmt becomes a real module. | **Phases 1, 2, 3, 5, 6 shipped.** Phase 4 (backup/restore) moved into SYSTEM_BACKUP — also shipped. |
| [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] | Management-server backup as celilo-mgmt's `on_backup` hook. New doc; spun out of MANAGEMENT_AS_NETAPP Phase 4. | **Phases 1-4 shipped.** Phase 5 (scheduled backups) deferred (needs cron in events daemon). |
| [[v2/CELILO_BASE.md]] | Base-module aspects — per-zone fleet configuration via module composition. Spun out of forgejo's OIDC-issuer-resolution needs. | **Phases 1 + 1b shipped** (aspect mechanism + knot-unbound-internal aspect + forgejo e2e using it). **Phase 1c** (Proxmox terraform persistence) and **Phase 2** (additional triggers, fleet command surface) pending. |
| [[v2/CI_PIPELINE.md]] | Forgejo as a celilo module + runner + workflows. Merged with the former FORGEJO.md. | **Phase 1 shipped** (forgejo server module, 1.1-1.6 — OIDC, SSH, e2e green incl. real git push). **Phase 3 repo-migration push DONE (2026-06-14): the public, history-scrubbed `infra` repo now self-hosts on the forge at `celilo/celilo`** (AGPL, 838 commits; `.forgejo/workflows/*` await the runner). Runner (Phase 2) **SHIPPED (2026-06-14)** — `source_forge` capability + `modules/forgejo-runner` (light, host-mode), cele2e-green incl. real registration against the forge ([[v2/FORGEJO_RUNNER.md]] Phases A+B). **Next: Phase C** (`.forgejo/workflows/ci.yml`). Phases 4-6 (publish workflow, build-bus emit, GitHub mirror) pending. |
| [[v2/FORGEJO_RUNNER.md]] | Self-hosted Forgejo Actions runner as a celilo module (CI_PIPELINE Phase 2, expanded). New `modules/forgejo-runner/` + a `source_forge` capability on the server; host-mode execution; light/builder profiles. | **Phases A+B SHIPPED (2026-06-14):** `source_forge` capability (5528baa) + `modules/forgejo-runner` light module (259a513), cele2e-green — deploys, SSH-registers against the real forge, runs as a daemon. **Phase C (CI workflow) next**; the Docker `builder` profile (D) + ISS-0110 (runner deregistration) deferred. |
| [[v2/CELE2E_CONSUMER_FIRST.md]] | Shipped `@celilo/e2e` has ZERO monorepo awareness; modules own their e2e variants; cele2e fetches from public sources. | **Decided 2026-07-16** (D1–D5 agreed; Path A/B resolved). Absorbs MODULES_SHIP_E2E_FIXTURES + NPM_CONSUMER_E2E_PATH + PUBLILO Phase 6. Rip-out beaded. Q3/Q4 deferred. |
| [[v2/NPM_CACHE_NODE.md]] | Self-hosted npm proxy + write-through publish. | **Phase 1 shipped** (read-through cache, e2e green). Phases 2-5 (security-scan daemon, write-through publish, `npm_registry` capability, peer chaining) pending. |
| [[v2/E2E_STATIC_CHECK.md]] | Catch ordering / config mistakes in cele2e tests before Docker boots. New doc; spun out of forgejo-deploy.test.ts iteration. | **Design captured.** Not implemented. |
| [[v2/CELILO_MGMT_MIGRATION.md]] | Playbook: move production celilo state from `turnip` (laptop) to `celilo-mgr` (10.0.120.10). First real production deploy of MANAGEMENT_AS_NETAPP. | **EXECUTED (2026-05-31).** celilo-mgr controls the fleet 7/7; first post-migration publish landed 2026-06-10. Phase G (cut turnip to dev-only) pending. The run surfaced ~45 issues (ISS-0048..0092); biggest open gap: event-bus subscriptions didn't survive (ISS-0086/0088/0091). |
| [[v2/CELILO_APT_PACKAGE.md]] | `apt install celilo` as the canonical production install path. Local install at `/var/celilo`, mise-pinned bun, signed apt repo at apt.celilo.computer. | **Phases 1-4 SHIPPED** (debs build for both arches, celilo-apt-repo module deployed, 6-stage cele2e green; the migration installed from it). Phase 5 (CI-automated deb publish) pending — needs CI_PIPELINE Phase 2. |
| [[v2/CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md]] | `celilo-bootstrap` meta-package — combines `celilo` + management-server defaults. `apt install celilo-bootstrap` produces a working mgmt box in one step. | **SHIPPED (2026-05-30) — validated end-to-end.** Zero-prompt design (no debconf). Full `apt install celilo-bootstrap` cele2e is GREEN (`e2e/tests/bootstrap-apt.test.ts`, ~76s): a vanilla box installs from a simulated apt repo (`apt.celilo.lab`, mirrors `apt.celilo.computer`) and self-deploys celilo-mgmt over the local connection (machine add 127.0.0.1 → no SSH/key, `ansible_connection=local`), running as the unprivileged celilo user and `become: root` via the shipped broad sudo grant. The e2e surfaced + fixed four real bugs: (1) the deploy can't run synchronously in the postinst (apt-inside-dpkg reentrancy) → now DEFERRED via a systemd-oneshot-or-detached `deploy-once.sh` that waits for the apt lock; (2) `apt-key` is gone in Debian trixie → role uses the signed-by keyring + native arch; (3) deb⟂module state-dir split → reconciled on `/var/celilo` (deb `CELILO_DATA_DIR`, module `db_path`, role no longer chowns the dir to root); (4) the role's `bun add -g` clobbered the deb's celilo wrapper → skipped when celilo is present. `install_docker`/`install_terraform` now default false (the deb provides docker.io; terraform on-demand). Built on the localhost local-connection deploy core (also SHIPPED). |
| [[v2/E2E_NETWORK_RANDOMIZATION.md]] | Randomize the e2e harness's `internal` /24 per run so no specific address range can be hard-coded into celilo. Stronger, integration-level version of NETWORK_CONFIG_TO_FIREWALL's product-level fix. | **Draft — deferred.** ~97 internal-IP hard-codings across ~15 test files + generator; do only on a green honest-harness baseline. Cheap product-level guarantee (randomized discovery unit test) ships with NETWORK_CONFIG_TO_FIREWALL Phase 1. |
| [[v2/NETWORK_CONFIG_TO_FIREWALL.md]] | Progressive zone disclosure: celilo-mgmt discovers only the `internal` zone (+ DNS) it sits on; `dmz`/`app`/`secure` appear only when a firewall (`iptables`) provides them. Stops defaulting network addressing; makes celilo-mgmt question-free. Prerequisite for a silent `apt install celilo-bootstrap`. | **Phases 1+2 SHIPPED 2026-05-30** (commits 7ff94a5 + e55d324): stop-defaulting + discovery, iptables `provided_networks`, honest e2e harness (`deployFirewall`; full 21/21 regression green), celilo-mgmt deploy e2e (surfaced+fixed 8 latent bugs incl. 3 privilege-check blind spots that would have broken the migration). **Phase 3 SHIPPED 2026-05-30**: `dns_internal` handoff — deploying knot-unbound-internal repoints system `dns.primary` at it (prior upstream → `dns.fallback`); validated in aspect-fanout. **Phase 4 SHIPPED** with CELILO_BOOTSTRAP_VIRTUAL_PACKAGE — the zero-prompt `apt install celilo-bootstrap` e2e is exactly Phase 4's done-when. Deferred: DHCP coordination in `internal`; e2e internal-subnet randomization ([[v2/E2E_NETWORK_RANDOMIZATION.md]]). |
| [[v2/EVENT_DRIVEN_HOOK_SUBSCRIPTIONS.md]] | First-class `hook:`/`hook_inputs:` subscription mode — a module reacts to an event by running one of its own hooks, via a single generic `celilo events run-hook` subprocess runner (fault-isolated). Replaces the bespoke `celilo internal-dns handle-event` command. Spun out of INTERNAL_DNS D5. | **SHIPPED (2026-06-02).** Schema + generic `events run-hook` runner + subscribe-time synthesis; subscriber-is-provider deleted the DNS bridge; backfill at deploy. L6 e2e dispatcher in; `technitium-pipeline` (+ a register/deregister stage) and `knot-unbound-dns` green. Surfaced+fixed 5 latent bugs (dispatcher SQLITE_MISMATCH, e2e npm CA trust, 3 homebridge deploy bugs); filed ISS-0008/0009. |
| [[v2/ISSUE_DATABASE.md]] | Tracked tech-debt / audit / design-defect database. Distinct from `KNOWN_TEST_FAILURES.md` (transient). | **Migrated to Forgejo 2026-06-27.** The 162 local `v2/issues/` YAML tickets were moved to issues in the `celilo/celilo` Forgejo project (https://git.celilo.computer/celilo/celilo/issues); the local YAML database is retired. See [[v2/ISSUE_DATABASE.md]] (now a tombstone) and CLAUDE.md → Issue Filing Protocol. |
| [[v2/PROXMOX_CAPACITY_AND_LIFECYCLE.md]] | Capacity-aware placement, safe resize, node cordon, LXC migration between nodes — plus a high-fidelity Proxmox e2e simulator as an explicit goal. New doc (2026-06, reviewed); spun out of live-migration pain (destructive terraform REPLACE, ISS-0055/0057). | **Design reviewed; phased into tickets ISS-0059..0062.** Phase 0 (`requires.machine` → `requires.system` rename, ISS-0059) **shipped**; redeploy-keeps-node + ssh-key-drift fixes (ISS-0089/0090) shipped 2026-06-10. Remaining phases unscheduled — capacity preflight (#201), guest-agent wait waste (#204), node discovery/tunables (#227/#228). |

### DNS / addressing initiative (was un-indexed until 2026-06-30)

The largest current front. An early wrong turn — modules doing their own
DNS-pinning (per-container `/etc/hosts`) — is being unwound toward a
proper source-based split-horizon resolver. Drives issue cluster #163,
#164, #167, #170, #171, #174, #175, #180, #187, #259, #260, #263, #275.

| Doc | One-line | Status |
|---|---|---|
| [[v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md]] | Computed vars, multi-zone split-horizon, zone derivation, event-driven auto-registration. | **D1–D5 shipped 2026-06-02.** |
| [[v2/INTERNAL_DNS_SPLIT_HORIZON_RECONCILE.md]] | Reconcile split-horizon views (ISS-0029). | **Design for review, 2026-06-04.** Three operator decisions flagged. |
| [[v2/INTERNAL_DNS_ZONE_VIEWS.md]] | Source-based zone views; revisits the ISS-0095 "10-net clients don't use the shared resolver" decision. | **Design for review, 2026-06-24; architecture corrected 2026-06-26.** The current DNS re-think. |
| [[v2/LXC_INTERNAL_DNS.md]] | Framework-level LXC nameserver injection (was per-module hand-edit). | **Part 1 shipped, revised** (framework-level now). |
| [[v2/MODULE_SYSTEMS_ADDRESSING.md]] | A module relates to 0..N deployed systems; `target_ip` removed entirely. | **Phases A+B shipped, e2e-green (2026-06-02).** |
| [[v2/PUBLIC_WEB_PROVIDER_RECONCILE.md]] | Strip provider-specific code from `public_web` (ISS-0035); rebase caddy. | **Approved 2026-06-04** (Decisions 1–4 accepted). |

### Other design docs (was un-indexed)

| Doc | One-line | Status |
|---|---|---|
| [[v2/HEADLESS_CLI_INTERVIEW.md]] | Headless-drivability of interactive commands (part of #196). | **Approved + implemented 2026-06-19.** |
| [[v2/MODULE_VERSIONING.md]] | Make `manifest.yml#version` the sourced payload version (+N = recipe revision). | **Proposed 2026-06-24** → issue #218. Not built. |
| [[v2/APP_CI_REFERENCE.md]] | Reference-app CI shape against `source_forge`. | Support/reference doc for BUILD_BUS Phase 4 (#210). |
| [[v2/PROXMOX_VM_TEMPLATE.md]] | Cloud-init VM template on shared storage. | Support doc (see `designs/VM_INFRA_TYPE.md`); refresh automation is #194. |

### Active re-architecture initiatives (on their own branches — not in this tree's `v2/` yet)

| Branch / doc | One-line | Status |
|---|---|---|
| `unified-mgmt` → `v2/UNIFIED_MANAGEMENT.md` | Modules never hand-build SSH; remote work goes through a fixed set of typed primitives (`remoteExec`, `probe`, `serviceCtl`, `applyRenderedConfig`, streaming backup/restore, `waitFor`). SSH lives only in Ansible transport + primitive impls. | **~done: every module hook SSH-free EXCEPT the firewall.** 11 commits rebased on main; last `cele2e run --all` = 21 pass / 4 environmental fails. Remaining: the iptables rewrite (shared port-forward registry + pure renderer + `applyRenderedConfig`, with default-DROP). Realizes the module side of #181. |
| `api-conversion` → `v2/API_COMMUNICATION.md` (#278) | "celilo as a server" — wrap `runCli(argv)` behind a versioned NDJSON protocol over SSH (Phase 1) / WSS+WebAuthn (Phase 2); per-key forced-command auth, deny-by-default grants. | **Slice 1 (protocol + core over local pipe) in progress.** Concrete build-out of #181; supersedes the SSH/CLI-as-API MCP. |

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

## Where the work is now (the five fronts)

The ~100 open Forgejo issues sort into five active hardening fronts.
Only two of these were framed by the original roadmap.

**1. DNS split-horizon / `natIp` correctness — the dominant, most
consequential front.** Modules register the *wrong* IP in internal DNS
(their zone-side/DMZ or container IP instead of the firewall `natIp`),
so **LAN devices can't reach any celilo site without the VPN**: #163,
#167, #170, #171, #174, #175, #180, #187. The management network isn't
modeled as distinct from the placement zones (#259); zone-change
redeploys keep the stale gateway/VLAN (#260); registration is
pathologically slow (#263). The design response is the `INTERNAL_DNS_*`
doc set (indexed above) — unwinding the earlier per-module DNS-pinning
in favor of source-based split-horizon — plus **#186, a vantage-point
network-assertion framework** to catch the whole e2e-green/prod-broke
class.

**2. e2e-confidence — make the suite an honest guarantee.** Tests must
assert from a least-privileged (LAN-device) vantage, not the management
container (#175); self-diagnose on timeout, never speculative errors
(#255); detect cross-test shared-infra pollution (#254); no ambient-red
+ randomized order (#258); reset routines verify their postcondition
(#253); side-effecting helpers need effect-proving tests (#256). ~5 PRs
already merged (#266, #268, #269, #265, #252). The nightly may run
long — the goal is *reliability*, not speed.

**3. forgejo-builder VM hardening — the tax for self-hosted CI.** The
builder is real but slower than a Mac: a literal 100 Mbit uplink cable
(#226), rotational-disk fsync storms on module import (#224), reboots
wipe the `/etc/hosts` forge pin so the runner crash-loops (#223), plus
builder-only e2e flakes (#219, #220, #221, #229, #230, #231, #271,
#274). **Four heavy tests are quarantined** (`cele2e-ci-unsafe`,
skip-by-default): `full-stack-pipeline` (#271/#274), `forgejo-deploy`
(#230/#221), `npm-cache-deploy` (#231), `celilo-registry` (#229). Three
of four are the same ACME-under-load / slow-disk / image-pull timing
class — builder hardening (esp. the #226 cable + #224 tmpfs) likely
un-quarantines them.

**4. Migration-aftermath regressions — mostly built, gated on rollout.**
The celilo-mgr cutover silently dropped the *reactive and derived* state
that only a redeploy reconstructs. The through-line: fixes are largely
**built and e2e-verified but not yet rolled out to celilo-mgr** (the
rollout is stalled behind uncommitted forgejo work). Completing that
rollout closes several at once.
- **#155** — celilo-mgr runs no event dispatcher, so `public_web →
  caddy` reconciles never deliver (root cause of "git.celilo.computer
  has no cert"). Mechanism built (celilo-mgmt installs a supervised
  dispatcher); open pending rollout.
- **#157** — backup omits the event bus, so the `subscribers` table (the
  reactive wiring) arrived empty and silent. Fix built (`celilo events
  resync-subscriptions`, wired into restore); same rollout gate.
- **#184** — derived `derive_from: $capability:…` chains
  (caddy→authentik→forgejo `idp_dmz_ip`) empty post-migration; consumer
  redeploy failed with a bare unresolved-variable error. **Systemic fix
  (actionable error + auto-reconcile) still unbuilt.**
- **#169** — `apt` upgrade doesn't run DB migrations → `no such table`.
  Pure-drizzle code shipped; **remaining: wire into postinst + a
  one-time hand-remediation of celilo-mgr's drifted DB (runbook written,
  awaiting operator permission).**
- **#173** — modules bundle a stale `@celilo/capabilities` (caddy ships
  0.1.8 from April), so capability-level fixes never reach the fleet.
  **Genuinely open**; the ISS-0104 `--allow-stale` gate guards it.
- **#176** — WAL-mode hot copy of `celilo.db` silently drops data;
  `on_backup` instance fixed, class-sweep is the tail.

**5. `/ponytail` cleanup.** Lazy-code passes removing real cruft (#264
−1397 lines; #276 −215 lines). Ongoing, opportunistic.

### Two active re-architecture initiatives (in-flight on branches)

Neither is in the five-front issue triage — they're forward design work
on their own branches (see the index table). **Unified Management**
(`unified-mgmt`) is ~done bar the iptables firewall rewrite; **API
Communication** (`api-conversion`, #278) is at Slice 1. Both build out
#181 ("celilo as a server") / #196 (headless-drivable ops).

## What's pending / didn't ship from the original plan

The v2 feature spine shipped; these tails did not. Grouped by liveness:

**CI-consumer tail (unblocked now the runner exists, but unbuilt):**
- CI_PIPELINE Phases 4–6 — publish workflow, build-bus emission, GitHub
  read-only mirror.
- CELILO_APT_PACKAGE Phase 5 — CI-automated `.deb` publish
  (`apt_publish` capability).
- BUILD_BUS Phase 4 — lunacycle reference-app CD demo (#210, in
  progress) + builder VM (#198, Phase D Docker runner).
- NPM_CACHE_NODE Phases 2–5 — security-scan daemon, write-through
  publish, `npm_registry` capability (pairs with CI_PIPELINE Phase 4),
  peer chaining. Only Phase 1 shipped.

**Quality/e2e tooling (mostly unbuilt):**
- [[v2/CELE2E_CONSUMER_FIRST.md]] — design open; needs a focused
  Path-A-vs-B session before implementation.
- [[v2/E2E_STATIC_CHECK.md]] — captured, not built (~0.5d).
- [[v2/E2E_NETWORK_RANDOMIZATION.md]] — draft, deferred; do only on a
  green honest-harness baseline.

**Infrastructure lifecycle (design only):**
- PROXMOX_CAPACITY_AND_LIFECYCLE beyond Phase 0 — capacity preflight
  (#201), safe resize, node cordon, LXC migration, the Proxmox
  simulator, guest-agent wait waste (#204), node discovery (#227).
- [[v2/MODULE_VERSIONING.md]] (#218) — proposed, unbuilt.

**Deferred tails:** SYSTEM_BACKUP Phase 5 (scheduled backups — needs
cron in the events daemon, #162); FIRST_PUBLILO `--promote-beta` (needs
verify signals); CELILO_BASE Phases 1c+2; Migration Phase G (cut turnip
to dev-only).

## The single highest-leverage move

Not more code: **complete the stalled celilo-mgr rollout** (publish the
in-flight forgejo/capabilities work → `.deb` → apt → redeploy) and, with
operator present, run the **#169 DB-remediation runbook**. That lands
#155, #157, and #169 together and restores the reactive layer in
production. Everything in Front 4 is waiting on it.

## Related

- All v2/*.md design docs.
- [[project-publilo-vision]] — the memory entry for the publish
  initiative.
- [[project-build-bus-vision]] — the memory entry for the bus.
- [[project-management-as-netapp]] — celilo-mgmt as a module.
