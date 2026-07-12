# Celilo MCP Service (`@celilo/mcp`)

> **Status:** APPROVED design (operator-reviewed). Ready to implement in slices.
> Future-work extension (§Future Work) is spec'd but explicitly out of v1 scope.

## Context

We just shipped the **remote CLI-over-SSH API** (`celilo --remote <dest> <cmd>`,
PR #297): a per-principal, deny-by-default, audited, interview-capable transport
that runs any celilo command on celilo-mgr over SSH and streams structured NDJSON
back. That API is the natural substrate for an **MCP server** that lets an LLM
(Claude, or any MCP client) operate and reason about a *live production* celilo
fleet.

Today there is **no MCP server** in the repo. This doc specs one.

## User's Vision

An MCP service — **`celilo-mcp`** — that an operator points at their production
celilo management server and then uses (via Claude) to **manage modules and
services on a live system, and answer questions about it**. Explicit requirements:

1. Two configuration items only: **default user** and **where the celilo
   management server is**.
2. It sets up **authentication** to that system.
3. It does **not** provision/set up the management server — that's a separate
   concern (the `celilo-bootstrap` / `/celilo-release` chain).
4. It **knows 100% of celilo's API** for managing modules and services in a live
   production system — every command, **always current**.
5. It knows how to **gather information** from the server to answer questions.
6. It knows **how modules are deployed**.
7. It knows how modules **interact through the capability system**.
8. It can make **quick troubleshooting assessments** for module-deploy problems.
9. It knows how to **upgrade npm modules** on the server.
10. It knows how to **upgrade apt packages** on the server.
11. It **understands** Proxmox services, namecheap/DNS, IdP, and capabilities of
    that nature.

## The tool surface grows with the fleet — Joe's story

The single most important thing to understand about `celilo-mcp` is that **its
tool surface is not static — it mirrors the fleet, and grows as the fleet
grows.** celilo's own philosophy is "networks that grow with you" (README): you
start with one zone and unlock the rest as you add infrastructure. `celilo-mcp`
applies the same model to its tools. Walk Joe through it:

**Day 1 — install.** Joe installs celilo-mgr and `celilo-mcp`. On connect, the
MCP server asks the live server two questions: *"what commands do you have?"*
(fetches the server's command registry) and *"what's actually configured?"*
(services, capabilities, deployed modules). Joe has almost nothing yet, so the
surface is small: `machine_*`, `service_*`, `module_*`, `status`, `audit`. celilo
*knows* the Proxmox commands, but no Proxmox service is configured, so
`celilo_proxmox_*` stays **hidden**.

**Later — caddy + a web service.** Joe adds machines and deploys caddy + a web
service using the surfaced tools. As those modules land, their capabilities
register; auto-detect surfaces the now-relevant groups (DNS, web troubleshooting).
The surface grew — Joe toggled nothing.

**Later still — Joe adds Proxmox.** He deploys a Proxmox container-service. Now
the server *has* a Proxmox service configured.

**Next detect — Proxmox tools appear.** The MCP server re-runs auto-detect (next
session, or mid-session on refresh) → the Proxmox precondition is met →
`celilo_proxmox_*` **surfaces**, and the client is notified via MCP's
`notifications/tools/list_changed`. **Nothing was installed into the MCP server**
— a latent group got unlocked. The tools Joe has always mirror the fleet Joe has.

This growth has **two independent axes**, and the design must handle both:

| Axis | Joe's example | Mechanism |
|---|---|---|
| **Config growth** | Joe adds a Proxmox *service* | **auto-detect** unlocks the already-known group (D3) |
| **Version growth** | Joe `apt upgrade`s celilo to a version with a **brand-new command group** | the MCP **fetches the registry from the live server**, so new commands appear with zero MCP-server update (D3) |

The consequence — designed into D3 — is that the MCP server **fetches celilo's
command registry from the connected server at runtime** rather than compiling it
in. Whatever version celilo-mgr runs, the MCP mirrors it exactly. That is what
makes requirement 4 ("100% of the API, *always current*") literally true.

## The core idea

```
┌────────────┐   MCP (stdio)   ┌──────────────┐   celilo --remote (SSH/NDJSON)   ┌──────────────┐
│  Claude /  │◄───tools/──────►│  celilo-mcp  │◄────────per-principal, authz────►│  celilo-mgr  │
│ MCP client │   resources/    │  (adapter)   │         audited, interviewed     │ (production) │
└────────────┘   prompts       └──────┬───────┘                                  └──────────────┘
                                       │ imports TYPES + transport            fetches at runtime:
                                       ▼                                       • command registry (commands --json)
                     @celilo/core                                             • configured services / capabilities
                     protocol.ts · remote-client.ts · CommandDef types        • shipped inventory docs (resources)
```

`celilo-mcp` is a **thin adapter**. It invents almost no celilo knowledge; it
*projects* what already exists and is already kept current as part of "done":

- the server's **command registry** (fetched live) → the MCP **tool** surface;
- the **shipped inventory/glossary docs** → MCP **resources**;
- the server's **configured services/capabilities** (fetched live) → which tool
  groups are surfaced.

---

## Design Decisions

### D1 — Configuration: exactly two items

```jsonc
// celilo-mcp config (env or a small config file)
{
  "server": "celilo-mgr",   // host/IP, OR an ~/.ssh/config alias (requirement 1)
  "defaultUser": "peba"     // default landing user for the remote API (requirement 1)
}
```

These map directly onto the remote API dest: `celilo --remote
<defaultUser>@<server>`. **Only two settings.** Anything richer than a bare host —
a non-standard **port**, a specific **IdentityFile**, or a **ProxyJump** — is
expressed **once in `~/.ssh/config`** under a `Host <alias>` block, and
`server` just names that alias. SSH resolves the rest, exactly as it does for the
CLI. No third celilo-mcp setting is ever needed.

### D2 — Authentication: dual read-only / read-write principals

`celilo-mcp auth setup` (a first-run tool + CLI subcommand) enrolls **two**
principals, both landing on `celilo-api@<server>`, distinguished by key:

| Principal | Grant | Used for |
|---|---|---|
| **`celilo-mcp-ro`** | read-only verbs (`*:list`, `status`, `get`, `audit`, gather) | every **read** tool + resources + composite assessments |
| **`celilo-mcp-rw`** | `*` (full) | every **mutating** tool (deploy, config set, upgrade, remove) |

Setup flow (per principal):
1. `celilo api key new celilo-mcp-<ro|rw>` — client-side ed25519 keypair; the
   **private key never leaves the MCP host**.
2. Print the exact `celilo api grant <name> --key <pub> --can …` line the operator
   runs **once** on celilo-mgr (or via an already-privileged session) to authorize
   the principal. The MCP server **cannot self-authorize** — grants are minted
   server-side by an operator, exactly like SSH.
3. Store both private-key paths in config.

**Every tool is tagged read-only or mutating; reads route through the RO key,
mutations through the RW key.** Payoff:

- The RO path is **provably harmless** — the server's deny-by-default authz `126`s
  any write attempted on it — so the client-side classifier can let
  "answer questions / gather" flow freely without friction.
- Genuine mutations go through the RW key, where gating *should* happen.
- The audit log cleanly separates read vs write **by principal**.

This is defense in depth at near-zero cost: two keys, one tool tag.

### D3 — 100% API coverage: registry fetched live from the server

celilo's command registry (`COMMANDS`) already encodes every command,
subcommand, positional arg, and flag with descriptions — it's the source of truth
for tab-completion. Rather than **compile a copy into the MCP server** (which would
drift from the server's celilo version — see Joe's "version growth" axis), the MCP
server **fetches the registry from the connected server at runtime**:

1. A small new CLI command **`celilo commands --json`** serializes `COMMANDS` to
   JSON (trivial — the registry is already structured data). Added in Slice 2.
2. On connect, the MCP server calls it over the remote API, plus `audit --json` /
   status for the **configured services/capabilities/deployed modules**.
3. It **generates the tool surface** from the fetched registry, **filtered** by
   what's configured (auto-detect, below), grouped by top-level command
   (`celilo_module_*`, `celilo_service_*`, `celilo_proxmox_*`, …), with each tool's
   input schema built from the leaf's args/flags.
4. A generic **`celilo_run`** escape hatch (validated argv) guarantees reachability
   of anything not yet modelled specially — belt and suspenders on "100%".

`@celilo/core` (D8) provides the **`CommandDef`/`ArgDef`/`FlagDef` types** the MCP
uses to shape what it fetched; the tool **data** is live, never imported.

**Auto-detect groups (zero manual opt-in).** The surfaced groups are derived from
the server's actual state: no Proxmox service → no `celilo_proxmox_*`; no Digital
Ocean → no DO tools; no IdP provider → no idp tools. Joe never toggles anything.
An optional `groups` allow/deny list in config exists only as a rare override.
When the configured set changes (Joe adds Proxmox; a module is deployed/removed),
the MCP re-detects and emits **`notifications/tools/list_changed`** so a live
session updates without reconnecting.

**Coverage gate.** A test (mirroring `test-integration/completion/coverage.test.ts`)
asserts every registry leaf maps to a generated tool, so the surface can't
silently drift from the API.

### D4 — Transport: reuse `runRemoteClient`, don't reshell

The adapter calls **`runRemoteClient(dest, argv)`** from `@celilo/core`
(library-shaped, injectable transport). It gets the **structured** NDJSON
`result`/`progress`/`log`/`error` directly — ideal for returning typed data to the
LLM — and no dependence on which `celilo` binary is on PATH. (Shelling out to
`celilo --remote …` was rejected: text-scraping and version-drift-prone, the same
reasons we replaced the old screen-scrape API.) Tool results return the structured
`result` (success, exitCode) plus captured `log`/`progress` — the LLM reasons over
data, not terminal text.

### D5 — Knowledge = MCP resources + prompts (requirements 6, 7, 11)

The "it should understand …" requirements are **grounding context**, not tools —
MCP's first-class **resources** (documents) and **prompts** (guided workflows).
Serve the docs that **already exist and ship** in the `@celilo/cli` npm package
(`files[]`), versioned with the CLI so they never drift:

- `CELILO_SUBSYSTEMS.md` → how infra primitives work (IPAM, DNS, firewall,
  capabilities, secrets, packaging) — **how modules deploy** + the **capability
  system** (req 6, 7).
- `CELILO_CORE_MODULES.md` → every shipped module's provides/requires/role —
  **module interaction** + **namecheap/idp/proxmox understanding** (7, 11).
- `GLOSSARY.md` → terms of art (zones, the three `internal` senses, natIp).

Plus **live** resources gathered on demand: current module list, capability graph,
system config, recent events. **Prompts** (guided multi-step workflows):
`deploy-a-module`, `troubleshoot-failed-deploy`, `upgrade-npm-modules`,
`upgrade-apt-packages`, `assess-fleet-health`.

### D6 — Gather / troubleshoot: composite read tools over `audit --json`

A few **composite read-only** tools give the "quick assessment" primitive, built
on **`celilo audit --json`** (the `system audit` / doctor fleet-drift structured
output) as the backbone, falling back to individual gather commands only for what
audit doesn't cover:

- `celilo_assess_module <id>` → status + capability resolution (provides/requires
  satisfied?) + recent events/deploy log + health check, correlated into one
  structured verdict.
- `celilo_fleet_status` → all modules' states + systems + unresolved capabilities.

Per Rule 10.5 these stay **thin adapters** over an orchestrator; the correlation
logic lives in a testable service function, not the tool body. All route through
the **RO** principal.

### D7 — Upgrades (requirements 9, 10)

- **npm modules on the server (req 9)** → these ARE celilo commands: `module
  update` (registry sweep) + `module deploy <id>`. Covered by the registry-derived
  tools; the `upgrade-npm-modules` prompt sequences them in dependency order (RW).
- **apt packages on the server (req 10)** → a narrow **`celilo_apt_upgrade`** tool
  that runs the apt chain — `apt-get upgrade` of `celilo`/`celilo-bootstrap` +
  **migration-apply** (ISS-0100: the postinst doesn't auto-apply) — over SSH.
  - Routes through the **RW** principal only.
  - **Server-side prerequisite:** the landing account needs **scoped sudo** for
    exactly those apt/migration commands — a dedicated `sudoers.d` entry (e.g.
    `celilo-api ALL=(root) NOPASSWD: /usr/bin/apt-get update, /usr/bin/apt-get
    -y --only-upgrade install celilo celilo-bootstrap, <migrate cmd>`). This is a
    real, minimal privilege grant, spec'd as part of the tool — **not** general
    root. Provisioned alongside the `celilo-api` account (celilo-bootstrap postinst).

### D8 — Package layout, transport, and the `@celilo/core` lift

- **stdio MCP server**, launched locally next to the MCP client (Claude Code),
  reaching celilo-mgr over SSH. Matches the "laptop drives a remote prod box"
  model. (A hosted HTTP MCP is a later option; the tool/resource layer is
  transport-neutral.)
- New workspace package **`packages/mcp`** → `@celilo/mcp`, Bun + TypeScript,
  official `@modelcontextprotocol/sdk`. Bin: `celilo-mcp`.
- **`@celilo/core` (the lift).** `@celilo/cli` drags a heavy dep tree (Ink, React,
  drizzle, aws-sdk) that a lightweight MCP server must not install just to reach
  the transport. So lift the three small, self-contained modules into a new
  lightweight package **`@celilo/core`**:
  - `command-registry.ts` (`COMMANDS` + `CommandDef`/`ArgDef`/`FlagDef` types),
  - `protocol.ts` (NDJSON tagged union),
  - `remote-client.ts` (`resolveRemote`, `runRemoteClient`).
  `@celilo/cli` and `@celilo/mcp` both depend on `@celilo/core` — one source of
  truth, no heavy transitive deps, no whole-CLI version coupling. One-time
  refactor: move 3 files, update the CLI's imports.

---

## Future Work — modules declaring their own MCP tools (NOT v1)

**Out of scope for v1** — the registry + capabilities cover Joe entirely. Spec'd
here so the extension point is designed, not discovered later.

### Why

A module's **CLI verbs** are auto-surfaced via the registry. But a module also
exposes **capability functions** — tRPC methods other modules call through the
capability system (e.g. authentik's `create_oidc_client`, a registrar's DDNS
operations). These have **no CLI verb**, so the registry-derived surface can't
reach them. A module may also want to offer **higher-level, module-specific
operations** as first-class AI tools. The clean way to expose these is to let a
module **declare MCP tools in its manifest**, the same way it declares
capabilities — and have `celilo-mcp` surface them **when that module is deployed**,
consistent with the auto-detect model (D3).

### Manifest surface (proposed)

A new optional `mcp:` block in `manifest.yml`:

```yaml
# FUTURE — in a module's manifest.yml
mcp:
  tools:
    - name: create_oidc_client            # namespaced by module id at surface time
      description: Register an OIDC client in this IdP for a consuming service
      access: write                       # read | write → routes via RO/RW principal (D2)
      input:                              # JSON Schema (modules already use JSON Schema)
        type: object
        properties:
          service_name: { type: string }
          redirect_uris:
            type: array
            items: { type: string }
        required: [service_name, redirect_uris]
      invoke:
        capability: idp.create_oidc_client  # proxied via celilo's capability-function bus

    - name: list_registrations
      description: List DDNS hostnames this registrar currently asserts
      access: read                          # → RO principal
      invoke:
        command: "module status $module_id --json"   # CLI-binding form
```

### Semantics

- **Two invoke bindings.**
  - `command: "<argv template>"` — the tool runs a celilo command over the remote
    API (template vars like `$module_id`, plus the tool's typed `input`). For
    composing/aliasing existing verbs.
  - `capability: <cap>.<fn>` — the tool calls a **capability function**. celilo
    already proxies capability functions (`/api/functions/<capability>/*`); this
    binding requires a remote-invocable surface for them — a **prerequisite**:
    a `celilo capability call <cap> <fn> --json <args>` verb (does not exist yet;
    file/track when this work starts).
- **Access tag → principal.** `access: read|write` selects the RO or RW key (D2).
  A module-declared *write* tool still needs an RW grant; deny-by-default holds.
- **Auto-detect + `tools/list_changed`.** A module's declared tools surface only
  while that module is deployed; deploy/remove fires `tools/list_changed` (D3).
- **Namespacing.** Surfaced as `celilo_<module-id>_<tool-name>` to avoid
  collisions across modules.
- **Validation.** The manifest schema validates the `mcp:` block at `module
  import`; malformed tool decls fail import (fail-fast, Rule 4.x), never silently
  drop.
- **Versioned + live.** The decl travels with the (versioned) manifest and is
  fetched live like the registry (D3) → always current, no MCP-server update.
- **Trust boundary.** Importing a module already runs its hooks and ships its code,
  so a module contributing MCP tools adds no new trust surface beyond "the operator
  imported this module." Tools still execute only within the operator's granted
  RO/RW scope.

### Open questions to resolve when this is built

1. Exact `command` template grammar (which vars; escaping via the existing
   `shellEscape` boundary).
2. The `celilo capability call` remote surface (prerequisite for `capability`
   bindings) — shape, auth, structured result.
3. Whether a declared tool may compose multiple steps (lean: single-invoke; use a
   **prompt** for composition).
4. Whether declared tools may be read-gated to the RO principal even when they call
   a capability function that *could* mutate (validation of the `access` claim).

---

## Implementation Plan (thin vertical slices)

**Slice 0 — `@celilo/core` lift.** Move `command-registry.ts`, `protocol.ts`,
`remote-client.ts` into `packages/core` (`@celilo/core`); repoint `@celilo/cli`
imports; green tsc/biome/tests. (Prereq for everything.)

**Slice 1 — Config + auth + connectivity.** `@celilo/mcp` skeleton; two-item
config; `celilo-mcp auth setup` (enrolls RO + RW keys, prints grant lines); one
tool `celilo_status` proving the SSH/NDJSON round trip via `runRemoteClient`.

**Slice 2 — Registry fetched live + tool surface (the 100%).** Add `celilo
commands --json`; MCP fetches it + configured services; generates grouped tools +
generic `celilo_run`; read/write tagging → RO/RW routing; auto-detect gating +
`tools/list_changed`; coverage test.

**Slice 3 — Resources + prompts (grounding).** Serve shipped inventory/glossary
docs + live gather resources; the guided prompts (D5).

**Slice 4 — Composite troubleshooting.** `celilo_assess_module`,
`celilo_fleet_status` over `audit --json` + a testable orchestrator (D6).

**Slice 5 — Upgrade flows.** npm-module upgrade sequencing; `celilo_apt_upgrade`
(RW) + the scoped `sudoers.d` grant in celilo-bootstrap postinst (D7).

## Testing Strategy

- **Coverage gate:** fetched registry leaf → MCP tool (mirrors
  `completion/coverage.test.ts`). Fails CI if the surface drifts from the API.
- **Adapter unit tests:** injected transport (the seam `remote-client.test.ts`
  already uses) → no real SSH for tool-shape/round-trip tests.
- **RO/RW routing tests:** read tool → RO key, write tool → RW key; a write on the
  RO path is denied `126`.
- **Auto-detect tests:** group hidden without its service, surfaced with it;
  `tools/list_changed` emitted on change.
- **Composite-tool tests:** orchestrator functions tested directly (no MCP).
- **One live e2e (cele2e, optional):** MCP → `runRemoteClient` → api-serve on the
  provisioned box: one read (RO) + one denied write (RO) + one allowed write (RW),
  asserting authz still gates.

## Critical Files (new / referenced)

**New:**
- `packages/core/` (`@celilo/core`) — lifted `command-registry.ts`, `protocol.ts`,
  `remote-client.ts` + types.
- `packages/mcp/` (`@celilo/mcp`) — `src/server.ts`, `src/config.ts`,
  `src/auth.ts` (dual-principal enrollment), `src/registry-fetch.ts`,
  `src/tools-from-registry.ts` (+ RO/RW routing, auto-detect),
  `src/resources.ts`, `src/prompts.ts`, `src/composite/*`, `bin/celilo-mcp`, tests.
- `apps/celilo/src/cli/commands/commands-json.ts` — `celilo commands --json`.

**Reused (no new celilo knowledge invented):**
- `command-registry.ts` (via `@celilo/core`) — `COMMANDS` (the 100% surface).
- `remote-client.ts` (via `@celilo/core`) — `resolveRemote`, `runRemoteClient`.
- `protocol.ts` (via `@celilo/core`) — structured NDJSON result/progress/log.
- `apps/celilo/src/services/api-access.ts` — grant/enrollment.
- `apps/celilo/CELILO_SUBSYSTEMS.md`, `CELILO_CORE_MODULES.md`, `GLOSSARY.md` —
  resources (already shipped in `files[]`).
- celilo-bootstrap postinst — extended with the D7 scoped `sudoers.d` grant.
