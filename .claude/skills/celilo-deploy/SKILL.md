---
name: celilo-deploy
description: Drive a celilo module deploy / update / system update from THE celilo server with great UX — know the full CLI (never reinvent what celilo already does), verify the server, place the module right, and narrate clean numbered progress with time estimates (never raw SSH, never internal jargon). Use when the user wants to deploy/redeploy/update a module or the system, or operate celilo at all. Trigger phrases: "deploy <module>", "redeploy <module>", "module update", "system update", "/celilo-deploy", "ship <module> to the fleet".
user-invocable: true
allowed-tools:
  - Bash
  - Read
  - AskUserQuestion
---

# /celilo-deploy — operate celilo from the celilo server, professionally

Drives a real celilo operation **on the celilo server** and narrates it the way an
operator wants to watch it: clean numbered steps, time estimates, domain-level
play-by-play, live ansible progress — no SSH plumbing, no internal jargon, no
hangs.

## KNOW THE CLI — don't reinvent what celilo already does (read first)

**Before you propose to build, fix, patch, or work around ANYTHING, consult
`CLI_REFERENCE.md` in this skill directory.** celilo is feature-rich; the single
biggest failure mode is spending time designing a feature it already has. If
you're about to say *"celilo can't X"* or *"we should add Y"* — stop and find it
in the reference. (Real examples this cost us: proposing an `ipam reserve` CLI
that already exists as `ipam ip exclude`; "fixing" capability secrets that already
resolve via `secret_ref`; missing that DHCP exclusions were already configured.)
When the operator asks for something, your first move is *"which existing command
does this?"* — not *"how would I build it?"*

`CLI_REFERENCE.md` has the full command tree + a "common problems → command" table.
Skim it at the start of any celilo task.

---

## §0 — THE CELILO SERVER (single source of truth, every run)

One machine is the celilo server. **Every** celilo command runs there. **Never ask
which machine. Never use the local `./celilo`. Never silently fall back.**

The server's coordinates are **not** in this file — they're personal and live in
`.claude/celilo-target.json` (git-ignored), written by `celilo-setup.ts`. Read it
at the start of every run:

```
target = JSON.parse(.claude/celilo-target.json)
  → target.alias        the SSH alias to reach the server (e.g. "celilo-prod")
  → target.vpn.required  whether a VPN must be up first (see §0.2)
```

Then **every** command is `ssh <target.alias> 'sudo -u celilo celilo …'` — the alias
resolves to the real host (over WireGuard if applicable) via the operator's
`~/.ssh/config`. celilo's state is in `/var/celilo`, owned by the `celilo` user, so
every celilo command AND every deploy-log read (`/var/celilo/*.log`) runs as
`sudo -u celilo` on that box.

> **`celilo --remote` (the SSH API).** For scripted / one-off commands you can
> also drive the server with `celilo --remote celilo-api@<host> <command>` — a
> typed API with per-operation authz and no root shell (grant a principal first
> with `celilo api grant`; see `openspec/changes/replace-ssh-cli-api/proposal.md`). This skill still uses
> `ssh <alias> 'sudo -u celilo celilo …'` because guided deploys need the
> interview responder + deploy-log reads that `--remote` doesn't cover yet
> (config/secret/ensure/aspect interview families). Prefer `--remote` for
> read-only / one-off commands; use this skill for deploys.

> If `.claude/celilo-target.json` is missing, the operator hasn't run setup yet —
> stop and point them at §0.1. Never guess a host or fall back to the local CLI.

---

## §0.1 — ONE-TIME SETUP: point the skill at your server

Reaching the server needs three personal artifacts (an SSH alias, a runtime
pointer, and an allow rule). **Don't hand-edit them** — one script writes all three:

```
bun .claude/skills/celilo-setup.ts --ip <management-server-ip>
# add --wireguard --wg-name <tunnel> if the box is only reachable over a VPN
```

It writes `~/.ssh/config` (the only place the IP lives), `.claude/celilo-target.json`
(what §0 reads), and the `Bash(ssh <alias>:*)` rule in `.claude/settings.local.json`
(personal + git-ignored). Re-runnable; `--dry-run` to preview; `--help` for options.

One genuine caveat: that allow rule auto-approves every command on the alias,
mutating ones included. For a skill whose whole job is running deploys that breadth
is defensible — but it's why the operator runs setup and signs off on it, not Claude.
Nothing in the tracked skill files names or routes to your box.

---

## §0.2 — IF A VPN IS REQUIRED (target.vpn.required === true)

When `target.vpn` says a VPN is required, the alias only resolves once that tunnel
is up. Before the first SSH in a run, check reachability —
`ssh -o ConnectTimeout=5 <alias> true`. If it fails, the VPN is almost certainly
down: surface it plainly and tell the operator to bring it up (offer the
`! <target.vpn.up>` one-liner if recorded), then retry. **Never** improvise another
box or auto-run a sudo VPN bring-up — bringing the tunnel up is the operator's call.


## Updating the celilo management system itself (celilo-mgr is APT-managed)

