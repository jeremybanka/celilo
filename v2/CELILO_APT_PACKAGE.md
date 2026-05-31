# Celilo apt Package

## Status

**Draft.** 2026-05-28. Specifies the `celilo` Debian package that makes
`apt install celilo` the canonical production install path. Hard
prerequisite (P2) of [CELILO_MGMT_MIGRATION.md](./CELILO_MGMT_MIGRATION.md);
also unlocks any future production celilo deploy on a Debian-family OS.

This is a **design doc**, not a playbook. The implementation work is the
output: a working apt repo at `apt.celilo.computer` serving signed
`celilo` packages for arm64 and amd64.

## Context

Per [CELILO_MGMT_MIGRATION.md §D3](./CELILO_MGMT_MIGRATION.md), the
operator's call was to gate the first production celilo deploy on the
apt package, rather than ship it with the legacy `bootstrap.sh` path
we'd immediately deprecate. The reasoning:

- First-impression UX matters. `apt install celilo` is what Linux
  operators reach for first; meeting them there avoids "why is this
  curl-pipe weirdness?" friction.
- The apt path naturally encodes the install pattern decided in
  [project-celilo-install-pattern](../...): a single `Depends:` line
  pulls in `mise` + `docker.io` + `ansible` from apt; `bun` +
  `terraform` are pinned in the deb's mise.toml and materialized in
  `/var/celilo` by postinst. No bash glue.
- Updates flow through standard `apt upgrade` semantics — predictable,
  reversible, well-understood by operators. **`apt upgrade celilo` IS
  the celilo-upgrade mechanism**; no separate `celilo system upgrade`
  command needed (see D4).
- Signature verification is built-in (apt verifies the repo's signed
  `Release` file). No "trust me run this script" handshake.

Today the only celilo install paths are:

