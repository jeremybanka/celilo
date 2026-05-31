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

### D3. Migration is gated on apt-packaging celilo (P2 prereq below)

The operator picked **block migration on the apt package**. Rationale: the
first production deploy should use the production install path, not a
bootstrap.sh that we'll then immediately deprecate. `apt install celilo`
becomes the front door; bootstrap.sh stays around for "I don't have apt"
emergencies but is no longer the recommended path.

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
      │                             │ ◄── 4. apt install celilo
      │                             │       creates /var/celilo
      │                             │       installs mise+bun │
      │                             │       imports mgmt mod  │
      │                             │                  │      │
      │                             │                  └─────►│ 5. aws s3 cp
      │                             │                         │    pulls backup
      │                             │                         │
      │                             │                         │ 6. celilo restore
      │                             │                         │    --from backup
      │                             │                         │
      │                             │                         │ 7. machine add
      │                             │                         │    earmark
      │                             │                         │    deploy mgmt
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

### Phase C — Bootstrap the new box (post-apt-package)

**C.1. SSH in:**

```bash
ssh peba@10.0.120.10
```

**C.2. Install celilo via apt.** Once P2 lands, this is a one-liner:

```bash
# Add the celilo apt repo (signed GPG; covered by the apt-package spec):
curl -fsSL https://apt.celilo.computer/gpg | sudo gpg --dearmor \
  -o /etc/apt/keyrings/celilo.gpg
echo "deb [signed-by=/etc/apt/keyrings/celilo.gpg] https://apt.celilo.computer stable main" \
  | sudo tee /etc/apt/sources.list.d/celilo.list
sudo apt update
sudo apt install -y celilo
```

What `apt install celilo` does (per P2):
1. Pulls `mise`, `docker.io`, `terraform`, `ansible`, OS basics as deps.
2. Postinst creates `/var/celilo`, writes `.mise.toml`, runs `mise install`
   to materialize the pinned bun version.
3. Runs `bun add @celilo/cli` inside `/var/celilo` (local node_modules).
4. Installs `/usr/local/bin/celilo` wrapper.
5. Initializes the celilo DB at `/var/celilo/celilo.db` via
   `celilo system init --accept-defaults` (or equivalent — the postinst
   should set sane defaults; restore overwrites these).
6. Imports the `celilo-mgmt` module from the registry.

**C.3. Verify:**

```bash
which celilo                # /usr/local/bin/celilo
celilo --version
ls -la /var/celilo/         # .mise.toml, bun, node_modules, celilo.db, ...
celilo system config get | head -10
celilo module list          # should show celilo-mgmt as IMPORTED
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

**D.3. Run restore.**

```bash
celilo restore --from ~/celilo-mgr-backup.tar.gz.enc
```

Per the SYSTEM_BACKUP spec this is non-destructive at pre-flight (refuses
if existing state would be clobbered), then runs the celilo-mgmt module's
`on_restore` hook to lay down the DB + master.key + TF state per module +
machine pool, plus the post-hook system-file swap and a Drizzle migration
sweep. Critically: the hook writes to `/var/celilo/` paths (per D1), not
the legacy `/var/lib/celilo/` location.

**D.4. Verify state landed correctly:**

```bash
celilo machine list        # should show briq + (eventually) celilo-mgr itself
celilo module list         # should show all 12 imported modules with correct status
celilo system config get   # should reflect the laptop's chosen DNS/subnet config
# Spot-check a deployed module's TF state at the new path:
ls /var/celilo/modules/caddy/generated/terraform/terraform.tfstate
```

### Phase E — Self-deploy celilo-mgmt

The mgmt box has the state but isn't yet self-managed. Finish the loop:

```bash
# Add celilo-mgr to its own machine pool. Per D-decision: use 127.0.0.1
# (not 10.0.120.10) so Ansible-localhost semantics are clean.
celilo machine add --hostname celilo-mgr --ip 127.0.0.1 \
  --ssh-user peba --ssh-key-file ~/.ssh/id_ed25519.pub
