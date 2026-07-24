## Why

celilo manages the fleet through three layers: Terraform (declarative infra), Ansible
(declarative box config), and imperative `ssh root@host "…"` strings scattered through
`modules/*/scripts/`. The third layer is the problem. Hand-rolled SSH is non-idempotent
(iptables' provider literally comments that its `iptables -A` adds are non-idempotent),
has no plan/diff, leaves the box in an unknown state on partial failure, hides what's on
the machine from anyone reading the Ansible, and re-implements escaping/secrets/timeouts
(badly) in every module.

The load-bearing fact: hook scripts run **in-process on the orchestrator, not on the
target box**, and Ansible has **already converged** by the time hooks run (deploy pipeline
is Terraform → Ansible → hooks). So every SSH command in a hook is imperative work
happening *after* the declarative phase finished. The goal is to stop work leaking out of
the declarative phase into post-hoc SSH and give it a typed home: a small, fixed set of
celilo primitives on the existing `Runner`/`execRunner` seam in `@celilo/capabilities`.

**Principle — Modules never SSH.** A module declares desired state and calls `converge`,
calls another module's typed capability method, or calls a celilo runtime primitive. SSH
retreats to two places (Ansible's transport, and the implementation of a small fixed set
of primitives) and is banned from module code — enforced by a mechanical recurrence gate.

**Overlap:** this change bans raw SSH *inside module hooks* (the module→remote-box path).
It is distinct from `replace-ssh-cli-api`, which replaces the *operator→celilo-mgr* CLI
API; the two touch "SSH" but at unrelated boundaries.

## What Changes

- Land a fixed primitive set on the `Runner`/`execRunner` seam in `@celilo/capabilities`,
  reachable from hooks via `ctx.*`:
  - `probe(system, check)` — read-only health (systemctl/curl/dig), never Ansible.
  - `converge(system)` + `applyRenderedConfig(system, path, content, {reload})` —
    desired-state config, including runtime-computed content (caddy's Caddyfile, knot's
    Unbound views assembled at hook time from the `web_routes` DB table).
  - `restartService` / `reloadService(system, unit)` — systemctl + `caddy reload` (NEW).
  - `runAppCommand(system, cmd) → output` and `runAppCommandWithSecret(...)` — the only
    sanctioned raw-exec path (escape hatch for apps with no HTTP API and no Ansible-able
    state); each callsite MUST carry an inline `// escape-hatch:` justifying comment.
  - `waitFor(predicate, {timeout, backoff})` — a combinator over the other primitives; the
    predicate is an async thunk the orchestrator polls, never a bash string.
  - `tailLog` / `grepLog(system, unit, {pattern, lines})` — read side of queryable state.
  - `fetchFile` / `pushFile` / `streamBackup` / `streamRestore` — binary streaming in/out
    (the single biggest gap; `runAppCommand → string` physically can't do it).
- Convert modules to the primitives incrementally, biggest-win-first (iptables idempotency
  bug via full desired-ruleset reconcile through Ansible; backup/restore streaming).
- Recurrence gate (mechanical, un-bypassable): Biome `noRestrictedImports` bans
  `node:child_process` / `ssh2` / `net` in `modules/**/scripts/`, and the `.netapp`
  publish-time static scan rejects a module referencing those imports, raw `ssh root@`
  strings, or an uncommented `runAppCommand*` escape hatch.
- Ship `apps/celilo/MODULE_PRIMITIVES.md` (added to `package.json#files[]`, referenced from
  `AGENTS.md`) as the module-author source of truth; correct the SSH-teaching examples in
  `reference/MODULE_DEVELOPMENT_GUIDE.md`. A primitive isn't done until the guide documents it.
- De-duplicate the twice-declared, drifting `HookContext` (`packages/capabilities/src/
  types.ts` vs `apps/celilo/src/hooks/types.ts`) where new `ctx.*` primitives land.

## Capabilities

### New Capabilities

- `module-remote-primitives`: the typed, idempotent primitive set (probe / converge /
  applyRenderedConfig / restart-reload / runAppCommand(+secret) / waitFor / tail-grepLog /
  fetch-push-stream) that is the *only* way a module hook reaches a remote system, plus the
  recurrence gate that makes raw SSH/child_process in module scripts mechanically impossible.

### Modified Capabilities

<!-- none -->

## Impact

- `@celilo/capabilities` (`Runner`/`execRunner` seam) — new primitives; `HookContext`
  de-dup.
- `modules/iptables/scripts/*` — desired-ruleset reconcile via Ansible; kill per-rule SSH
  and manual `iptables-save`.
- `modules/{authentik,forgejo,caddy,knot,runner,builder}/scripts/*` — convert restart/
  reload, backup/restore streaming, OIDC/token mint (via `runAppCommandWithSecret`).
- Biome config + the `.netapp` packer static scan (the recurrence gate).
- `apps/celilo/MODULE_PRIMITIVES.md` (new) + `package.json#files[]` + `AGENTS.md`;
  corrections to `reference/MODULE_DEVELOPMENT_GUIDE.md`.
- `LOCAL` orchestrator-only work, deploy-time `$capability:` data, and existing HTTP-API
  `RUNTIME_CAP` providers stay as-is.
