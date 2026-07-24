# Celilo apt Package Install

## Purpose

The `celilo` Debian package makes `apt install celilo` the canonical production
install path for celilo on Debian-family systems. It installs the celilo CLI into
a `/var/celilo` install tree owned by a dedicated system user, pins its runtime
tools, and flows updates through standard `apt upgrade` semantics with built-in
signature verification. A companion `celilo-apt-repo` module serves the signed
package repository at `apt.celilo.computer`.

## Requirements

### Requirement: apt is the canonical install path

`apt install celilo` SHALL be the primary supported production install path on
Debian-family systems. The curl-pipe `install.sh` (CLI-only) and `bootstrap.sh`
paths SHALL remain as fallbacks for environments that cannot use apt (macOS,
non-Debian Linux) but SHALL NOT be the promoted path.

#### Scenario: Fresh Debian install

- **WHEN** an operator adds the mise and celilo apt repos and runs `apt install celilo`
- **THEN** celilo SHALL be installed with its CLI at `/usr/local/bin/celilo` and its
  state under `/var/celilo`
- **AND** `celilo --version` SHALL run successfully

### Requirement: Install tree at /var/celilo

The package postinst SHALL materialize the install tree at `/var/celilo`,
containing the pinned `.mise.toml`, the mise-installed `bun`, the
`@celilo/cli` node modules, the SQLite `celilo.db`, the `master.key` (created on
first need), and an initially empty `modules/` directory. State under
`/var/celilo` SHALL survive package upgrades.

#### Scenario: Postinst builds the tree

- **WHEN** the package is installed on a box that has never had celilo
- **THEN** postinst SHALL create `/var/celilo` and populate the pinned mise config,
  bun, and `@celilo/cli`
- **AND** SHALL initialize `celilo.db` if absent without clobbering existing state

### Requirement: Runtime tools split between mise and apt

The deb SHALL pin `bun` and `terraform` via a shipped `.mise.toml.template`
(mise installs them into `/var/celilo`), and SHALL rely on apt for `ansible` and
`docker.io`. Bumping a pinned tool version SHALL be a deb release.

#### Scenario: Tool provisioning

- **WHEN** postinst runs
- **THEN** it SHALL copy the mise template to `/var/celilo/.mise.toml` if absent and
  run `mise install` to materialize the pinned bun and terraform
- **AND** ansible and docker.io SHALL be provided as apt dependencies rather than via mise

### Requirement: mise is a hard apt dependency

The package SHALL declare `Depends: mise` (a hard dependency, not `Recommends`).
Because mise is not in standard Ubuntu repositories, the operator SHALL add
mise's own apt repo as a documented one-time prerequisite.

#### Scenario: Missing mise repo

- **WHEN** the operator attempts to install celilo without mise's apt repo configured
- **THEN** apt SHALL fail the install at dependency resolution, surfacing the missing
  dependency, rather than installing a broken celilo

### Requirement: Thin deb, npm-delivered CLI

The deb itself SHALL contain only the wrapper script, conffiles, and package
metadata (a few kilobytes). The actual `@celilo/cli` code SHALL be fetched from
npm at install time via `bun add @celilo/cli@<pinned>` in postinst. The postinst
therefore SHALL require internet access to npm at install time.

#### Scenario: CLI fetched at install

- **WHEN** postinst runs
- **THEN** it SHALL install `@celilo/cli` pinned to the package's version from npm
  into `/var/celilo/node_modules`

### Requirement: apt upgrade is the upgrade mechanism

`apt upgrade celilo` SHALL be the sole celilo-upgrade mechanism; there SHALL be no
separate `celilo system upgrade` command. The upgrade's postinst SHALL re-run
`bun add @celilo/cli@<new-version>`, re-downloading only changed packages.

#### Scenario: Upgrade preserves state

- **WHEN** an operator runs `apt upgrade celilo` from one version to a newer one
- **THEN** the new `@celilo/cli` SHALL become active
- **AND** the existing `/var/celilo` state (DB, master.key, modules) SHALL survive

### Requirement: Strict deb-version to npm-version lockstep

The deb's version SHALL be identical to the `@celilo/cli` npm version it installs.
A `celilo_X.Y.Z_<arch>.deb` SHALL install `@celilo/cli@X.Y.Z`. Bumping
`@celilo/cli` SHALL trigger a new deb release.

#### Scenario: Version identity

