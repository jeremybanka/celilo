# Celilo-mgr Production Migration

## Status

**Draft.** 2026-05-28. Operations plan for moving the laptop-resident celilo
state (`turnip`) onto the new management box (`celilo-mgr` at `10.0.120.10`)
as the first real production deployment of v2's
[MANAGEMENT_AS_NETAPP](./MANAGEMENT_AS_NETAPP.md) flow.

This is a **playbook**, not a feature design. The migration itself is small;
the gating work — prerequisites that must ship before the migration is
runnable — is the real content of this doc. The features the migration
depends on are already shipped:

- [`v2/MANAGEMENT_AS_NETAPP.md`](./MANAGEMENT_AS_NETAPP.md) Phases 1, 2, 3, 5,
  6 — `modules/celilo-mgmt/`, `bootstrap.sh` on celilo.computer,
  `celilo system apply-config`, `system init` deprecation,
  `on_upstream_publish` self-update hook.
- [`v2/SYSTEM_BACKUP_TERRAFORM_STATE.md`](./SYSTEM_BACKUP_TERRAFORM_STATE.md)
  Phases 1-4 — `celilo module backup celilo-mgmt`, encrypted-tar envelope
  (DB + master.key + machine pool + every module's TF state), and
  `celilo restore --from <file>` top-level command.

## Update (2026-05-31): the apt install path shipped

The prereqs this plan was blocked on are largely done. What changed since the
2026-05-28 draft:

- **P2 (apt package) — SHIPPED.** Two Debian packages now exist and build via
  `bun run build:deb` / `bun run build:deb:bootstrap` (nfpm), served from a
  signed repo at `apt.celilo.computer`:
  - **`celilo`** — the CLI only. Postinst creates the `celilo` system user,
    installs `@celilo/cli` at `/var/celilo` (mise-pinned bun), and ships the
    `/usr/local/bin/celilo` wrapper. The wrapper exports
    `CELILO_DATA_DIR=/var/celilo`, so the DB, `master.key`, fleet key, and
    event-bus socket all live flat under `/var/celilo` (owned by the `celilo`
    user). This resolves D1's `/var/celilo` decision concretely.
  - **`celilo-bootstrap`** — a meta-package (`Depends: celilo`) that *also*
    stands the box up as a management server in one zero-prompt step: imports
    `celilo-mgmt`, registers `127.0.0.1`, and deploys celilo-mgmt to the box
    over a local Ansible connection (`become: root` via a shipped sudo grant).
    The deploy is **deferred** out of the dpkg transaction (a maintainer
    script must not invoke apt/dpkg) — it runs via a systemd oneshot, or a
    detached process where systemd is absent.
- **P3 (mise pivot) — done.** The deb installs bun via mise; the celilo-mgmt
  role no longer reinstalls celilo over the deb wrapper, and
  `install_docker`/`install_terraform` default off (docker.io comes from the
  deb; terraform installs on demand).
- The full `apt install celilo-bootstrap` path is validated end-to-end by
  `e2e/tests/bootstrap-apt.test.ts` (GREEN). See
  [`v2/CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md`](./CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md).

**Which package does THIS migration use? `celilo-bootstrap`, then `restore
--force` on top.** Earlier drafts of this section steered to the base `celilo`
package out of a (mistaken) fear that the bootstrap's self-deploy would block
the restore. It doesn't: `celilo restore` overwrites the DB/master.key/TF state
wholesale, and its only guard is a non-empty-target pre-flight that `--force`
bypasses. So the migration is the same as the **recovery** story — one blessed
install command, then restore:

```
apt install celilo-bootstrap     # CLI + self-deployed mgmt server (fresh state)
celilo restore --force --from <backup>   # production state swapped in on top
```

Using `celilo-bootstrap` (not base `celilo`) means the box is already a
working, self-managed celilo-mgmt server before the restore — Ansible role,
systemd wiring, `/var/celilo`, sudo grant all done by the one apt command — and
`restore` just swaps the *data* layer underneath. Phases C–E below are rewritten
around this.

**Backup/restore correctness fixes (shipped 2026-05-31), without which
bootstrap-then-restore is subtly wrong:**

- **Fleet SSH key now travels in the backup.** Previously the envelope captured
  the DB + master.key + machine pool + per-module TF state, but NOT the fleet
  SSH *private* key at `<data-dir>/.ssh/id_ed25519` — the key celilo uses to
  reach managed machines. Bootstrap generates a *fresh* keypair; without
  restoring the real one, the restored DB's `ssh.public_key` (old) wouldn't
  match the on-disk private key (new) → a broken pair. `on_backup` now captures
  `<data-dir>/.ssh/`, `on_restore` stages it, and the restore swap lays it back
  down with strict perms (dir 0700, private 0600). So restore overwrites
  bootstrap's generated key with the real one.
- **`on_backup` master-key path fixed.** It used to look for the key at
  `$HOME/.celilo/master.key`; on a deb box the real key is at
  `<data-dir>/master.key` (= `dirname(db_path)`). The old path would silently
  omit the master key → every secret unreadable on restore. Now derived from
  `dirname(db_path)`, matching celilo's own resolution.
- **Event-bus daemon reload advised.** The DB swap leaves a running event-bus
  dispatcher (`celilo events install-daemon`, if installed) holding the old DB.
  `celilo restore` now prints a reminder to `systemctl --user restart
  celilo-events.service`. (A default mgmt box doesn't run that daemon, so this
  is usually a no-op.)

**Still open before running the migration:** P1 (publish celilo-mgmt to the
production registry), P4 (S3 creds on celilo-mgr), and P5 — the full *backup →
bootstrap → restore* migration e2e. The shipped bootstrap-apt test covers
install + self-deploy; the restore loop (and the fixes above) still want an
end-to-end e2e before this runs against real state.

## Terminology — host vs module

To avoid name collisions, this doc uses two distinct names:

- **`celilo-mgr`** — the **host** (Raspberry Pi at 10.0.120.10).
- **`celilo-mgmt`** — the **celilo module** that gets deployed to that host
  (the Ansible role, manifest, hooks in `modules/celilo-mgmt/`).

Read carefully — they look similar in prose. The host is the substrate; the
module is the artifact deployed onto it.

## Context

Today `turnip` (the development laptop) is the de-facto production management
server. Real state lives at `~/Library/Application Support/celilo/`:

| Asset | Why it matters |
|---|---|
| `celilo.db` | Machine pool, module manifests, capabilities, secrets envelope |
| `master.key` | Decrypts every secret. **Lose this and everything encrypted is dead.** |
| `events.db` | Event-bus log |
| `modules/<id>/generated/terraform/terraform.tfstate` | Authoritative location of every Terraform-managed deployment |

Modules with live Terraform state (= real VMs already running):
**authentik, celilo-registry, caddy, lunacycle, technitium**. Plus
imported-only: greenwave, iptables, namecheap, celilo-website, forgejo,
homebridge, test-module, artifact-test.

Machine pool contents: 1 entry — `briq` (192.168.0.254, the firewall).

The new box `celilo-mgr` (10.0.120.10) is a bare Raspberry Pi running
Ubuntu/aarch64, reachable as `peba` over SSH with passwordless sudo. Nothing
celilo-related is on it yet.

celilo.computer is reachable on the public internet (203.0.113.11) and
serves `bootstrap.sh` and the module registry.

## Goal

After this migration:

1. `celilo-mgr` (10.0.120.10) is the canonical location of celilo state. The
   daemon runs there. `celilo` commands run there. Backups originate there.
2. All 5 currently-deployed modules continue running on their existing target
   VMs **without re-deployment** — the Terraform state simply moves with the
   management box.
3. `turnip` keeps its celilo install as a **dev-only client** (separate DB
   path, used for module development and `cele2e`). Production reads/writes
   go to celilo-mgr. This eliminates "which celilo is real?" confusion while
   keeping `bun run publish` and `cele2e` workflows zero-friction.
4. The `celilo-mgr` host appears in its own machine pool (as `127.0.0.1`
   for clean Ansible-localhost connection semantics), earmarked for the
   `celilo-mgmt` module, so future self-updates flow through the standard
   module pipeline.

## Constraints

- **No service disruption** to currently-deployed modules (authentik, caddy,
  lunacycle, technitium, celilo-registry). The point is that the management
  plane moves, not the workloads.
- **No loss of `master.key`** under any circumstance. Every secret in the DB
  is dead without it.
- **The migration must be re-runnable.** If something fails midway, the
  laptop must remain functional as a fallback management plane until we
  explicitly cut over.

## Foundational decisions (locked in)

These shape every prerequisite and every phase below. Recorded here so the
plan is self-explanatory without spelunking through this conversation.

### D1. Production installs use a LOCAL pattern rooted at `/var/celilo`

Not a system-wide global install. The shape:

```
/var/celilo/
├── .mise.toml              # pins bun version
├── bun (via mise shim)
├── node_modules/
│   └── @celilo/{cli,event-bus,e2e}
├── celilo.db
├── master.key
├── modules/<id>/...
└── events.db

/usr/local/bin/celilo       # wrapper script:
  cd /var/celilo && mise exec bun -- node_modules/@celilo/cli/bin/celilo "$@"
```

Ansible + Terraform stay as global apt installs (system tools, not
celilo-version-coupled). See [[project-celilo-install-pattern]] for the full
rationale. Backups are conceptually "tar /var/celilo"; the SYSTEM_BACKUP
envelope is still the formal mechanism, but the simple mental model makes
everything downstream easier.

### D2. Bun is installed via `mise`, not via bun's official curl-pipe

Pinned in `/var/celilo/.mise.toml` so every celilo install on every host
runs the same bun version. Mise is itself one curl-pipe (or apt package);
this is a wash on attack surface but a big win on reproducibility.

### D3. Migration is gated on apt-packaging celilo (P2 prereq below) — DONE

The operator picked **block migration on the apt package**. Rationale: the
first production deploy should use the production install path, not a
bootstrap.sh that we'll then immediately deprecate. `apt install celilo`
becomes the front door; bootstrap.sh stays around for "I don't have apt"
emergencies but is no longer the recommended path.

**Status (2026-05-31): shipped** — see the Update section above. This migration
uses `apt install celilo-bootstrap` (the same one-step path as a greenfield box
or a recovery), then `celilo restore --force` to swap production state in on top
— `restore` overwrites wholesale, so self-deploying first is fine. bootstrap.sh
now points operators at apt.

### D4. Migration is gated on e2e coverage (P5 prereq below)

A cele2e test for the full backup→bootstrap→restore loop must be green
before we run this migration against real state. Catches schema drift,
on_restore bugs, path-translation issues. Significant investment but the
right insurance for a "lose this and lose everything" operation.

### D5. Backup transfer uses S3, not SCP

turnip is already configured for S3 access. celilo-mgr will use the same
creds path. Doc spec'd generically (`aws s3 cp s3://<bucket>/<key>`) — bucket
name and credentials path filled in at run time.

### D6. The `celilo-mgmt` module is published to celilo.computer's registry

Today the endpoint 404s. `bun run publish` against the running
celilo-registry instance fixes this. P1 prereq below.

## Hard prerequisites

The migration cannot run until **all** of these are complete. They're
roughly ordered by build-time, but P1/P2/P3/P5 can land in parallel.

### P1. Publish `celilo-mgmt` to the celilo.computer registry

Smallest of the prereqs. Today:

```bash
curl -fsSL https://celilo.computer/registry/api/v1/modules/celilo-mgmt
# → 404
```

Action: `bun run publish` from the infra repo, pointed at the running
celilo-registry. Verify the endpoint serves the manifest and tarball.

**Effort:** ~30 min including verification.

### P2. Build a `celilo` apt package (BLOCKING — gates D3)

This is the largest prereq. Scope:

- **Package shape:** Debian package `celilo` whose `Depends:` lists `mise`,
  `docker.io`, `terraform` (from HashiCorp's apt repo), `ansible`, and OS
  basics (`curl`, `git`, `sqlite3`).
- **Postinst behavior:** Creates `/var/celilo`, writes
  `/var/celilo/.mise.toml` with the pinned bun version, runs
  `mise install` inside that directory to materialize bun, creates the
  `/usr/local/bin/celilo` wrapper script, and runs `bun add @celilo/cli`
  inside `/var/celilo` (local node_modules — not `-g`).
- **Repo hosting:** Probably needs to live at `apt.celilo.computer` (a
  signed Debian apt repo). Could be a new module (`modules/celilo-apt-repo`)
  that runs nginx + reprepro or similar.
- **Arch coverage:** arm64 and amd64. The Pi at 10.0.120.10 is arm64; the
  laptop's dev container would be amd64.
- **Signing:** a GPG key for the apt repo; key lives in celilo's secret
  store via the existing master.key mechanism, public key bundled in the
  apt-repo module.

**Should live as its own design doc** — `v2/CELILO_APT_PACKAGE.md` is the
right home, not this migration doc. This doc just records the dependency.

**Effort:** estimate 2–4 days for first cut (Debian packaging is tedious
the first time); ongoing maintenance becomes a `bun run publish` adjacent
target.

### P3. Pivot bun install to mise everywhere

Once the apt package is the front door, bootstrap.sh becomes a fallback
path — but it should still install bun via mise (D2). Changes:

- `modules/celilo-website/site/public/bootstrap.sh` — replace the
  `curl bun.sh/install` block with a mise install + `mise use -g bun@<pin>`
  inside `/var/celilo`. (Or simpler: bootstrap just installs mise globally
  and tells the operator to run `apt install celilo` next.)
- `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/install-bun.yml` —
  replace with `install-mise.yml` that does the same.
- `modules/celilo-website/site/public/install.sh` — same pivot for the
  CLI-only path.

**Effort:** ~0.5 day across the three files plus testing.

### P4. S3 backup-transfer shape

D5 decided we use S3 instead of SCP, but the formal celilo abstraction
(an `s3` backup-storage provider in `apps/celilo/src/services/`) doesn't
need to ship to unblock this migration. For the migration itself, raw
`aws s3 cp` is fine; the abstraction is follow-up work.

What we need before migration:
- turnip's S3 credentials confirmed working (`aws s3 ls s3://<bucket>/`).
- celilo-mgr's apt-installed `aws` CLI configured with the same credentials
  (either via env vars in `/etc/celilo/env` or `~/.aws/credentials` for the
  `peba` user).
- A documented S3 prefix convention: `s3://<bucket>/celilo-backups/<ISO-timestamp>.tar.gz.enc`.

**Effort:** ~30 min to configure + document; the celilo-side abstraction
is a separate piece of work tracked outside this doc.

### P5. Cele2e test for migration flow (BLOCKING — gates D4)

A new test in `packages/e2e/` that exercises the full backup→bootstrap→restore
loop in the simulated internet. Shape:

1. Stage 1: deploy a known module (e.g. `homebridge` or a minimal test
   module) to a target VM. Confirm it's healthy.
2. Stage 2: run `celilo module backup celilo-mgmt --output backup.tar.gz.enc`
   on the management sim node.
3. Stage 3: spin up a **fresh** sim node (`celilo-mgr-2`), `apt install
   celilo` on it, `aws s3 cp` (or sim-equivalent) the backup over.
4. Stage 4: `celilo restore --from backup.tar.gz.enc` on the fresh node.
5. Stage 5: assert `machine list`, `module list`, and the deployed
   module's TF state match the source node byte-for-byte (or
   semantically — JSON normalize).
6. Stage 6: run `celilo module deploy <module> --plan-only` on the
   restored node, assert zero TF diff.
7. (Optional Stage 7: do the cutover — uninstall celilo from source node,
   verify the destination is now sole authority.)

**Effort:** ~1–2 days to spec and implement. Needs the apt package (P2)
to install celilo inside the sim, and the mise pivot (P3) so the sim
matches production. P2 and P3 land first; P5 lands after both.

### Prerequisite dependency graph

```
P1 (publish module)     ──┐
                          ├─► migration ready
P3 (mise pivot)  ────┐    │
                     ├──► P2 (apt package) ──► P5 (e2e test) ──┘
P4 (S3 shape)    ────┘
```

P1, P3, P4 ship in any order. P2 needs P3 finished first (so the package
installs via mise). P5 needs both P2 and P3 finished (sim has to install
celilo the production way).

## Recommended path: backup → bootstrap → restore

```
┌──────────────────┐     ┌─────────────────────┐     ┌──────────────────┐
│   turnip         │     │  celilo.computer    │     │  celilo-mgr      │
│   (laptop)       │     │  (apt + registry)   │     │  (10.0.120.10)   │
└─────┬────────────┘     └──────────┬──────────┘     └────────┬─────────┘
      │                             │                         │
      │ 1. import + earmark         │                         │
      │    celilo-mgmt locally      │                         │
      │                             │                         │
      │ 2. module backup            │                         │
      │    celilo-mgmt              │                         │
      │    → backup.tar.gz.enc      │                         │
      │                             │                         │
      │─── 3. aws s3 cp ────────────┼────► s3://<bucket>/...  │
      │                             │                  │      │
      │                             │ ◄── 4. apt install celilo-bootstrap
      │                             │       creates /var/celilo,
      │                             │       installs mise+bun, imports
      │                             │       mgmt mod, SELF-DEPLOYS mgmt
      │                             │       (fresh, throwaway state)  │
      │                             │                  │      │
      │                             │                  └─────►│ 5. aws s3 cp
      │                             │                         │    pulls backup
      │                             │                         │
      │                             │                         │ 6. celilo restore --force
      │                             │                         │    --from backup
      │                             │                         │    (swaps prod state +
      │                             │                         │     fleet key on top)
      │                             │                         │
      │                             │                         │ 7. deploy mgmt
      │                             │                         │    (reconcile vs restored)
      │                             │                         │
      │                             │                         │ 8. verify
      │                             │                         │
      │ 9. repoint turnip to dev DB path; production cuts over to celilo-mgr
      └─────────────────────────────────────────────────────► │
```

### Phase A — Preflight on laptop (`turnip`)

**A.1. Confirm all hard prerequisites (P1–P5) are green.** Pre-migration
checklist below covers this formally — but if any of the prereqs are red,
stop here.

**A.2. Import + earmark celilo-mgmt on the laptop so the backup hook can
run.** Research note: `celilo module backup celilo-mgmt` only requires the
module to be in `IMPORTED` state (default after `module import`); it does
NOT require deployment. Verified by reading
`apps/celilo/src/services/backup-create.ts:288` — no state check beyond
manifest validity and an in-flight-op check.

```bash
celilo module import celilo-mgmt    # registry pull (P1 must be done)
celilo machine add --hostname turnip --ip 127.0.0.1 \
  --ssh-user $USER --ssh-key-file ~/.ssh/id_ed25519.pub
celilo machine earmark turnip celilo-mgmt
```

**A.3. Snapshot the raw state directory** (belt-and-suspenders backup in
case the encrypted backup itself fails):

```bash
cp -a "$HOME/Library/Application Support/celilo" \
      "$HOME/celilo-prebackup-snapshot-$(date +%Y%m%d-%H%M%S)"
```

This is a literal filesystem copy — usable as a last-resort recovery
source if `celilo restore` itself goes sideways.

Research note: the celilo daemon is **not running** on turnip (verified
via `ps aux | grep celilo` — empty). No daemon to stop before backup.

### Phase B — Backup

**B.1. Create the encrypted backup envelope.**

```bash
celilo module backup celilo-mgmt --output ~/celilo-mgr-backup.tar.gz.enc
```

Contents per SYSTEM_BACKUP_TERRAFORM_STATE Phase 4: celilo.db + master.key
+ machine pool + every module's TF state + self-describing manifest.json +
schemaVersion.

**B.2. Verify the backup is decryptable** before uploading (so we don't
discover at restore time that the envelope is corrupt):

```bash
celilo restore --from ~/celilo-mgr-backup.tar.gz.enc --dry-run
```

If `--dry-run` isn't a flag on `celilo restore` today, this is a
prerequisite gap — add it before migrating (a destructive operation
without a no-op verification mode is brittle).

**B.3. Upload to S3.**

```bash
TIMESTAMP=$(date -u +%Y%m%dT%H%M%SZ)
aws s3 cp ~/celilo-mgr-backup.tar.gz.enc \
  s3://<bucket>/celilo-backups/${TIMESTAMP}.tar.gz.enc \
  --storage-class STANDARD_IA
# Verify upload
aws s3 ls s3://<bucket>/celilo-backups/${TIMESTAMP}.tar.gz.enc
```

(Operator fills in `<bucket>`; uses turnip's already-configured AWS creds.)

### Phase C — Bootstrap the new box

**Use `celilo-bootstrap`** (see the Update section): it installs the CLI AND
stands the box up as a self-managed celilo-mgmt server in one zero-prompt step.
Phase D then swaps production state in on top with `restore --force`.

**C.1. SSH in:**

```bash
ssh peba@10.0.120.10
```

**C.2. `apt install celilo-bootstrap`.**

```bash
# Add the signed celilo apt repo:
curl -fsSL https://apt.celilo.computer/gpg | sudo gpg --dearmor \
  -o /etc/apt/keyrings/celilo.gpg
echo "deb [signed-by=/etc/apt/keyrings/celilo.gpg] https://apt.celilo.computer stable main" \
  | sudo tee /etc/apt/sources.list.d/celilo.list
sudo apt update
sudo apt install -y celilo-bootstrap
```

What this does:
1. Pulls the `celilo` base package (its dependency): creates the `celilo`
   system user + `/var/celilo`, installs mise-pinned bun + `@celilo/cli`, and
   the `/usr/local/bin/celilo` wrapper that exports `CELILO_DATA_DIR=/var/celilo`
   so all state lands flat under `/var/celilo` (DB, master.key, fleet key,
   event-bus socket), owned by the `celilo` user.
2. The `celilo-bootstrap` postinst imports `celilo-mgmt`, registers `127.0.0.1`
   (local connection), and **defers** the deploy (a maintainer script can't
   invoke apt/dpkg) — it runs moments later via a systemd oneshot / detached
   process.
3. The deferred deploy stands up celilo-mgmt against the box itself: discovers
   the internal subnet + DNS, generates a *fresh* fleet SSH key, and starts the
   management daemon. **All of this is throwaway** — Phase D's restore replaces
   the DB, master.key, fleet key, and TF state with the production backup.

**C.3. Wait for the deferred deploy to finish, then verify** (restore must not
race the deploy — see B.2 note and the `refuseIfInFlight` guard):

```bash
which celilo                # /usr/local/bin/celilo (the deb wrapper)
celilo --version
celilo module list          # wait until celilo-mgmt shows DEPLOYED
ls -la /var/celilo/         # celilo.db, master.key, .ssh/, node_modules, ...
```

### Phase D — Restore

**D.1. Configure AWS credentials on celilo-mgr** (one-time):

```bash
# Either ~/.aws/credentials for peba, or /etc/celilo/env with
# AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY. The apt package's postinst
# should ship a template /etc/celilo/env.example.
aws s3 ls s3://<bucket>/celilo-backups/  # smoke test
```

**D.2. Pull the backup from S3.**

```bash
TIMESTAMP=<the timestamp from Phase B.3>
aws s3 cp s3://<bucket>/celilo-backups/${TIMESTAMP}.tar.gz.enc \
  ~/celilo-mgr-backup.tar.gz.enc
```

**D.3. Run restore with `--force`.**

The box already holds the bootstrap's fresh state, so `celilo restore`'s
non-empty-target pre-flight will refuse without `--force`:

```bash
celilo restore --force --from ~/celilo-mgr-backup.tar.gz.enc
```

This runs celilo-mgmt's `on_restore` hook, which stages the DB + master.key +
fleet SSH key + per-module TF state; then the restore wrapper closes the live
DB and swaps each into place (writing to `/var/celilo/` paths per D1), and runs
a Drizzle migration sweep. The bootstrap's fresh DB, master.key, and fleet key
are overwritten by the production ones — including the fleet `.ssh` keypair
(2026-05-31 fix), so the restored box authenticates to managed machines with
the key those machines already trust, no re-keying.

**D.4. Verify state landed correctly:**

```bash
celilo machine list        # should show briq + celilo-mgr itself
celilo module list         # should show all 12 modules with their restored status
celilo system config get   # should reflect the laptop's chosen DNS/subnet config
ls /var/celilo/.ssh/id_ed25519          # the restored fleet private key
# Spot-check a deployed module's TF state at the new path:
ls /var/celilo/modules/caddy/generated/terraform/terraform.tfstate
```

If you installed the event-bus daemon (`celilo events install-daemon`), bounce
it so it drops the pre-restore DB handle (`celilo restore` prints this reminder):

```bash
systemctl --user restart celilo-events.service
```

### Phase E — Reconcile celilo-mgmt against the restored config

Phase C's bootstrap already self-deployed celilo-mgmt (Ansible role, systemd
wiring, the box registered in its own pool), and Phase D swapped the production
config in. Re-run the deploy once to reconcile the on-box Ansible state with the
*restored* config (idempotent — converges, no-op if already aligned):

```bash
celilo module deploy celilo-mgmt
```

`on_install` re-discovers network/DNS and confirms the host registration; the
deploy is the contract that the box is self-managed against its real config
rather than the bootstrap's throwaway one. `install_docker`/`install_terraform`
default off — docker.io is already present (a `celilo` deb dependency); flip
them on only if this box will run container workloads or provision container
services locally.

(DNS-internal record for `celilo-mgr.<domain>` is not auto-registered by
the current on_install.ts. If you want it, run after the deploy:
`celilo capability invoke dns_internal registerHost --host celilo-mgr
--ip 10.0.120.10` — or wait for the manifest to grow that as a config
option. Either path is fine; not blocking.)

### Phase F — Smoke test the new management plane

Pick a low-risk deployed module and run an idempotent re-deploy from
celilo-mgr, confirming it can reach the target and reconcile state:

```bash
celilo module deploy caddy --plan-only   # or whichever flag shows TF/Ansible plan
# Expect: zero TF changes, Ansible reports all tasks as ok (no changes)
```

If there are diffs, investigate before applying — a non-empty plan
implies state drift between the laptop's TF state at backup-time and
the actual running VM.

### Phase G — Cut turnip over to dev-only

Per D-decision (turnip = dev-only client):

1. Point turnip's celilo at a separate dev DB:
   ```bash
   # In your shell profile:
   export CELILO_DB_PATH="$HOME/Library/Application Support/celilo-dev/celilo.db"
   ```
2. Move (don't delete) the old production DB on turnip out of the way:
   ```bash
   mv "$HOME/Library/Application Support/celilo" \
      "$HOME/Library/Application Support/celilo-archived-$(date +%Y%m%d)"
   mkdir -p "$HOME/Library/Application Support/celilo-dev"
   ```
3. Re-initialize a fresh dev DB:
   ```bash
   ./infra/celilo system init --accept-defaults
   ```
4. Use turnip's celilo from here on for `cele2e`, module development, and
   `bun run publish` only. Production reads/writes happen on celilo-mgr.

## Risk register

| Risk | Mitigation |
|---|---|
| `master.key` is lost or corrupted in transit | Phase A.3 raw-fs snapshot; Phase B.2 dry-run unseal check; S3 storage class is STANDARD_IA (durable) |
| celilo-mgmt module's Ansible role breaks on aarch64 | P2 + P5 together exercise the role on aarch64 in the sim before production touches the Pi |
| Restore changes paths from macOS → Linux → /var/celilo silently (e.g., `db_path` in module config still points at `~/Library/...`) | Audit `system config get` post-restore; the celilo-mgmt module's `on_install` rewrites `db_path` via `system apply-config` so this should self-heal, but verify. Resolved (2026-05-31): the deb wrapper pins `CELILO_DATA_DIR=/var/celilo` and `db_path` defaults there, so all state — DB, master.key, `.ssh`, TF — resolves under `/var/celilo` consistently across backup + restore |
| Fleet SSH key mismatch after restore (bootstrap generates a fresh keypair; restore swaps the DB's public half back but left the private half) | Resolved (2026-05-31): `on_backup` now captures `<data-dir>/.ssh/` and the restore swap lays it back down (strict perms), so restore overwrites bootstrap's generated key with the real one — the box authenticates to managed machines without re-keying |
| Backup silently omits `master.key` (old `on_backup` looked at `$HOME/.celilo/master.key`, wrong for the deb) | Resolved (2026-05-31): `on_backup` derives the key path from `dirname(db_path)` = `/var/celilo`, matching celilo's own resolution. Phase B.2 dry-run unseal check is the backstop |
| Backup-envelope schema version mismatch | The envelope is self-describing per SYSTEM_BACKUP spec; CLI versions on laptop and celilo-mgr should match (both pulled from `@celilo/cli` pinned-by-apt at migration time) |
| S3 upload corruption | `aws s3 cp` validates MD5 on upload; Phase D.3 will fail loudly if the envelope is bad. Phase A.3 snapshot is the last-resort fallback |
| `apt install celilo` postinst fails partway (e.g., mise install can't reach bun's release host) | Apt's standard "leave the system in a recoverable state on postinst failure" applies; manual fixup possible. The P5 e2e test exercises this path. |
| Restore on new box races with the laptop daemon still writing events to the (about-to-be-stale) DB | Verified: no celilo daemon running on turnip (Phase A.3 note). No mitigation needed. |
| celilo.computer DNS / TLS fails mid-bootstrap | apt repo would be at apt.celilo.computer (same DNS); if down, raw `dpkg -i` of a downloaded .deb is the fallback. P2 should spec a "release artifacts also available at github releases" backup. |

## Pre-migration checklist

Before kicking this off:

- [x] **P1**: celilo-mgmt module published to celilo.computer registry. ✓
      Done 2026-06-03 — `celilo-mgmt@0.1.0+1` (the API endpoint returns it; was
      404). Published as part of the full refactored-stack alpha push:
      `@celilo/cli@0.4.0-alpha.1`, `@celilo/capabilities@0.2.0-alpha.0`,
      `@celilo/event-bus@0.1.5-alpha.0`, `@celilo/e2e@0.7.13-alpha.2` (all
      `@alpha`) + 14 modules. The install paths now track `@alpha` (build-deb.sh
      / bootstrap.sh / install.sh), so the box pulls a CLI whose schema matches
      turnip's backup. See ISS-0017/0018 (publish bugs fixed en route).
- [x] **P2**: `apt install celilo-bootstrap` works on a fresh box. ✓ Shipped +
      validated by `e2e/tests/bootstrap-apt.test.ts`. (Re-confirm on aarch64
      hardware before the real run; the e2e runs arm64 under Docker.)
- [x] **P3**: deb installs bun via mise; bootstrap.sh/install.sh point at apt.
- [ ] **P4**: turnip's S3 credentials confirmed working; celilo-mgr's AWS
      CLI configured with the same creds; S3 prefix convention documented.
- [ ] **P5**: cele2e *backup → bootstrap → restore* migration test green —
      still TODO. The bootstrap-apt test covers install + self-deploy, not the
      restore loop or the 2026-05-31 backup/restore fixes (fleet-key capture,
      master-key path, daemon reload). Build this before touching real state.
- [ ] Operator has 60+ minutes of uninterrupted time.
- [ ] All 5 deployed modules (authentik, caddy, lunacycle, technitium,
      celilo-registry) are confirmed healthy on their current target VMs.
      Migration is not the time to discover one is wedged.
- [ ] Phase B.2 backup-decrypt verification has a working command (or
      `celilo restore --dry-run` exists).
- [x] SSH access to 10.0.120.10 verified. ✓ Re-confirmed 2026-06-03
      (`peba@10.0.120.10`, hostname `celilo-mgr`, aarch64).
- [x] celilo.computer reachable, registry serving celilo-mgmt module. ✓ (P1)
- [ ] apt.celilo.computer reachable, serving the celilo package. ✗ **BLOCKER
      for the apt-install path** — as of 2026-06-03 the host does NOT resolve and
      `celilo-apt-repo` is NOT deployed (not in turnip's module list). Two ways
      forward for Phase C: (A) deploy `celilo-apt-repo` + publish the debs to it,
      or (B) skip the repo — build the two debs locally (arm64), scp them to
      celilo-mgr, and `apt install ./celilo_*.deb ./celilo-bootstrap_*.deb`
      (apt installs local debs + resolves their stock deps). (B) is simpler for
      a one-time migration; (A) is the durable path. See "Phase C readiness" below.
- [ ] The operator's SSH public key file is identified — needed for
      `module config celilo-mgmt` in Phase E.

## Alternative paths (rejected, but documented)

### Alternative 1 — Raw filesystem copy + manual DB path rewrite

`rsync ~/Library/Application Support/celilo/ peba@10.0.120.10:/var/celilo/`,
then edit any macOS-pathed entries in the DB. Faster but skips the
documented migration surface, doesn't exercise `on_backup` / `on_restore`,
and silently re-implements logic that the SYSTEM_BACKUP spec already
handles. **Use only if backup-restore is provably broken** and the
operator needs the box up urgently.

### Alternative 2 — Cold rebuild

Bootstrap a fresh mgmt box, re-import every module, re-add every machine,
re-deploy every workload. Loses all Terraform state → orphans the existing
VMs. **Catastrophic for the deployed modules. Not viable.**

### Alternative 3 — Defer migration until BUILD_BUS Phase 5 lands

The cross-machine publish-event fan-out would let celilo-mgr self-update
from the laptop's publish events without manual S3 round-tripping of
backup envelopes. Cleaner long-term, but the migration to celilo-mgr is
itself a prerequisite for production use of the bus — chicken/egg.

### Alternative 4 — Ship the migration without P2 (apt package) using bootstrap.sh

Considered and rejected per D3. Would work technically but means the
first production deploy uses a path we'd immediately deprecate. Better
to invest in the apt package now and ship the migration with the
production install path.

## Critical files

**Reference:**
- `modules/celilo-mgmt/manifest.yml`
- `modules/celilo-mgmt/scripts/on_install.ts`
- `apps/celilo/src/services/backup-create.ts`
- `apps/celilo/src/cli/commands/restore.ts` — the `celilo restore --force` entrypoint
- `apps/celilo/src/services/restore-preflight.ts` — the non-empty-target guard

**Modified by the backup/restore correctness fixes (shipped 2026-05-31):**
- `modules/celilo-mgmt/scripts/on_backup.ts` — capture `<data-dir>/.ssh/`;
  master-key path fixed to `dirname(db_path)` (was `$HOME/.celilo`)
- `modules/celilo-mgmt/scripts/on_restore.ts` — stage the fleet `.ssh` keypair
- `apps/celilo/src/services/restore-from-file.ts` — `applyStagedSystemFiles`
  lays the fleet key back down (strict perms); result reports `sshKeyApplied`
- `apps/celilo/src/cli/commands/restore.ts` — success message advises an
  event-bus daemon restart
- `apps/celilo/src/services/restore-from-file.test.ts` — covers the `.ssh` apply

**Shipped earlier (apt packaging + bootstrap):**
- `packaging/celilo/` + `packaging/celilo-bootstrap/` — the deb specs
- `modules/celilo-website/site/public/{install,bootstrap}.sh` — point at apt
- `modules/celilo-apt-repo/` — the apt repo module
- `e2e/tests/bootstrap-apt.test.ts` — install + self-deploy e2e

**Still TODO:**
- `packages/e2e/` (or `e2e/tests/`) — the P5 *backup → bootstrap → restore*
  migration e2e, exercising the fixes above end-to-end

**State that gets relocated:**
- `~/Library/Application Support/celilo/celilo.db` (macOS, turnip) →
  `/var/celilo/celilo.db` (Linux, celilo-mgr)
- `~/Library/Application Support/celilo/master.key` →
  `/var/celilo/master.key`
- `~/Library/Application Support/celilo/events.db` →
  `/var/celilo/events.db`
- `~/Library/Application Support/celilo/modules/*/generated/terraform/terraform.tfstate` →
  `/var/celilo/modules/*/generated/terraform/terraform.tfstate`

## Related

- [[v2/MANAGEMENT_AS_NETAPP.md]] — the design spec this migration finally
  exercises in anger.
- [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] — the backup/restore mechanism
  this plan depends on end-to-end.
- [[v2/BUILD_BUS.md]] — the future replacement for manual S3 round-tripping
  once cross-machine fan-out lands (Phase 5 pending).
- [[v2/V2_ROADMAP.md]] — coordinating doc; both MANAGEMENT_AS_NETAPP and
  SYSTEM_BACKUP show as shipped there.
- `v2/CELILO_APT_PACKAGE.md` — **needs to be written** (P2 design doc).
- [[project-management-as-netapp]] — the project-memory entry that
  captured the original vision.
- [[project-machines]] — names of the actual hosts involved.
- [[project-celilo-install-pattern]] — D1 install pattern rationale.