celilo machine earmark celilo-mgr celilo-mgmt
celilo module config celilo-mgmt   # interactive — supply subnets / DNS / SSH key
celilo module deploy celilo-mgmt
```

This is what makes the box self-describing: the celilo-mgmt module's
Ansible role runs on the box itself, the `on_install` hook registers the
host via `machine add` (idempotent — already there), and the daemon
starts as a managed artifact rather than something installed-by-hand.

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
| Restore changes paths from macOS → Linux → /var/celilo silently (e.g., `db_path` in module config still points at `~/Library/...`) | Audit `system config get` post-restore; the celilo-mgmt module's `on_install` rewrites `db_path` via `system apply-config` so this should self-heal, but verify. The /var/lib → /var/celilo transition (D1) is a NEW path change vs. the SYSTEM_BACKUP spec — verify on_restore handles it |
| Backup-envelope schema version mismatch | The envelope is self-describing per SYSTEM_BACKUP spec; CLI versions on laptop and celilo-mgr should match (both pulled from `@celilo/cli` pinned-by-apt at migration time) |
| S3 upload corruption | `aws s3 cp` validates MD5 on upload; Phase D.3 will fail loudly if the envelope is bad. Phase A.3 snapshot is the last-resort fallback |
| `apt install celilo` postinst fails partway (e.g., mise install can't reach bun's release host) | Apt's standard "leave the system in a recoverable state on postinst failure" applies; manual fixup possible. The P5 e2e test exercises this path. |
| Restore on new box races with the laptop daemon still writing events to the (about-to-be-stale) DB | Verified: no celilo daemon running on turnip (Phase A.3 note). No mitigation needed. |
| celilo.computer DNS / TLS fails mid-bootstrap | apt repo would be at apt.celilo.computer (same DNS); if down, raw `dpkg -i` of a downloaded .deb is the fallback. P2 should spec a "release artifacts also available at github releases" backup. |

## Pre-migration checklist

Before kicking this off:

- [ ] **P1**: celilo-mgmt module published to celilo.computer registry (curl
      the API endpoint, get a 200).
- [ ] **P2**: `apt install celilo` works on a fresh Ubuntu/aarch64 box.
      Validated by P5.
- [ ] **P3**: bootstrap.sh and install.sh updated to use mise. Verified by
      installing on a clean container.
- [ ] **P4**: turnip's S3 credentials confirmed working; celilo-mgr's AWS
      CLI configured with the same creds; S3 prefix convention documented.
- [ ] **P5**: cele2e migration test green on CI.
- [ ] Operator has 60+ minutes of uninterrupted time.
- [ ] All 5 deployed modules (authentik, caddy, lunacycle, technitium,
      celilo-registry) are confirmed healthy on their current target VMs.
      Migration is not the time to discover one is wedged.
- [ ] Phase B.2 backup-decrypt verification has a working command (or
      `celilo restore --dry-run` exists).
- [ ] SSH access to 10.0.120.10 verified from the same shell that'll run
      the migration. ✓ (verified during plan-doc investigation)
- [ ] celilo.computer reachable, registry serving celilo-mgmt module
      (depends on P1).
- [ ] apt.celilo.computer reachable, serving the celilo package (depends on P2).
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

**Reference (not modified by this plan):**
- `modules/celilo-mgmt/manifest.yml`
- `modules/celilo-mgmt/scripts/on_install.ts`
- `modules/celilo-mgmt/scripts/on_backup.ts`
- `modules/celilo-mgmt/scripts/on_restore.ts`
- `apps/celilo/src/services/backup-create.ts`
- `apps/celilo/src/services/backup-restore.ts`

**Modified by prerequisites (not this migration directly):**
- `modules/celilo-website/site/public/bootstrap.sh` — P3 mise pivot
- `modules/celilo-website/site/public/install.sh` — P3 mise pivot
- `modules/celilo-mgmt/ansible/roles/celilo-mgmt/tasks/install-bun.yml` →
  `install-mise.yml` — P3 mise pivot
- `modules/celilo-mgmt/scripts/on_install.ts` — verify `/var/celilo` paths
  not `/var/lib/celilo` (D1)
- `modules/celilo-mgmt/scripts/on_restore.ts` — same
- NEW: `modules/celilo-apt-repo/` — P2 apt repo module (or similar location)
- NEW: `packages/e2e/src/tests/celilo-mgr-migration.ts` — P5 e2e test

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
