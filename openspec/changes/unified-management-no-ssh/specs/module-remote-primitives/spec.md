## ADDED Requirements

### Requirement: Modules reach remote systems only through typed primitives

A module hook SHALL reach a remote system only through a celilo runtime primitive
(`ctx.probe`, `ctx.converge`, `ctx.applyRenderedConfig`, `ctx.restartService`/
`reloadService`, `ctx.runAppCommand`/`runAppCommandWithSecret`, `ctx.waitFor`,
`ctx.tailLog`/`grepLog`, `ctx.fetchFile`/`pushFile`/`streamBackup`/`streamRestore`) or a
typed capability method. A module hook SHALL NOT hand-build a raw `ssh`/`child_process`
call. SSH SHALL exist only inside Ansible's transport and the primitives' implementations.

#### Scenario: Hook restarts a service

- **WHEN** a hook needs to restart a systemd unit on a target system
- **THEN** it SHALL call `ctx.restartService(system, unit)` (or `reloadService`)
- **AND** SHALL NOT open a hand-built `ssh … systemctl restart …`

#### Scenario: Hook checks health

- **WHEN** a hook needs to check whether an app is up
- **THEN** it SHALL call `ctx.probe(system, check)` (read-only, never Ansible)

### Requirement: Runtime writes are idempotent

A primitive that mutates a running app or the box SHALL be idempotent —
provision-or-return-existing — so that a redeploy does not spawn duplicates. A runtime
operation against a provider that is not healthy SHALL fail loud ("provider not healthy"),
never hang or half-succeed.

#### Scenario: Redeploy does not duplicate

- **WHEN** a runtime write (e.g. mint token, provision OIDC client) runs a second time
- **THEN** it SHALL return the existing resource rather than creating a duplicate

#### Scenario: Provider down at call time

- **WHEN** a runtime operation targets a provider that is not running/healthy
- **THEN** the operation SHALL fail loud with an explicit "provider not healthy" error

### Requirement: Desired-state config through converge, not per-rule SSH

Config that can be expressed as desired state (including runtime-computed content assembled
at hook time from a celilo DB table) SHALL be applied via `converge`/`applyRenderedConfig`
through Ansible's idempotent modules, which also own reboot-persistence. Per-rule imperative
SSH and hand-rolled save steps (e.g. `iptables-save`) SHALL be removed.

#### Scenario: Firewall ruleset reconcile

- **WHEN** a consumer module exposes a service (writes desired state to the port-forward
  registry)
- **THEN** a converge SHALL render the full ruleset and apply it via Ansible's
  `iptables`/`nftables` module
- **AND** there SHALL be no per-rule `iptables -A` over SSH and no manual `iptables-save`

### Requirement: Raw-exec escape hatch is justified and gated

`runAppCommand`/`runAppCommandWithSecret` SHALL be the only sanctioned raw-exec path,
reserved for apps with no HTTP API and no Ansible-able desired state. Every callsite SHALL
carry an inline `// escape-hatch:` comment naming why no capability/HTTP/converge path
exists. Secret-aware calls SHALL pass the secret on stdin (not argv) with log redaction.

#### Scenario: Uncommented escape hatch rejected

- **WHEN** a module script calls `runAppCommand*` without an `// escape-hatch:` justification
- **THEN** the recurrence-gate lint SHALL flag it as an error

### Requirement: Raw SSH in module scripts is mechanically impossible

A recurrence gate SHALL make raw remote exec in module scripts un-bypassable: Biome
`noRestrictedImports` bans `node:child_process`/`ssh2`/`net` in `modules/**/scripts/`, and
the `.netapp` publish-time static scan rejects a module whose bundled scripts reference
those imports or build raw `ssh root@` strings.

#### Scenario: Banned import blocked at publish

- **WHEN** a module bundles a script importing `node:child_process`
- **THEN** the `.netapp` packer static scan SHALL reject the module at publish time