- **WHEN** `celilo_1.4.2_arm64.deb` is installed
- **THEN** it SHALL install `@celilo/cli@1.4.2`

### Requirement: Dedicated celilo system user

Postinst SHALL create a dedicated `celilo` system user (no home, no shell) that
owns `/var/celilo` at mode 0750. The wrapper script `/usr/local/bin/celilo` SHALL
drop privileges via `sudo -u celilo` for celilo subcommands. Postinst SHALL write
an `/etc/sudoers.d/celilo` snippet granting `celilo`-group members passwordless
`sudo -u celilo`.

#### Scenario: CLI runs as the celilo user

- **WHEN** an operator in the `celilo` group runs `celilo <command>`
- **THEN** the wrapper SHALL re-exec as the `celilo` user without a password prompt
- **AND** SHALL never run celilo or write `/var/celilo` as root

### Requirement: Wrapper honors CELILO_HOME

The wrapper script SHALL resolve the install tree from `CELILO_HOME` (default
`/var/celilo`), supporting multiple instances. If the resolved directory does not
exist, the wrapper SHALL fail with an actionable error rather than proceed.

#### Scenario: Missing install tree

- **WHEN** `CELILO_HOME` points to a directory that does not exist
- **THEN** the wrapper SHALL print an error naming the missing directory and exit non-zero

### Requirement: remove leaves state, purge prompts before wiping it

`apt remove celilo` SHALL remove the wrapper and conffiles but leave `/var/celilo`
intact so a reinstall recovers seamlessly. `apt purge celilo` SHALL additionally
prompt (high-priority debconf, default answer NO) before wiping `/var/celilo`.

#### Scenario: Accidental purge is guarded

- **WHEN** an operator runs `apt purge celilo` and accepts the default
- **THEN** `/var/celilo` (including master.key and the DB) SHALL be preserved

### Requirement: arm64 and amd64 support; arm32 excluded

The package SHALL ship for `arm64` and `amd64` as first-class architectures.
`arm32` SHALL NOT be supported because Bun does not publish arm32 binaries.

#### Scenario: Supported arch

- **WHEN** installing on arm64 or amd64
- **THEN** the pinned mise→bun install SHALL succeed and produce a working celilo

### Requirement: Signed repository at apt.celilo.computer

A `celilo-apt-repo` module SHALL serve the signed Debian repository at
`apt.celilo.computer`. It SHALL serve the static repo files (pool/, dists/, gpg/)
through the existing Caddy ingress using the `public_web` capability (no separate
nginx), and SHALL require `dns_registrar` for its A record. Repo metadata (the
signed `Release` file) SHALL be signed with a GPG key whose private half lives in
celilo's secret store and whose public half is served at
`https://apt.celilo.computer/gpg`.

#### Scenario: Signature verification

- **WHEN** an operator adds the celilo apt repo using the public key from `/gpg`
- **THEN** `apt update` SHALL verify the repo's signed `Release` file before trusting packages

### Requirement: Publishing via apt_publish capability, no SSH

Package publishing SHALL flow through the `apt_publish` capability provided by the
`celilo-apt-repo` module rather than SSH from the build machine. The capability
SHALL expose an authenticated HTTPS upload endpoint whose bearer token derives
from celilo's secret store. On receiving an upload it SHALL drop the file into
`incoming/` and run `reprepro processincoming` to regenerate the signed indices.
CI SHALL publish by emitting a build-bus webhook that celilo-mgmt handles:
downloading the `.deb` from the forge's artifacts API and invoking `apt_publish`.

#### Scenario: CI-triggered publish

- **WHEN** CI builds a new `.deb` and emits the build-published webhook
- **THEN** celilo-mgmt SHALL download the artifact and POST it to the `apt_publish`
  endpoint with the bearer token
- **AND** the apt server SHALL run reprepro and update the signed `dists/` index

#### Scenario: Duplicate publish rejected

- **WHEN** a webhook replay causes the same package version to be uploaded twice
- **THEN** reprepro SHALL detect the duplicate version and refuse it

### Requirement: Built with nfpm

The package SHALL be built with `nfpm` from a single YAML config, rather than
native Debian tooling (`debian/control` + `rules` + `changelog`).

#### Scenario: Package build

- **WHEN** the deb is produced from the nfpm config
- **THEN** a `celilo_<version>_<arch>.deb` SHALL be emitted for the target architecture