**celilo-mgr's `celilo` is installed and upgraded via APT — NOT npm, NOT a global
`bun add`, NOT a re-run of install.sh.** Do not assume otherwise: the
`/var/celilo/node_modules/@celilo/*` dirs you'll see were laid down by the .deb's
postinst, not by an npm install. Confirm the truth with **`apt-cache policy celilo`**
(shows the installed version and the source `https://apt.celilo.computer stable main`).

How it fits together (openspec/specs/apt-package-install/spec.md):
- The `celilo` **.deb is a thin wrapper pinned to one `@celilo/cli` version** — at
  install time it `bun install @celilo/cli@<version>` into `/var/celilo` (mise-pinned
  bun). **The .deb version == the `@celilo/cli` version.** npm is the source of
  truth; the .deb just pins + installs it.
- The apt repo at **apt.celilo.computer** *is* the **`celilo-apt-repo` module**
  (reprepro + a Bun HTTP server exposing the `apt_publish` capability; GPG-signed
  Release).

To roll a new celilo version onto celilo-mgr (the full chain — npm alone is NOT
enough; celilo-mgr won't see it until the .deb ships):
1. **Publish `@celilo/cli@<v>` to npm** — `bun run publish` (see CLAUDE.md Publishing
   Protocol; alpha during iteration). Note: `@celilo/e2e` 413s the publish (ISS-0047,
   0.20 GB) — the cli still goes up first, but the run aborts before the *module*
   publishes.
2. **Build the .deb** for `<v>` — `bun run build:deb` (per modules/celilo-apt-repo
   README) → `celilo_<v>_arm64.deb`.
3. **Publish the .deb** via celilo-apt-repo's `apt_publish` capability (authenticated
   HTTPS upload to `https://apt.celilo.computer/-/publish` → `reprepro
   processincoming` → re-signs Release). Intended automated path: build-bus → forgejo
   "build published" webhook → `apt_publish` (design D8).
4. **On celilo-mgr:** `sudo apt update && sudo apt install celilo=<v>` (or
   `sudo apt upgrade celilo` for latest) — the canonical upgrade path.

⚠️ The exact `build:deb` + manual `apt_publish` invocations weren't fully exercised
yet — confirm them against `modules/celilo-apt-repo/` + `openspec/specs/apt-package-install/spec.md`
before running, and prefer the build-bus automation once wired. But the SHAPE is
fixed: **publish npm → build .deb → apt_publish to apt.celilo.computer → apt
install/upgrade on celilo-mgr.** NEVER try to `bun add` / npm-install celilo onto
celilo-mgr directly.

Refs: openspec/specs/apt-package-install/spec.md, modules/celilo-apt-repo/, apps/celilo/designs/OS_PACKAGE_DISTRIBUTION.md.

---

## What celilo is (the model)

- **Module** — a deployable unit (manifest + terraform + ansible). **Capability** —
  a typed provider→consumer contract (`dns_internal`, `public_web`, `idp`,
  `firewall`, `dns_registrar`), resolved at read time from the provider's own
  config/secrets. **Zone** — `dmz`/`app`/`secure`/`internal`. **System** — a
  container_service LXC (Proxmox, via terraform) or a machine (ansible-only).
- **Deploy pipeline:** generate → terraform CREATE/UPDATE (the ISS-0055 guard
  refuses destructive REPLACE) → SSH wait (fleet key) → ansible install → capability
  wiring (caddy/DNS/OIDC/firewall).