1. `curl celilo.computer/install.sh | bash` — CLI-only (the dev laptop
   path); installs bun and the @celilo/* npm packages globally.
2. `curl celilo.computer/bootstrap.sh | bash` — same plus `celilo system
   init` and `celilo module import celilo-mgmt`, intended for fresh mgmt
   boxes.

Both predate the `/var/celilo` install pattern (D1 of the migration
doc), use a global install, and bun-pin via the official curl-pipe.

## User's vision

Captured during 2026-05-28 planning:

> "We need an apt package. The first production deploy should use the
> production install path, not bootstrap.sh."

Implication: the apt package is the **front door** going forward.
`bootstrap.sh` and `install.sh` become fallback paths for environments
that can't use apt (macOS, non-Debian Linux). They survive but are not
promoted.

## Foundational decisions (locked in)

### D1. Local install pattern at `/var/celilo`

Inherited from [project-celilo-install-pattern](../...) and
[CELILO_MGMT_MIGRATION.md D1](./CELILO_MGMT_MIGRATION.md). The postinst's
job is to materialize this tree:

```
/var/celilo/
├── .mise.toml              # pinned bun version, shipped by the deb
├── bun (via mise shim)     # installed by postinst (mise install)
├── node_modules/
│   └── @celilo/{cli,...}   # installed by postinst (bun add)
├── celilo.db               # created by 'celilo system init' (postinst)
├── master.key              # created on first need
└── modules/                # empty until 'module import'
```

### D2. Bun + Terraform via mise (pinned in the deb); Ansible + Docker via apt

The deb ships `/var/celilo/.mise.toml.template` as a conffile pinning
two tools: bun and terraform. Postinst copies the template to
`/var/celilo/.mise.toml` (if absent) and runs `mise install` inside
`/var/celilo`. Bumping a pinned tool version is a deb release.

**Updated 2026-05-28 from an earlier "ansible + terraform stay as apt
installs" stance.** Terraform moved to mise because it is not in
Ubuntu's standard repos — an apt-deps approach would have forced
operators to add a third apt repo (HashiCorp's) on top of mise +
celilo. Putting terraform under mise drops the apt-repo count back to
two (mise + celilo) and gives celilo per-install version control of
terraform.

Ansible stays in apt because it IS in Ubuntu's standard repos and
mise's `ansible-core` plugin pulls in `pipx` as a transitive dep —
not worth the apt-deb noise for the marginal version-pin benefit.

Docker (docker.io) stays in apt because kernel features mean it's not
mise-installable.

### D3. Mise itself is an apt dep (via mise's own apt repo)

`Depends: mise` lists mise as a hard dependency. Mise isn't in standard
Ubuntu repos, so the operator adds mise's apt repo as a prereq (one
line, documented in the install instructions). This is preferable to:

- **Bundling mise in our repo** — duplicates upstream's work, drift risk.
- **Postinst curl-pipes mise** — defeats the point of using apt.
- **`Recommends: mise`** — too soft; install would partially work and
  fail mysteriously at first `celilo` invocation.

### D4. The deb is a thin wrapper; `@celilo/cli` is the substance

The deb itself is **a few kilobytes** — ships only the wrapper script
+ conffiles + DEBIAN/ metadata. The actual celilo code arrives via
`bun add @celilo/cli@<pinned>` in postinst (downloaded from npm at
install time). The deb's version is in lockstep with the pinned
`@celilo/cli` version — `celilo_1.4.2_arm64.deb` installs
`@celilo/cli@1.4.2`.

**Measured sizes (as of @celilo/cli 0.3.30):**
- `.deb` itself: ~few KB (wrapper + control + scripts)
- `@celilo/cli` npm tarball: 3.29 MB (469 files)
- Full `/var/celilo/node_modules/` after postinst: ~110 MB (116
  packages including transitive deps)

**On the upgrade story:** there is no `celilo system upgrade` command
today, and this design means there doesn't need to be one. `apt
upgrade celilo` triggers postinst, which re-runs `bun add
@celilo/cli@<new-version>` against `/var/celilo`. Bun's package
manager handles the diff intelligently — only changed packages
re-download. So each upgrade pulls ~3 MB of `@celilo/cli` + whatever
shifted in transitive deps. Not the full 110 MB. The apt repo's
storage cost is dominated by old `.deb` versions (KB-scale) plus
package metadata; the 110 MB lives client-side at install time.

Tradeoff: the postinst needs internet (npmjs.com) at install time.
Alternative (vendor `@celilo/cli` inside the deb) bloats the package
~30× and breaks the npm-publish-as-source-of-truth model.
Internet-at-install is the standard apt model anyway (apt itself is
online). Offline-install support is a post-MVP nice-to-have.

### D5. Repo hosted at `apt.celilo.computer`; served by existing Caddy

A new `modules/celilo-apt-repo/` module sets up reprepro on a small
app-network container. It exposes the static files (pool/, dists/,
gpg/) via the existing Caddy ingress using the `public_web` capability
— **no separate nginx**. Pattern mirrors `modules/celilo-website/`
(static files served directly through Caddy).

The module declares no `provides:` capabilities other than the
`apt_publish` upload endpoint (D8). It's otherwise a leaf publish
target.

### D6. Signing keys live in celilo's secret store

Repo metadata signing (the signed `Release` file) uses a GPG key
created for this purpose. The private key is stored as a celilo
secret (encrypted with master.key); the public key ships in the
apt-repo module's static content at `https://apt.celilo.computer/gpg`.

### D7. arm64 + amd64 from day one; arm32 not supported

Both target architectures ship together starting from Phase 1:

- **amd64** — the dominant home-lab and cloud arch; future container
  deployments live here. First-class.
- **arm64** — celilo-mgr (the Raspberry Pi at 10.0.120.10) is arm64;
  Apple Silicon dev machines are arm64; most modern SBCs are arm64.
  First-class.

**arm32** (older Pis: Pi 1, Pi Zero, Pi 2 originals) is **not
supported** because Bun does not publish arm32 binaries. The pinned
mise→bun install in the postinst would fail. Operators on arm32
hardware can fall back to `install.sh` for the CLI-only path, but
running the full celilo stack on arm32 is not on the roadmap.

**Other architectures** (riscv, ppc64, etc.) are also out of scope
pending Bun support and operator demand. The packaging machinery
(nfpm — see D9) accepts additional arches with minimal config
changes if a need arises later.

### D8. CI publishes via build-bus webhook → `apt_publish` capability

NO ssh from the build machine to the apt server. The flow:

```
forgejo CI builds .deb
   │
   └─► forgejo emits "build published" webhook
          │
          ▼
       celilo-mgr  (celilo-mgmt module is the build-bus subscriber)
          │  1. downloads .deb from forgejo artifacts API
          │  2. invokes `apt_publish` capability on celilo-apt-repo
          │
          ▼
       celilo-apt-repo  (provides apt_publish)
          1. receives upload via authenticated HTTPS endpoint
          2. drops into incoming/
          3. runs reprepro processincoming
          4. signed dists/ index updates
```

The `apt_publish` capability is a custom celilo-native shape: HTTP
upload with auth derived from celilo's secret store, audit logged
through the event bus. Cleaner than running MinIO as a sidecar; auth
flow lives entirely inside celilo's machinery.

`apt_publish` capability shape (sketch):

```yaml
# In modules/celilo-apt-repo/manifest.yml
provides:
  capabilities:
    - name: apt_publish
      version: 1.0.0
      data:
        endpoint: https://$self:hostname/-/publish
        upload_token: $secret:upload_token
```

Consumed by celilo-mgmt's webhook handler:

```typescript
// In modules/celilo-mgmt/scripts/on_apt_publish_webhook.ts
const apt = ctx.capabilities.apt_publish;
await fetch(apt.endpoint, {
  method: 'POST',
  headers: { Authorization: `Bearer ${apt.upload_token}` },
  body: debFile,
});
// Apt server's handler runs reprepro processincoming on receipt.
```

### D9. Built with `nfpm`

`nfpm` is a Go-based tool with a single YAML config that produces
.deb, .rpm, and .apk packages. Dramatically simpler than native Debian
tooling for a wrapper-script package like this; one config file
instead of `debian/control` + `debian/rules` + `debian/changelog` +
makefile glue.

Tradeoffs accepted: nfpm produces non-reproducible debs by default
(embeds build timestamps). Reproducibility is not a priority for this
project today. If it becomes one, a switch to `dpkg-buildpackage` is
mechanical.

### D10. `/var/celilo` owned by dedicated `celilo` system user

Postinst creates a system user `celilo` (no home, no shell), owns
`/var/celilo`, mode 0750. The wrapper script `/usr/local/bin/celilo`
does `sudo -u celilo ...` for celilo subcommands. Operators in the
`celilo` group can run celilo without a sudo password.

Inside postinst (running as root during `apt install`), the
`sudo -u celilo` calls don't require a password — root can `sudo` to
any user unconditionally. The user-facing `sudo -u celilo` from the
wrapper script requires the operator's user to be in the `celilo`
group OR for sudoers to allow it (postinst writes a
`/etc/sudoers.d/celilo` snippet).

### D11. `apt purge` prompts before wiping `/var/celilo`

- `apt remove celilo` — removes `/usr/local/bin/celilo` + the conffiles
  in `/etc/celilo/`. Leaves `/var/celilo` (DB, master.key, modules)
  intact. Reinstall recovers seamlessly.
- `apt purge celilo` — removes everything `remove` does, PLUS prompts
  (debconf, high priority) before wiping `/var/celilo`. Default
  answer: **NO**. The operator has to explicitly say yes to lose
  state.

The defensive default matters: someone running `apt purge celilo` to
"clean up unused packages" should not lose their master.key.

### D12. Strict deb-version ↔ npm-version lockstep (D4 corollary)

The deb's version IS the `@celilo/cli` npm version. Bumping
`@celilo/cli` triggers a new deb release. Single source of truth;
nothing for operators to reason about.

### D13. macOS path is out of scope for this doc

Tracked separately as `v2/CELILO_HOMEBREW_TAP.md` (not yet written).
macOS users (including turnip!) continue using `install.sh` until a
Homebrew tap exists.

## Package structure

### Files shipped inside the .deb

```
celilo_<version>_<arch>.deb contents:

/usr/local/bin/celilo                      # wrapper script (executable)
/etc/celilo/
  ├── env.example                          # AWS creds, telemetry endpoints, etc.
  └── mise.toml.template                   # conffile — copied to /var/celilo/.mise.toml
/etc/sudoers.d/celilo                      # grants celilo-group members passwordless sudo -u celilo
DEBIAN/
  ├── control
  ├── conffiles
  ├── postinst
  ├── prerm
  ├── postrm
  └── templates                            # debconf templates (purge prompt)
```

### Wrapper script (`/usr/local/bin/celilo`)

```bash
#!/usr/bin/env bash
set -e
CELILO_HOME="${CELILO_HOME:-/var/celilo}"
if [ ! -d "$CELILO_HOME" ]; then
  echo "celilo: CELILO_HOME=$CELILO_HOME does not exist" >&2
  echo "  (re-run 'sudo apt install --reinstall celilo' to initialize)" >&2
  exit 1
fi
# If not already running as celilo, drop privileges. Operators in
# the celilo group get this for free via /etc/sudoers.d/celilo.
if [ "$(id -un)" != "celilo" ]; then
  exec sudo -u celilo "$0" "$@"
fi
cd "$CELILO_HOME"
exec mise exec -- bun run node_modules/@celilo/cli/bin/celilo "$@"
```

Honors `CELILO_HOME` env var (D1 multi-instance support).

### control file

```
Package: celilo
Version: <X.Y.Z matching @celilo/cli — D12>
Architecture: arm64 | amd64
Maintainer: Peter Banka <peter.banka@gmail.com>
Depends: mise (>= 2025.1.0), docker.io, ansible, curl, git, gnupg, sudo
Section: admin
Priority: optional
Homepage: https://celilo.computer
Description: Celilo — home lab orchestration
 Celilo deploys modules (services, DNS, firewalls, etc.) across
 heterogeneous infrastructure (Proxmox, DigitalOcean, bare metal).
 .
 This package installs the celilo CLI in /var/celilo and creates a
 wrapper at /usr/local/bin/celilo. State (the SQLite DB, master
 encryption key, deployed-module Terraform state) lives in
 /var/celilo and survives package upgrades.
```

### postinst (sketch)

```bash
#!/bin/bash
set -e

CELILO_HOME=/var/celilo
CELILO_USER=celilo

# 1. Create celilo user/group (D10).
if ! getent passwd $CELILO_USER >/dev/null; then
  adduser --system --group --home $CELILO_HOME --no-create-home \
          --shell /usr/sbin/nologin $CELILO_USER
fi

# 2. Create the tree.
mkdir -p $CELILO_HOME
chown -R $CELILO_USER:$CELILO_USER $CELILO_HOME
chmod 0750 $CELILO_HOME

# 3. Install conffile -> /var/celilo.
if [ ! -f $CELILO_HOME/.mise.toml ]; then
  install -o $CELILO_USER -g $CELILO_USER -m 0644 \
    /etc/celilo/mise.toml.template $CELILO_HOME/.mise.toml
fi

# 4. Materialize bun via mise (idempotent). Postinst runs as root,
#    so sudo -u celilo does not prompt for a password.
sudo -u $CELILO_USER bash -c "cd $CELILO_HOME && mise install"

# 5. Install @celilo/cli pinned to the package version (D12).
CELILO_VERSION="#DEBHELPER#"   # template-substituted at build time
sudo -u $CELILO_USER bash -c "cd $CELILO_HOME && \
  mise exec -- bun add @celilo/cli@$CELILO_VERSION --no-save"

# 6. Initialize DB if absent (does NOT clobber existing state).
if [ ! -f $CELILO_HOME/celilo.db ]; then
  sudo -u $CELILO_USER /usr/local/bin/celilo system init --accept-defaults
fi

#DEBHELPER#   # standard dh_installdeb-inserted helpers
```

### prerm / postrm

`prerm` — stop the celilo daemon if it's running (once a daemon exists;
see Open Q1).

`postrm` — handle `purge` case (D11): if `$1 = purge`, debconf prompt
"Permanently delete /var/celilo? [y/N]"; default NO. On yes, recursively
remove the tree.

## The apt repo (apt.celilo.computer)

### Layout on disk

```
/var/celilo-apt-repo/
├── conf/
│   ├── distributions       # reprepro config (stable, dists, etc.)
│   ├── options
│   └── pulls               # if mirroring other repos (probably not)
├── incoming/               # apt_publish endpoint drops .debs here
├── pool/                   # reprepro-managed
│   └── main/c/celilo/
│       ├── celilo_1.4.2_amd64.deb
│       └── celilo_1.4.2_arm64.deb
├── dists/                  # reprepro-managed; signed Release files
│   └── stable/
│       ├── main/
│       │   ├── binary-amd64/
│       │   ├── binary-arm64/
│       │   └── source/
│       ├── InRelease       # signed
│       └── Release
└── gpg/                    # public key, served as /gpg
    └── celilo-apt.pub
```

### Service shape (modules/celilo-apt-repo)

- **Static file serving via existing Caddy** (using `public_web`
  capability). Caddy gets `apt.celilo.computer` as a route serving
  `/var/celilo-apt-repo/` directly. Pattern matches
  `modules/celilo-website/`. **No nginx.**
- **`apt_publish` capability**: small Bun HTTP server bound to a
  local-only socket (or behind a Caddy auth-required route at
  `/-/publish`) that accepts authenticated POSTs to drop files into
  `incoming/` and trigger reprepro.
- **systemd path-unit + timer fallback**: if `incoming/` somehow gets
  files outside the publish path (manual upload during bootstrap),
  the path-unit triggers `reprepro processincoming default`.
  Idempotent.
- **GPG key for signing**: lives in
  `/var/celilo-apt-repo/.gnupg/`, owned by the repo's service user,
  mode 0700. Populated at deploy time from the celilo secret store
  (via secret materialization, D6).

### Module manifest sketch

```yaml
# modules/celilo-apt-repo/manifest.yml
id: celilo-apt-repo
version: 1.0.0
description: Debian apt repository for the celilo package

variables:
  declares:
    - name: hostname
      description: FQDN to serve the repo at
      default: apt.celilo.computer

secrets:
  declares:
    - name: gpg_private_key
      description: ASCII-armored GPG private key for signing Release files
    - name: upload_token
      description: Bearer token authorizing apt_publish endpoint POSTs

provides:
  capabilities:
    - name: apt_publish
      version: 1.0.0
      data:
        endpoint: "https://$self:hostname/-/publish"
        upload_token: "$secret:upload_token"

requires:
  capabilities:
    - name: public_web      # Caddy ingress
    - name: dns_registrar   # apt.celilo.computer A record
```

## Installation flow (operator perspective)

Once everything's in place, installing celilo on a fresh Ubuntu box:

```bash
# 1. Add mise's apt repo (one-time, per D3).
curl -fsSL https://mise.jdx.dev/gpg-key.pub | sudo gpg --dearmor \
  -o /etc/apt/keyrings/mise.gpg
echo "deb [signed-by=/etc/apt/keyrings/mise.gpg] https://mise.jdx.dev/deb stable main" \
  | sudo tee /etc/apt/sources.list.d/mise.list

# 2. Add celilo's apt repo.
curl -fsSL https://apt.celilo.computer/gpg | sudo gpg --dearmor \
  -o /etc/apt/keyrings/celilo.gpg
echo "deb [signed-by=/etc/apt/keyrings/celilo.gpg] https://apt.celilo.computer stable main" \
  | sudo tee /etc/apt/sources.list.d/celilo.list

# 3. Install.
sudo apt update
sudo apt install -y celilo

# 4. Done — celilo is now at /usr/local/bin/celilo, state in /var/celilo.
celilo --version
celilo module list   # empty unless 'import' has been run
```

For the migration-doc Phase C, this replaces the curl-pipe bootstrap
entirely. **All installation instructions on celilo-website (currently
prominently featuring `curl install.sh | bash`) need to be updated to
lead with apt** — see Critical Files.

## Implementation plan

**Phase 1 — Package builds locally on turnip.**
- Stand up an `nfpm.yaml` (D9) under `packaging/celilo/`.
- `bun run build:deb` produces `dist/celilo_<v>_<arch>.deb` for the
  current arch.
- Manual install works: `sudo dpkg -i dist/celilo_*.deb` on a fresh
  Ubuntu VM (or LXC) produces a working celilo.
- Wrapper, postinst, prerm, postrm all behave correctly under
  install / upgrade / remove / purge.
- **Done when**: a fresh Ubuntu/arm64 container can `dpkg -i` and run
  `celilo --version` successfully.

**Phase 2 — Cross-arch builds on turnip via docker buildx.**
- Add a docker-buildx-based build target so turnip (arm64 mac) can
  produce amd64 .debs and vice versa.
- Output: signed `dist/celilo_<v>_arm64.deb` and
  `dist/celilo_<v>_amd64.deb` from a single `bun run build:deb` invocation.
- **Done when**: turnip produces both arches; both install + smoke
  test on the respective target containers.

**Phase 3 — apt.celilo.computer up.**
- `modules/celilo-apt-repo/` ships with manifest, Ansible role,
  on_install hook (wires `public_web`, `dns_registrar`, materializes
  GPG key from secret store).
- Deploy via the existing celilo pipeline (Caddy + DNS + container).
- Initial `reprepro` setup; Phase 2's manually-built .debs uploaded
  via the `apt_publish` endpoint (or directly into `incoming/` for
  bootstrap) and visible via `apt update` from a test box.
- **Done when**: `apt install celilo` works end-to-end from a fresh
  box that hadn't seen celilo before.

**Phase 4 — cele2e test for the apt-install path.**
- New cele2e test deploys `celilo-apt-repo` inside the sim, uploads
  the Phase-2 .debs, then provisions a fresh Ubuntu sim node, adds
  the apt repo, `apt install celilo`, asserts the install succeeds
  and produces a working CLI.
- This is the test that the migration doc's P5 references — same
  test rig, shared infrastructure.
- **Done when**: cele2e test green on CI; covers install + upgrade +
  remove + purge paths in the sim.

**Phase 5 — Wire CI to publish (LAST — runs AFTER the migration's
e2e prerequisite is in place).**
- Once forgejo-runner ships ([CI_PIPELINE Phase 2](./CI_PIPELINE.md)),
  hook a CI workflow to release tags.
- Workflow: build .debs for both arches → emit build-bus webhook to
  celilo-mgr → celilo-mgmt's webhook handler downloads from forgejo
  artifacts → invokes `apt_publish` capability → apt server processes
  incoming.
- **Done when**: tagging a release in git automatically publishes a
  new celilo deb visible via `apt update` without manual operator
  intervention.

## Testing strategy

- **Unit-level**: `bats` tests for the wrapper script (CELILO_HOME
  resolution, sudo-drop behavior, error messages).
- **Package-level**: a `test/install.sh` that runs in a fresh
  ubuntu:24.04 container (both arches via docker buildx), installs the
  deb, runs a smoke test (`celilo --version`, `celilo system config
  get`, `celilo module list`), then exercises `apt remove` and `apt
  purge` and asserts the right state remains/leaves. Runs in Phase 1.
- **Upgrade-path**: install v1.4.1, exercise it briefly, upgrade to
  v1.4.2, assert state survives and new code is active.
- **End-to-end (cele2e)**: Phase 4 cele2e test exercises the full
  flow inside the sim — apt-repo module deployed, .deb uploaded,
  fresh node installs from the sim's apt.celilo.computer. This is the
  shared test surface with the migration doc's P5; covers the apt
  install path under realistic conditions.

## Risk register

| Risk | Mitigation |
|---|---|
| Postinst needs internet (npm) and the box doesn't have it at install time | Document the requirement; offer an "offline" install path that uses a vendored tarball as a fallback (post-MVP) |
| GPG private key leaks (compromises the apt repo's trust) | Key never leaves the celilo secret store; CI signs by invoking the `apt_publish` capability rather than receiving the raw key; rotation procedure documented from day one |
| Mise's apt repo goes down mid-install | apt's standard "couldn't fetch dependency" error; operator retries. Documenting mise as a hard dep makes this visible at install time, not at runtime |
| Bun pin in `.mise.toml` becomes stale (security/perf) | Bumping bun version is a deb release; CI flags when bun has new LTS or security release |
| `apt purge celilo` accidentally wipes /var/celilo | D11 debconf prompt with default NO; documented in package description |
| The deb installs but `celilo` runs as root and writes /var/celilo as root | D10 dedicated user resolves; verified by package-level test |
| arm64 build differs from amd64 in subtle ways (e.g., bun version availability) | Both archs tested in Phase 4 cele2e every release |
| Operator on a non-Debian system can't install | D13 punt — Homebrew tap covers macOS; install.sh covers other Linux |
| Build-bus webhook misfires or replays cause duplicate publishes | reprepro detects duplicate version uploads and refuses; webhook delivery is idempotent |

## Open questions

1. **Should the apt package own a systemd service for the celilo
   daemon?** Once a celilo daemon exists (event-bus consumer,
   scheduler, etc.), the package needs a
   `/etc/systemd/system/celilo.service` unit. This doc defers — the
   daemon design isn't finalized yet. Possibly a separate
   `celilo-daemon` deb that depends on `celilo`. Wait for the daemon
   to land before re-opening.

Yes.

2. **How does the apt package coexist with `infra/celilo` (the dev
   wrapper) on a Linux dev box?** Precedence: **prefer
   `infra/celilo`**. If a developer also installs the apt package on
   their Linux dev box, the dev wrapper at `infra/celilo` should win.
   Document this in the package README and in the apt-package's
   description: "If you're running celilo out of a source checkout,
   put that checkout earlier on PATH than `/usr/local/bin`."

an apt package and `infra/celilo` will never co-exist.

## Future work (tracked separately)

- **`celilo-bootstrap` virtual package** (
  [v2/CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md](./CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md))
  — meta-package combining `celilo` + sensible mgmt-server defaults
  (auto-imports celilo-mgmt, auto-adds localhost machine, etc.).
  Reduces the post-install steps for the management-box flow. v1.1
  scope.
- **Homebrew tap** (`v2/CELILO_HOMEBREW_TAP.md`, not yet written) —
  parallel install path for macOS. Mirrors this doc's structure;
  formula installs mise+docker (cask)+terraform+ansible, creates
  `/usr/local/var/celilo` (or wherever Homebrew puts persistent state
  on the operator's box).
- **Offline install path** — a self-contained `.deb` variant that
  bundles `@celilo/cli` + transitive deps for air-gapped installs.

## Critical files

**New (this work):**
- `modules/celilo-apt-repo/manifest.yml`
- `modules/celilo-apt-repo/ansible/roles/celilo-apt-repo/tasks/main.yml`
  — installs reprepro, sets up incoming/ + the apt_publish HTTP
  server (Bun) + the path-unit fallback, materializes the GPG key.
- `modules/celilo-apt-repo/scripts/on_install.ts` — wires
  public_web, dns_registrar; registers the `apt_publish` capability.
- `modules/celilo-apt-repo/scripts/apt-publish-server.ts` — Bun HTTP
  server backing the `apt_publish` capability (accepts authenticated
  POSTs, validates, drops into incoming/, triggers reprepro).
- `packaging/celilo/nfpm.yaml` — package build spec.
- `packaging/celilo/postinst`, `prerm`, `postrm`,
  `mise.toml.template`, `wrapper.sh`, `sudoers.d-celilo`,
  `env.example`.
- `packaging/celilo/test/install.sh` — package-level test.
- `packages/e2e/src/tests/celilo-apt-install.ts` — Phase 4 cele2e
  test (also serves migration doc P5).
- `modules/celilo-mgmt/scripts/on_apt_publish_webhook.ts` — Phase 5
  build-bus webhook handler that downloads from forgejo and invokes
  the apt_publish capability.

**Modified:**
- `modules/celilo-website/site/public/install.sh` — sunset banner
  pointing operators at apt; CLI-only fallback retained.
- `modules/celilo-website/site/public/bootstrap.sh` — same;
  mgmt-box fallback retained.
- `modules/celilo-website/site/src/pages/index.astro` (and any
  install-docs page) — front-and-center "apt install celilo"
  instructions; demote curl-pipe paths.
- `modules/celilo-website/site/public/docs/install/*` — full install
  guide rewrite around apt.
- `v2/CELILO_MGMT_MIGRATION.md` — Phase C already points at `apt
  install celilo`; cross-link this doc.
- `v2/V2_ROADMAP.md` — add CELILO_APT_PACKAGE, CELILO_MGMT_MIGRATION,
  CELILO_BOOTSTRAP_VIRTUAL_PACKAGE to the docs table and pending-work
  section.

**Reference:**
- `apps/celilo/package.json` — version source of truth (D12 lockstep).
- `scripts/publish.ts` — gets a new phase that triggers a deb build
  + publish after npm publish (publilo extension).

## Related

- [[v2/CELILO_MGMT_MIGRATION.md]] — the consumer; this doc unblocks
  the migration's P2.
- [[v2/CELILO_BOOTSTRAP_VIRTUAL_PACKAGE.md]] — v1.1 meta-package built
  on top of this doc's `celilo` package.
- [[v2/MANAGEMENT_AS_NETAPP.md]] — the broader vision this serves.
- [[v2/PUBLILO_CLI.md]] — the publish pipeline that grows a "build
  + ship deb" phase as part of this work.
- [[v2/BUILD_BUS.md]] — the webhook substrate Phase 5 rides on.
- [[v2/CI_PIPELINE.md]] — Phase 2 forgejo-runner is what eventually
  hosts the deb builds (D8 / Phase 5).
- [[project-celilo-install-pattern]] — the install pattern the
  postinst materializes.
- [[project-publilo-vision]] — apt-package publishing is a natural
  extension of publilo's responsibilities.
