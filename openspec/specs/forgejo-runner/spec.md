# Forgejo Runner

## Purpose

The Forgejo Actions runner is a self-hosted CI worker deployed as a celilo
module (`forgejo-runner`) that polls the org's Forgejo server for jobs and
executes `.forgejo/workflows/*.yml`. It is a shared, org-scoped pool serving
every repo in the `celilo` org. Its registration token is handed across the
module boundary through a `source_forge` capability the Forgejo server module
provides, so the token handoff stays inside celilo's capability + secret system
rather than a hand-copied UI token.

## Requirements

### Requirement: source_forge capability on the server

The Forgejo server module SHALL provide a `source_forge` capability exposing
connection data — `instance_url` and an `ssh_clone_base` — plus two functions:
`issue_runner_token` and `revoke_runner`. `issue_runner_token({ scope, owner?,
repo? })` SHALL return a short-lived runner registration token; scope SHALL be
`org` (the `celilo` org) by default as least-privilege beyond global, so a
single org-scoped runner pool serves every repo in the org.
`revoke_runner({ name })` SHALL deregister a runner by name on the server. The
functions SHALL be implemented by invoking the Forgejo CLI / REST API inside the
server's LXC (the same privileged path the OIDC source uses).

#### Scenario: Issue an org-scoped registration token

- **WHEN** a consumer calls `source_forge.issue_runner_token({ scope: 'org',
  owner: 'celilo' })`
- **THEN** the capability SHALL return a short-lived registration token scoped to
  the `celilo` org

#### Scenario: Revoke a runner by name

- **WHEN** `source_forge.revoke_runner({ name })` is called
- **THEN** the server-side registration for that runner name SHALL be deleted so
  the runner no longer lingers as offline

### Requirement: Runner is a separate, stateless module

The runner SHALL be a separate celilo module (`modules/forgejo-runner/`), not
folded into the Forgejo server module. The runner SHALL be stateless and
outbound-only: it holds nothing precious, so `module remove` + redeploy is cheap
and lossless. Runners are ordinary long-lived modules running a `systemd`
daemon (`act_runner`). A separate module MAY still land on the same machine as
the server via universal infra-selection; separate module does not imply
separate machine.

#### Scenario: Redeploy is lossless

- **WHEN** the runner module is removed and redeployed
- **THEN** no precious state SHALL be lost, because the runner holds none

### Requirement: Registration token flows via the capability

The runner module SHALL `require` the `source_forge` capability. Its
`on_install` hook SHALL mint a scoped registration token by calling
`source_forge.issue_runner_token` and hand the token (plus the instance URL) to
Ansible as hook outputs; celilo SHALL store the token in the encrypted vault for
the run. The Ansible role SHALL consume it for a one-time `act_runner register`.

#### Scenario: on_install mints and hands off the token

- **WHEN** the runner's `on_install` hook runs
- **THEN** it SHALL call `source_forge.issue_runner_token` and set the token and
  instance URL as outputs for the Ansible role to consume

### Requirement: One-time idempotent registration

The Ansible role SHALL perform a one-time `act_runner register --instance <url>
--token <token> --labels <labels> --name <runner_name>`, guarded by
`creates: /var/lib/act_runner/.runner`, then generate the runner `config.yaml`
(host-mode labels, concurrency, optional npm cache) and enable the `act_runner`
daemon systemd unit. Re-deploy SHALL be idempotent: if `.runner` already exists,
registration SHALL be skipped and the freshly-minted token simply unused.

#### Scenario: Second deploy skips registration

- **WHEN** the runner module is deployed again and `/var/lib/act_runner/.runner`
  already exists
- **THEN** registration SHALL be skipped and the daemon left running

### Requirement: Host-mode execution with DB isolation

The runner SHALL use `act_runner` host-mode (steps run directly on the runner
machine), not docker-job-mode. The runner machine SHALL be provisioned with the
full celilo toolchain so jobs have bun/node/git/terraform/ansible/docker
available natively with no per-job image to maintain. Jobs that invoke `celilo`
(publish, e2e) SHALL run against an isolated, throwaway data dir
(`CELILO_DB_PATH` / `CELILO_DATA_DIR` per job) and SHALL never touch the
production management-plane fleet DB.