- **Placement & IPs:** for a NEW module, node = the service's `default_target_node`;
  IP = IPAM first-free in `network.<zone>.subnet` minus exclusions. (See CLI_REFERENCE
  for how to influence both — they're operator-settable, not things to hand-edit.)
- **Placement is sticky on redeploy (ISS-0090):** `default_target_node` governs only
  *new* placement. Re-deploying an existing container reads its node from the module's
  terraform state (celilo's record of where it actually lives) and keeps it there —
  changing the service default does NOT relocate running systems. So a redeploy after
  a default change plans a clean in-place UPDATE on the original node, not a
  destructive REPLACE. Relocating a module to a different node is a *deliberate*
  operation (a future `module migrate <id> --to <node>`, which does the Proxmox
  migration + reconciles state), never a side-effect of the default drifting. Also
  (ISS-0089) `ssh_public_keys` is in the LXC `ignore_changes`, so rotating the fleet
  key no longer forces a REPLACE on older deployments.
- **Interview:** a deploy needing input emits `*.required.*` on the event bus and
  waits forever — hence the responder.
- **Out-of-band = drift.** Anything done outside celilo (raw `pct`, editing a
  container's files) desyncs celilo from reality. Keep everything celilo-native.

---

## Presentation contract (this is half the point — `notes.md`)

1. **Professional, not "chewing gum and baling wire."** The operator should read
   *what's happening to the fleet*, never your shell plumbing. Keep each command a
   single clean invocation — **no inline `c(){…}` shell-function batches, no
   deep-nested-quote monsters, no `echo "=== … ==="` banners, no multi-line
   heredocs.** If several celilo calls are needed, prefer separate clean commands
   over one ugly mega-command. The tool view should look deliberate.
2. **Never put SSH/`sudo -u celilo`/heredoc plumbing in your prose.** Say
   "Importing technitium on celilo-mgr…", not the command.
3. **Numbered steps with totals + time estimates.** Announce each phase as
   **`[2/7] Provisioning the LXC… (~30s)`** — current step, total steps, and a
   rough duration so the operator knows what to expect.
4. **No internal jargon.** Never say "watcher armed", "watch tick", "re-arming",
   "marker". Those are *your* mechanism. To the operator: *"Installing Technitium —
   I'll update you as it goes (~3–4 min)."* Then post real progress.
5. **Keep the terraform play-by-play** (operator likes it): resolved node + IP +
   sizes + zone; the plan ("1 to add, 0 to change, 0 to destroy"); apply success;
   fleet observations ("reached the new LXC on the first try — fleet key injected
   at create").
6. **Stream ansible per task.** celilo logs `▶ <play>` / `  • <role> : <task>`;
   surface the latest task in plain words ("Installing Technitium DNS Server"), not
   "installing… a few minutes."

---

## Dispatch
bare id → `module deploy <id>`; `module deploy/update <…>` verbatim (update takes
paths — bare id → `modules/<id>`); `system update [flags]`; empty → ask *what*
(never *where*). State the inferred operation up front.

---

## The flow — 7 steps (announce each as `[n/7] … (~time)`)

**[1/7] Verify the server (~5s).** Confirm celilo-mgr responds AND resolves the
internet (a dead resolver wedges `terraform init`):
`sudo -u celilo celilo module list >/dev/null && getent hosts registry.terraform.io >/dev/null`.
If celilo doesn't answer or DNS fails, stop and say so plainly — don't improvise
another box.

**[2/7] Pull the module fresh (~10s).** `module import <id>` from the registry
(`--accept-aspects` for modules with a base-module aspect). If the registry is
unreachable (internal DNS down → can't hairpin to `celilo.computer`), import the
on-disk source and **say so**.

**[3/7] Place + configure + preflight (~20s).** Confirm the node and tell the
operator where it'll land — a NEW module lands on the service `default_target_node`;
a REDEPLOY stays on the node it's already on (read from terraform state, ISS-0090),
so don't be alarmed if a redeploy's node differs from the current default. Set fleet
config
(`module config set`; let preflight name what's actually required — don't fight
"invalid key"). Generate secrets server-side, never printed
(`module secret set <id> <key> "$(openssl rand …)"`; retrievable via
`module secret get <id> <key>`). Then `module deploy <id> --preflight` — don't proceed until
it passes.

**[4/7] Attach the responder (instant).** Always, even when config looks complete —
it catches surprises. `events respond --values <file> --max-duration 20m` (a
`{config,secrets,ensures}` map). For an `aspect.required`, approve with
`events reply <id> true`. A hang is a bug, not a state.

**[5/7] Deploy — ONE foreground streaming command (~4–5 min total).** With the
responder attached (step 4), run `celilo module deploy <id>` in the **foreground**
so celilo's own progress streams straight through — terraform plan/apply, then the
ansible tasks, then capability wiring. **No detached-fire, no poll loop, no
temp-file reads** — that orchestration is what produced the "sausage." (Only fall
back to detached + a single bounded log-grep if the deploy genuinely must outlive
your turn.) Watch the stream: a clean CREATE is "1 to add"; a destructive REPLACE
is refused by the guard — stop and report if you see one.

**[6/7] Read the stream (don't narrate plumbing).** The foreground output already
shows the terraform play-by-play and the live ansible tasks. Relay the meaningful
beats in plain language (LXC up at its IP; "Installing Technitium…"; zones/records
registered). If a task stalls (esp. apt/install), diagnose at the fleet level
(LXC DNS/internet, debconf). The responder answers interview questions; surface any
it can't.

**[7/7] Verify + report (~30s).** Read the structured result
(`events tail` → `deploy.completed.<id>` / `deploy.failed.<id>`); confirm service
up + wiring done + `module status <id>` VERIFIED (for a DNS provider, that it's
actually answering). End with plain user-facing text: succeeded/failed, module,
node, IP, duration, next step.

(To abort a run: cancelling needs root — the celilo user can't kill its own
root-escalated deploy and there's no `celilo deploy cancel` yet (ISS-0068). Say so;
don't pretend otherwise.)

---

## Hard rules
- **Consult CLI_REFERENCE.md before building/fixing anything** — celilo probably
  already does it.
- One server (§0): verify it (incl. DNS) first; never ask where; never local
  `./celilo`; never silent fallback.
- Every celilo command + log read uses `sudo -u celilo` on the server.
- Professional output: clean single-purpose commands; no plumbing/jargon in prose;
  numbered `[n/N]` steps with time estimates; you stream progress (never hand over a
  `tail -f`).
- Re-import fresh (`--accept-aspects`; local-source fallback when registry
  unreachable, and say so). Confirm node before deploying. Secrets server-side,
  never printed.
- Always attach the `events respond` responder; answer unmapped questions; a hang
  is a bug.
- Always finish with plain pass/fail + next step. LIVE fleet — no e2e teardown, no
  rebuild step.