#### Scenario: CI job runs against an isolated DB

- **WHEN** a workflow job invokes `celilo`
- **THEN** it SHALL run against a per-job throwaway data dir, never the
  production celilo-mgr fleet DB

### Requirement: Outbound-only placement in dmz

The runner SHALL be placed in the `dmz` zone. It SHALL require zero inbound
access — it polls the server for jobs — so there SHALL be no
`firewall.exposeService` call and no inbound hole in the edge. It needs outbound
reach (the Forgejo instance, npm/registry, apt, action images); `dmz`→`app` is
allowed so it reaches the Forgejo server and celilo registry. The `dmz`
placement is chosen because it is the lowest-trust zone that can still reach
what the runner needs and it sits behind the firewall's egress policy; the
`internal` placement zone is explicitly the wrong call for running CI code.

#### Scenario: Runner opens no inbound port

- **WHEN** the runner module is deployed
- **THEN** it SHALL make no `firewall.exposeService` call and expose no inbound
  service

### Requirement: Toolchain provisioning with pinned runner version

The runner's Ansible role SHALL provision the runner host by reusing the celilo
toolchain (the `celilo` apt package supplies bun + docker + the CLI), drop the
`act_runner` binary, register, and enable the systemd unit — rather than
maintaining a bespoke runner image. The role SHALL take a `runner_version`
variable and install that exact `act_runner` release (not "latest"); the
operator bumps the default after verifying a new release locally.

#### Scenario: Pinned act_runner version installed

- **WHEN** the runner is provisioned
- **THEN** the exact `act_runner` release named by `runner_version` SHALL be
  installed, not "latest"

### Requirement: Runner health check

The runner module SHALL provide a `health_check` hook that verifies the runner
is registered, its `act_runner` daemon is active, and its last poll of the
server is fresh.

#### Scenario: Health check reports daemon state

- **WHEN** the runner's `health_check` hook runs
- **THEN** it SHALL confirm the runner is registered, the daemon is active, and
  the last poll is fresh

### Requirement: Clean uninstall deregisters the runner

The runner module's `on_uninstall` hook SHALL call
`source_forge.revoke_runner({ name })` to delete the server-side registration so
a removed runner does not linger in the Forgejo runner list as "offline", and
SHALL stop the `act_runner` daemon.

#### Scenario: Uninstall removes server-side registration

- **WHEN** the runner module is removed
- **THEN** its daemon SHALL be stopped and its server-side registration deleted
  via `source_forge.revoke_runner`, so it no longer appears in the runner list

### Requirement: Separate secret classes

The runner SHALL keep two secret classes separate. The runner registration token
is transient — issued by `source_forge.issue_runner_token`, stored in celilo's
vault, consumed once at register — and is module-managed. Publish credentials
(npm token, celilo-registry token, apt-repo signing key) used inside workflows
SHALL be stored as Forgejo repo/org secrets, independent of celilo's secret
store; CI tokens live in CI.

#### Scenario: Publish tokens live in Forgejo, not celilo

- **WHEN** a workflow needs publish credentials
- **THEN** those SHALL come from Forgejo org/repo secrets, not from celilo's
  secret store

### Requirement: Runner profile variable

The runner module SHALL take a `profile` user variable defaulting to `light`.
The `light` profile is a smaller LXC without Docker that runs unit tests,
biome, tsc, publish dry-runs, and `.deb` builds, and advertises the
`native:host` label so workflows can pin jobs with `runs-on: native`. The module
SHALL also accept `runner_name` (required; the stable name shown in Forgejo's
runner list), `labels`, and `concurrency` (default 1) user variables.

#### Scenario: Light runner claims native jobs

- **WHEN** a workflow job specifies `runs-on: native`
- **THEN** an idle `light` runner advertising `native:host` SHALL be able to
  claim it
