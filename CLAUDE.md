---
name: what-would-peter-say
description: Apply psbanka's TypeScript engineering standards when writing or reviewing
  code. Use when generating TypeScript code, reviewing existing TypeScript code, or preparing
  code for PR submission.
---

# psbanka Engineering Standards (TypeScript)

These standards are adapted from psbanka's code review patterns and represent
general TypeScript engineering principles for building maintainable systems.

## How to Use

**When generating code:** Follow all rules as constraints. Write code that would
pass review without change requests.

**When reviewing code:** Flag violations with rule number and concrete fix:

> **[Rule N.M]**: [description]. Fix: [concrete suggestion].

## Testing Methodology - Isolated Test Instances

**CRITICAL: Never test on the user's live Celilo instance.**

The user's Celilo CLI (`./celilo`) is configured for their personal use and contains live data. **Always use an isolated test instance** with known state.

### Setting Up Test Environment

**Use test database environment variable:**
```bash
# Set test database path BEFORE running any celilo commands
export CELILO_DB_PATH="/tmp/test-celilo.db"

# OR wrap in a script:
CELILO_DB_PATH="/tmp/test-celilo.db" bun run src/cli/index.ts ...
```

**Initialize test database with known state:**

Note: Interactive commands (`service add`, `module config`) cannot read from stdin/heredoc. For those commands, use integration tests or document the manual steps for the user.

```bash
# From apps/celilo directory
export CELILO_DB_PATH="/tmp/test-celilo-$(date +%s).db"

# Initialize with defaults
bun run src/cli/index.ts system init --accept-defaults

# Non-interactive commands work fine:
bun run src/cli/index.ts module import ../../modules/caddy
bun run src/cli/index.ts module list

# For validation without deployment:
# - Run unit tests: bun test
# - Run integration tests: bun run test:integration
# - Check template syntax: module import should succeed
# - Inspect generated templates (after module generate)
```

**Why this matters:**
- User's CLI has unknown state (existing modules, configs, allocations)
- Tests should be repeatable with predictable outcomes
- Changes you make during testing shouldn't affect user's data
- You can't verify success without knowing the starting state

**Integration tests already follow this pattern:**
- `setupIntegrationTest()` creates isolated database
- Each test runs in clean environment
- Tests clean up after themselves

**Apply the same principle to manual testing.**

## Validation Infrastructure - Zero Tolerance Policy

**CRITICAL: All validation must pass. No exceptions. No "existing errors" excuses.**

This project maintains three validation gates that MUST be green at all times.
Run them from the **repo root** — every one of them covers the WHOLE repo, not
just the app you happen to be in (celilo#582: they used to cover two app
directories, and `packages/*` + `modules/*/scripts` drifted for months unseen):
1. **Tests** - `bun test` must show 100% pass rate
2. **Linting** - `bunx biome check .` must report zero errors
3. **Type checking** - `bun run check:typecheck` (every project with a
   tsconfig) and `bun run check:modules` (every `modules/<id>/scripts`) must
   both report zero errors

### Non-Negotiable Standards

❌ **NEVER say:** "Good news! There are no *new* failures"
❌ **NEVER say:** "These are pre-existing errors"
❌ **NEVER say:** "The errors aren't related to my changes"
❌ **NEVER distinguish** between "new" and "existing" errors

✅ **ALWAYS say:** "I found N errors"
✅ **ALWAYS say:** "I'm ready to begin fixing them now"
✅ **ALWAYS take** 100% responsibility for ALL errors found

### Working Principle

When ANY validation check fails:
1. **STOP** - Do not proceed with other work
2. **REPORT** - State the total error count without qualification
3. **FIX** - Address every single error before moving forward
4. **VERIFY** - Re-run validation to confirm zero errors

There are no "acceptable failures." An error is an error. If validation infrastructure reports a problem, that problem blocks all forward progress until resolved.

### Rationale

Distinguishing between "new" and "existing" errors creates a culture where errors accumulate. Each developer thinks "I didn't create these, so they're not my problem." This is toxic to codebase health. Instead, we treat the validation suite as the single source of truth: if it reports errors, we fix them. Period.

The only time to mention error origins is when asking the user "Should I fix these N errors now?" - but never as a justification for moving forward without fixing them.

### Local gates vs CI (proper procedure)

Every PR runs the full validation suite in CI (the Forgejo `ci.yml` validate
workflow: biome + tsc + the full `bun test`). So **you do not need to block
locally on the full `bun test` suite before opening a PR** — it's several
minutes and CI re-runs it anyway.

**Before opening a PR, run locally (fast):** `bunx biome check .` + `bun run
check:typecheck` (the pre-commit hook already runs these) and the test files
**directly affected** by your change. Then push and let CI run the full pass.

**This does NOT relax zero-tolerance.** A red CI is a blocker (Rule 7.4 / 9.4):
watch the PR's CI and fix every failure before merge — never merge red, never
wave a failure off as "unrelated."

**Judgment — run the affected suites locally FIRST** when a change touches broad
or shared code that can shift many outputs: the template/Ansible **generator**,
the **deploy pipeline**, capability/manifest schemas, or anything that can
change **golden files** (`apps/celilo/test-fixtures/golden/`; regenerate with
`UPDATE_GOLDEN=true bun test test-integration/golden/comparison.test.ts`).
Catching those locally saves a red-CI round-trip — e.g. an ISS-0090 generator
change that dropped a field from the generated host_vars only surfaced in the
golden comparison, not in the directly-edited unit tests.

## Project Context

**Celilo** is a home lab orchestration system built with TypeScript, tRPC, and Bun.

**Before writing code:**
- Read [GLOSSARY.md](./GLOSSARY.md) for project terminology (module, capability, etc.)
- Read [CELILO_SUBSYSTEMS.md](./apps/celilo/CELILO_SUBSYSTEMS.md) — map of
  infrastructure primitives celilo ALREADY implements, with entry-point files.
- Read [CELILO_CORE_MODULES.md](./apps/celilo/CELILO_CORE_MODULES.md) — the
  production modules celilo ships in `modules/` (what each provides/requires, its
  role in the fleet).
- Review the specs and change proposals in [openspec/](./openspec/) for architecture decisions:
  - [openspec/specs/](./openspec/specs/) - Current capability specs (the source of truth)
  - [openspec/changes/](./openspec/changes/) - In-flight change proposals (future/unshipped work)
  - [openspec/specs/module-lifecycle/spec.md](./openspec/specs/module-lifecycle/spec.md) - Core module system
  - [openspec/specs/security-model/spec.md](./openspec/specs/security-model/spec.md) - Security architecture
  - [openspec/changes/web-ui-frontend/proposal.md](./openspec/changes/web-ui-frontend/proposal.md) - Frontend architecture (planned)

**⚠️ Assume celilo already has the primitive.** celilo already provides the common
infrastructure primitives — IP/VMID allocation (IPAM), secrets/vault, DNS
(internal + registrar), firewall, cross-module data (capabilities), packaging,
and event scheduling. Before proposing to *build* one — or asking the operator
how to do it — grep [CELILO_SUBSYSTEMS.md](./apps/celilo/CELILO_SUBSYSTEMS.md)
and the codebase, and cite what you found. Only raise a question if the search is
genuinely empty, or the real choice is between existing mechanisms.

**Keep the inventories current (part of "done").** These two docs live at
`apps/celilo/CELILO_SUBSYSTEMS.md` and `apps/celilo/CELILO_CORE_MODULES.md` (single
canonical copies — they ship inside the `@celilo/cli` npm package via `files[]`, so
do NOT create a second copy elsewhere). Whenever you add or change a core-system
subsystem/primitive (a new capability, a new entry-point, a moved file) update
`CELILO_SUBSYSTEMS.md`; whenever you add/remove/repurpose a module in `modules/` or
change its `provides`/`requires` update `CELILO_CORE_MODULES.md`. A feature isn't
done until the relevant inventory reflects it.

**Tech stack:**
- Backend: TypeScript + Bun + tRPC + SQLite + Drizzle ORM
- CLI/TUI: Ink (React 19) terminal UI in `src/cli/tui/` — there is NO web frontend yet.
  (A React/Vite/Tailwind web UI is planned — see openspec/changes/web-ui-frontend/proposal.md — but not built.)
- IaC: Terraform (HCL) + Ansible (YAML)
- Tools: Biome (formatting/linting), `bun test` (testing)

**Running the CLI:**
- Use the wrapper script: `./celilo <command>` (works from any directory)
- Or from `apps/celilo/`: `bun run src/cli/index.ts <command>`
- Entry point: `apps/celilo/src/cli/index.ts`

**⚠️ CRITICAL: Module Script Imports**

**Modules must NOT import anything from Celilo backend.** Module scripts are copied to a data directory during deployment, breaking all relative path imports. Instead:

- **Types** (`HookContext`, `WebRoute`, etc.): Import from `@celilo/capabilities`
- **Capability implementations** (`createPublicWeb`): Live in `@celilo/capabilities`, not in module scripts
- **Backend functionality** (DB access, etc.): Injected by the framework via factory arguments, never imported directly
- **npm packages** (`node:child_process`, `drizzle-orm`, etc.): Import normally — these resolve from `node_modules`

```typescript
// ✅ CORRECT
import type { HookContext } from '@celilo/capabilities';

// ❌ WRONG — breaks when module is deployed
import type { HookContext } from '../../../backend/src/hooks/types';
```

**⚠️ Terminology: `machine` vs `system`**

Within celilo, **`machine`** has a specific narrower meaning: an
entry in the *machine pool* — an operator-pre-provisioned VPS, Pi,
or bare-metal box added via `celilo machine add`. It does NOT
include LXCs or VMs that celilo itself provisioned via a
container_service (Proxmox, DigitalOcean) — those are
container_service instances, not machines.

When you need a word that covers BOTH machines and container_service
instances ("any thing that hosts a module deployment"), use
**`system`**. So:

- `celilo machine add <ip>` — adds a machine to the machine pool.
- "a base-module aspect runs on every **system** in zone X" — covers
  machines AND containers.
- "the **machine** earmarked for forgejo" — specifically the machine
  pool entry.

In design docs and prose, default to `system` when discussing
general fleet behavior. Reserve `machine` for the narrower
celilo-specific meaning. Don't write "every machine in the zone"
when you mean "every system" — that incorrectly excludes the LXCs.

**⚠️ Terms of art — overloaded words (name the sense, never guess)**

celilo reuses ordinary words for narrow concepts, and one word —
`internal` — means three unrelated things. Misusing them produces
plausible-but-wrong specs and code. Full definitions in
[GLOSSARY.md](./GLOSSARY.md); the traps:

- **`internal` is overloaded THREE ways — always say which:**
  1. **the `internal` placement zone** — a semi-trusted network behind
     the firewall (NAT outbound, port-forward inbound), shielded from
     the uncontrolled `outside` internet. It MAY host the internal DNS
     resolver and/or celilo-mgmt (co-locating mgmt here is valid but not
     the most secure topology) — but those don't *define* it; the
     firewall posture does. `dmz`/`app`/`secure` are the *firewall-
     segmented* zones a firewall module adds; `secure-mgmt` is celilo's
     own control plane (the management server and management-plane
     modules), outside the data-plane tier chain and reaching every tier
     by trust; `external` (cloud/VPS) is the sixth `NetworkZone`,
     deployable only once a VPS service (e.g. Digital
     Ocean) is configured. (Older docs say "Home" for `internal`; prefer
     `internal` — "home" wrongly implies a residence, but the same
     topology applies to a business or any environment.)
  2. **a split-horizon "internal zone"** — the internal DNS *view* of
     a domain (e.g. the resolver's answers for `celilo.computer`),
     nothing to do with placement.
  3. **loose "internal" / "private"** — anything behind the firewall.
     Avoid this sense in normative text; say which zone you mean.

- **`zone`** = a celilo placement/security zone (`internal`/`dmz`/`app`/
  `secure`/`secure-mgmt`/`external`) — NOT a DNS zone and NOT a VLAN per
  se. The canonical list is `NETWORK_ZONES` in
  `apps/celilo/src/db/schema.ts`; check it rather than trusting a prose
  copy — this one was missing `secure-mgmt` until 2026-07-30.

- **`natIp`** = the firewall's LAN-side DNAT ingress address, the role
  by which internal/home devices reach a service that lives in a
  segmented zone. Contrast a **zone-side IP** = a service's own
  container address inside its zone (e.g. caddy's address in `dmz`),
  which unmanaged LAN devices can't route to directly.

**Two rules for writing about the network model:**
1. When you write `internal`, name which of the three senses.
2. **Never pin a literal address to a zone role.** Subnets are
   operator config; a literal in a spec/test/doc (`10.0.10.10`,
   `192.168.x`, even "10-net") reads as canonical and leaks into tests
   and prod. Use roles — `internal`/`dmz`/`natIp`/"zone-side IP".

**⚠️ CRITICAL: CLI User-Facing Identifiers**

**Users should NEVER see or use UUIDs.** All CLI commands must use human-readable names:

**Machine commands:**
- Use `hostname` (e.g., "iot", "dns-ext", "homebridge")
- ❌ NEVER show machine UUID in output
- ✅ Show hostname, IP, hardware specs

**Service commands:**
- Use `name` (e.g., "Proxmox Home Lab", "Digital Ocean VPS")
- ❌ NEVER show service UUID in output
- ✅ Show name, provider, zones

**Module commands:**
- Use `module ID` (e.g., "homebridge", "dns-external") - these are already human-readable kebab-case names
- ✅ Module IDs are designed to be user-facing

**Examples:**
```bash
# ✅ CORRECT
celilo machine remove iot
celilo machine status homebridge
celilo service remove "Proxmox Home Lab"
celilo module remove dns-external

# ❌ WRONG
celilo machine remove f473fcaa-2322-4724-b8fd-7f490e6ae5ed
celilo service remove a5d0d0b9-04c3-4ea5-9329-027f1f19324f
```

**Implementation:**
- Commands accept names as arguments
- Look up by name: `getMachineByHostname()`, `getContainerServiceByName()`
- Use internal ID only for database operations
- Output shows names, not IDs

**⚠️ CRITICAL: CLI Interactive Prompts**

**NO new direct CLI prompts — raise an event-bus interview question instead.**

Any *new* interactive decision (confirmation, choice, a missing required value)
MUST be raised as an **event-bus interview question**, answered by the
**interview responder** — NEVER a direct stdin / CLI prompt. Direct prompts
(`promptText` / clack and friends) can't be answered headlessly (CI, cron, the
registry-poll CD, a remote responder), force an operator to sit at the TTY, and
bypass the dispatcher. The interview makes the same decision answerable by
whatever responder is attached — an interactive operator, `celilo events reply
<id> …`, or an automated policy — and behaves identically interactive or headless.

- ✅ Right: raise an interview question on the bus; a CLI flag, when given, always
  wins (`--allow-reboot`, `--skip-backup`, `--yes`); fall back to the interview
  when interactive and no flag was passed.
- ❌ Wrong: add a new `promptText(...)` / direct stdin read in any command or hook.

The `promptText` / `placeholder` guidance below is **legacy** — it governs the
*existing* direct prompts, not new ones. New work uses the interview.

---

**Default values MUST be visible to users.** When using `promptText()` with a `defaultValue`, ALWAYS add an identical `placeholder`.

**Why:** Users cannot see default values otherwise. They don't know:
1. That they can just press Enter
2. What value will be used if they press Enter

**Rule:** `defaultValue` → MUST have matching `placeholder`

```typescript
// ❌ WRONG - user can't see the default
sshUser = await promptText({
  message: 'SSH username:',
  defaultValue: 'root',  // Hidden from user!
  validate: validateRequired('SSH username'),
});

// ✅ CORRECT - user sees the default
sshUser = await promptText({
  message: 'SSH username:',
  defaultValue: 'root',
  placeholder: 'root',  // Visible in prompt field
  validate: validateRequired('SSH username'),
});
```

**Display behavior:**
- `placeholder` shows grayed-out text in the input field
- When user presses Enter without typing, `defaultValue` is used
- Both must match to avoid confusion

**Exception:** Use `placeholder` without `defaultValue` when showing examples:
```typescript
ipAddress = await promptText({
  message: 'Machine IP address:',
  placeholder: 'e.g., 192.168.1.100',  // Example, not a default
  validate: validateIpAddress,
});
```

**⚠️ CRITICAL: Long-Running Process UX**

**Any operation that might take more than 3 seconds MUST use the FuelGauge progress indicator.**

**Why:** Users need feedback that something is happening. Silent pauses create anxiety and uncertainty. FuelGauge provides:
- Real-time progress visibility with Cylon-style animation
- Clean terminal output with scrolling status updates
- ESC key to background the task
- Ctrl+C to cancel cleanly
- Proper success/error reporting

**When to use FuelGauge:**
- Network operations (downloads, API calls with retries)
- Build processes (Terraform, Ansible, Docker)
- SSH connection attempts with retries
- File operations on large files
- Template/package downloads
- Any polling loop that waits for remote status

**Usage pattern:**
```typescript
import { FuelGauge } from '../fuel-gauge';

const gauge = new FuelGauge('Downloading template');
gauge.start();

try {
  // Long-running operation
  while (!complete) {
    await someAsyncWork();
    gauge.addOutput('Status update here'); // Shows in scrolling preview
  }
  gauge.stop(true); // Success - clean output
} catch (error) {
  gauge.stop(false); // Error - shows last lines for debugging
  throw error;
}
```

**Example output:**
```
▸ Downloading ubuntu-22.04-standard_22.04-1_amd64.tar.zst
  Status: running (15s elapsed)
  Status: running (20s elapsed)

  ░▒▓█··········································  (esc to bg; ^C to cancel)
```

**On success:**
```
✓ Downloading ubuntu-22.04-standard_22.04-1_amd64.tar.zst
```

**Available in:** `src/cli/fuel-gauge.ts`

**❌ NEVER use:**
- Silent pauses with no feedback
- Simple `process.stdout.write('.')` patterns
- Spinners from `@clack/prompts` for operations >3s (too minimalist)

**✅ ALWAYS use:**
- `FuelGauge` for any operation that might take >3 seconds
- Update output periodically so animation moves
- Call `stop(true)` on success, `stop(false)` on error

**Testing:**
- Unit tests: `bun test` (from apps/celilo directory)
- Fast integration tests: `bun run test:integration` (from apps/celilo directory)
- Slow integration tests: `bun run test:integration-slow` (includes Caddy build, 3-5 minutes)
- Completion tests: `bun run test:completion` (from apps/celilo directory) - validates tab completion coverage
- Before committing: Always run `bun test && bun run test:integration` (see Rule 7.4 and Rule 9.4)
- Before major releases: Run `bun run test:integration-slow` for full coverage
- E2E tests: drive directly with `cele2e run <test-name>` (requires Docker, ~5 min). **Full operator guide in `infra/docs/RUNNING_CELE2E_TESTS.md` — read that before running anything.** Run it in the foreground, or use `Bash` with `run_in_background: true` for a long suite so you keep working (the harness notifies you on completion). Add `--notify` for a desktop banner when it finishes. (The old `cele2e-run.sh` wrapper is gone — it existed only to dodge a harness OOM bug that was retracted 2026-05-23; direct invocation is the path now.)
  - **Full regression (every test):** `cele2e run --all` runs every module suite + the top-level `e2e/tests/` in one invocation (`cele2e list` enumerates them first; `--all-modules` is modules-only). The whole 24-test suite is ~45-60 min. Use this after a cross-cutting change; use a single named test for targeted iteration.
  - Must pass before committing changes to: modules, e2e infrastructure, deploy flow, capability system, or Ansible generation
  - Do NOT need to run on every commit (slow, requires Docker)
  - Test timeouts must stay at 5 minutes (300_000ms) or less per test. Do NOT increase global timeouts.
  - **Concurrency is enforced — poll, don't collide.** cele2e holds a machine-global run-lock (`~/.cache/celilo-e2e/run.lock`) for the duration of a `run`/`build-infra`/`up`. A second invocation while one is active **fails fast with exit 3** naming the holder (session/test/age). Before firing, and to poll a busy machine, run `cele2e status` (human) or `cele2e status --json` (exit 0 = free, 3 = busy + `{free, holder}`); when busy, wait and re-poll rather than forcing. A crashed holder's lock self-heals (PID-liveness on the same host). This is what stops concurrent Claude sessions from clobbering each other's containers.
  - **Decide whether `cele2e build-infra` is needed before each run.** Given what's changed since the last build, decide whether to rebuild — reference the build-infra trigger list earlier in this file (search for "Changes that require `cele2e build-infra`"). Default to **rebuild-required** if uncertain — a wasted ~30s rebuild is cheaper than a misleading test failure or a wedged simulator (running a test against stale images is the classic trap). `cele2e build-infra && cele2e run <test>` chains fine (build-infra fails loudly and short-circuits the run).
  - **When a run finishes, report it.** Read the structured payload from `celilo events tail --limit 5 | sed 's/\x1b\[[0-9;]*m//g' | grep -A 8 "e2e.run.completed.<runid>"` (total/passed/failed/durationMs; the `sed` strips ANSI before it lands in context), and end your turn with user-facing text naming pass/fail counts and the next step. The runner also prints a `Full logs:` line pointing at `results/<timestamp>/`.
  - For diagnostics, run with `--keep` to keep the network up. The run-lock is held in a **`kept` state** afterwards, so a subsequent `cele2e run` refuses (exit 3, "held by a kept stack") rather than wiping your network — clear it with `cele2e release` (lock only) or `cele2e down` (tear down + release) when done. Iterate against the kept stack with `cele2e run --reuse`.
  - **Debug against the keep'd stack, not a re-fire. EXHAUST THE LIVE SYSTEM FIRST.** A full e2e re-run is 5-10 minutes; iterating probes (Playwright selectors, `docker exec`, curl, ssh) against the keep'd containers is seconds. **Re-firing without high confidence is the single biggest time-waster in this loop** — typically multiple re-fires across a session, each ~6 minutes. So the rule:
    1. **Pre-fire bar:** before EVERY re-fire, you should be able to articulate: "I expect this run to be green because I've verified X, Y, Z on the live stack." If you can't, you're not ready to re-fire — keep probing. "I think this should work" is not enough; "I reproduced the exact failing operation against the keep'd stack and it now succeeds" is enough.
    2. **Reproduce the EXACT failing operation** on the keep'd stack via `docker compose -f packages/e2e/config/docker-compose.test.yml -p <project> exec -T <container> bash -c "<cmd>"`. Do NOT use a bare `docker exec ... bash -c '...'` — that bypasses the host-shell wrapping `dockerExec` actually does (`bash -c "<JSON.stringify(cmd)>"`, where the OUTER host shell parses double-quoted content). That wrapping introduces silent failures that "I ran it manually" won't surface:
        - `$(...)` substitution gets evaluated by the HOST shell before reaching the container.
        - `\n` in JSON-stringified content stays as literal backslash-n (heredocs break — body absorbs subsequent commands).
        - Single quotes inside the cmd terminate outer wrapping.
        - `$1` etc. get expanded by the outer shell to empty.
    3. **Walk the WHOLE chain on failure**, not just the failing assertion. A `set -e && cmd1 && cmd2 && ...` exit-1-with-no-stderr means SOME `test`/`grep` returned non-zero — run each one separately and find which. Don't stop at the first one that passes; the FIRST failure in the && chain is the bug.
    4. **For stages that depend on prior state being destroyed**: cleanup-uninstall stages can damage the keep'd stack. Either (a) accept one re-fire to repopulate, (b) manually re-deploy the relevant module on the keep'd stack, or (c) temporarily skip the cleanup step in the test file.
    5. **Captured stdout strips trailing whitespace**: `dockerExec`'s `run()` strips trailing newlines from stdout. If you `cat` a file that ends with `\n` and re-encode the bytes in JS, you lose 1 byte. For binary-sensitive copies (SSH keys, certs), encode INSIDE the source container (`base64 -w 0 < /tmp/file`) so the captured payload is whitespace-tolerant.
    6. **Only re-fire when you have STRONG signal.** The SOCKS proxy from the run remains listening on `127.0.0.1:<port>` (find it with `docker ps | grep socks`), so you can attach Playwright to the same vantage the test used.
  - Failure investigation: the runner's `Full logs:` line points at `results/<timestamp>/` (per-test `output.log`); `tail -30` those (never `cat`).
  - **Running cele2e locally on macOS (two env rules — both operational, not code):**
    1. **Run from under `~`, never `/tmp` or `/private/tmp`.** Docker Desktop only bind-mounts shared host paths; `/private/tmp` is not shared by default, so a worktree there gets *empty* bind-mounts — Knot fails to load `/config/knot.conf` ("file error") → DNS never converges → build-infra dies. A worktree/checkout under `~/hobby/...` works. (Or add `/private/tmp` in Docker Desktop → Settings → Resources → File Sharing.)
    2. **Start from clean Docker state on a fresh checkout / after a crash.** The shared infra is a *global* compose project (`celilo-e2e-shared`), independent of which checkout started it. cele2e's start-of-run cleanup now removes **all** `celilo-e2e-*` containers/networks/volumes by name prefix (#212), so a botched-mount orphan from a crashed or different-path run self-heals on the next run. If you ever need to nuke by hand: `docker ps -aq --filter name=celilo-e2e | xargs -r docker rm -f; docker network ls --format '{{.Name}}' | grep '^celilo-e2e' | xargs -r docker network rm; docker volume prune -f`.
  - See `infra/docs/RUNNING_CELE2E_TESTS.md` and `infra/packages/e2e/README.md` for detailed documentation.

**⚠️ CRITICAL: E2E Tests Simulate REAL Internet — Inviolable Rules**

The e2e suite is a faithful simulation of real-world internet
connectivity, not a convenience harness. Tests run inside a Docker
topology that mirrors a typical home-lab deployment: an authoritative
public DNS server (`namecheap-dns`), a recursive resolver
(`comcast-resolver`), an ISP-side firewall (`fw-ext`), a customer-side
firewall (`fw-main`/`iptables`), private LAN networks (DMZ, app,
secure, internal), and an ACME server (`pebble`/`letsencrypt`) that
issues real-flow certificates. The whole point of this rig is to catch
bugs that only show up against the real internet's constraints — DNS
caching, firewall traversal, NAT, ACME validation, etc.

**These rules are inviolable. Breaking any of them turns the suite
into a placebo.**

1. **No RFC 1918 leaks past the public boundary.** Public DNS
   (`namecheap-dns`, `comcast-resolver`, `tld-dns`, `root-dns`) MUST
   NEVER serve A records pointing at private addresses
   (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`). All public
   names resolve to the customer firewall's external IP
   (`100.100.0.100` in the typical topology); the firewall DNATs
   inbound to the right internal host. If a test's public DNS lookup
   returns an internal IP, that's a simulation bug — fix the
   simulation, not the symptom.
2. **Don't "fix" timing/connectivity bugs by collapsing the topology.**
   If a service can't reach another service "because the firewall isn't
   ready yet" or "because DNAT isn't installed yet", the bug is in the
   deployment ordering, not the topology. Adding a route, opening a
   port, exposing a private IP, or removing a firewall hop to make a
   test pass undermines what the test is checking. Fix the deployment.
3. **Public IPs only on `internet-external`/`isp-external` networks.**
   These networks model the public internet. Any container on them
   that holds a private IP is a model violation. The firewall
   containers (`fw-ext`, `fw-main`) bridge between public and private —
   they're the only place those address spaces meet, and traffic
   between them only flows via NAT, DNAT, or explicit forwarding rules
   you'd see on a real router.
4. **ACME challenges go through the public path.** Pebble (the ACME
   server) lives on the public side and validates challenges by
   resolving the FQDN through `comcast-resolver` and connecting to the
   resulting IP. That IP MUST be the firewall's public address. A
   challenge that "works" because Pebble can dial a private container
   IP is a simulation-leak bug, not a real success.
5. **DDNS updates from `dns_registrar` modify *public* DNS.** Modules
   call `dns_registrar.registerHost({host, ip})` to update what the
   internet sees for their FQDN. The `ip` argument must be the
   firewall's external IP (returned from `firewall.exposeService`),
   never the internal target IP. The simulator's namecheap-dns reflects
   exactly what the real Namecheap DDNS API would.

**Common temptations to resist (prohibited "cheats"):**

A cheat is any change that makes a failing test pass while masking
a bug that would bite a real operator. The simulator's whole job
is to be a faithful mirror of production; cheats turn it into a
placebo.

**Cheats are useful for *troubleshooting*, NEVER as a *final
solution*.** Bisecting with `/etc/hosts` overrides, opening
firewall rules temporarily, or running services manually is a
legitimate way to isolate where a bug lives. Once you've used a
cheat to confirm a hypothesis ("yes, it works if I bypass DNS, so
the bug is in DNS wiring"), the work is to find the proper fix
and ship that — not commit the cheat. If you're tempted to ship a
cheat, that's a signal to STOP, surface the cheat to the user,
and discuss the proper fix.

The prohibited cheats (as final solutions):

- **Editing `/etc/hosts` on a deployed container** to bypass DNS.
  Hides bugs in `dns_registrar` / `dns_internal` / split-horizon
  resolver config. If a hostname doesn't resolve from inside the
  right zone, the DNS wiring is wrong — fix that, don't bypass
  DNS resolution entirely.
- Pointing a public A record at an internal IP "just for the test
  scenario" — see Rule 1.
- Adding a route on `fw-ext` so external traffic can reach internal
  IPs directly — see Rule 2.
- Setting a public DNS record to `0.0.0.0` so the test "skips" cert
  acquisition — that's a sentinel hack that masks real bugs. Either
  Caddy must succeed at obtaining the cert, or the deployment ordering
  needs to change.
- Increasing test timeouts to wait for ACME backoff — Rule keeps test
  budgets at 5 minutes. If the deploy can't complete in time, the
  ordering is wrong; don't paper over it with longer waits.
- **Disabling or flushing firewall rules** (`iptables -F`, removing
  DNAT rules) to make a connection work. Hides DNAT and
  zone-isolation bugs.
- **Skipping TLS validation in module code** — `--insecure`,
  `rejectUnauthorized: false`, `INSECURE_SKIP_VERIFY=true` inside
  a module hook or Ansible task. Hides cert-chain and trust-store
  bugs. Browser-side `ignoreHTTPSErrors: true` is the *only*
  acceptable case because the simulator's Pebble CA isn't in the
  browser's trust store; module hooks however are testing real
  production code paths that need real TLS validation.
- **Hardcoding internal IPs into module code** to dodge DNS —
  `https://10.0.20.30:9000` instead of `https://auth.<domain>`.
  Hides DNS-dependency bugs and means the module won't work in
  real environments where IPs aren't pinned.
- **Pre-seeding the celilo DB / capability table manually** to
  skip deploying a provider module. Hides cross-module
  integration and capability-discovery bugs.

  **Carve-out — seeding state that IS the system under test.** The
  prohibition targets seeding as a *shortcut*: state a correct deploy
  would have produced, faked to skip the deploy. It does NOT cover
  state that **no correct deploy can produce** — most often a row
  written by an *older* celilo, which is the fixture, not a bypass.
  Ask which you have: if deploying the provider would produce the same
  row, seeding it is the prohibited cheat. If nothing you can deploy
  today can produce it, seeding is the only way to test it at all.

  This matters because **e2e always starts from an empty database, so
  it is structurally incapable of holding a legacy row.** A suite that
  starts clean can only ever prove the *forward* invariant — that rows
  written by current code behave. It says nothing about the installed
  base, and a green run will not tell you so.

  Not hypothetical (celilo#626): `dns_registrations` rows written
  before #464/#466 stored a pinned `ip`, and the 15-minute refresher
  faithfully republished that frozen value, overwriting correct public
  DNS with a dead address. A thorough e2e gate for exactly this defect
  already existed and passed throughout — it exercised freshly written
  rows, the only kind it could have. Five public names went dark,
  including the apt repo and the module registry, and every in-fleet
  check stayed green because split-horizon DNS answered from the
  internal view.

  Two rules follow. **Prefer a unit test** when the invariant is a
  property of a call ("this caller must never pass `ip`") — that is
  where it can actually be asserted. And when you seed legacy state,
  **say so in the open**: a comment naming the version that wrote the
  row and why no deploy can reproduce it. The distinction above is
  defensible; a reviewer finding it undocumented in a diff cannot tell
  it from the cheat.
- **Restarting services manually mid-test to "kick" them** —
  `systemctl restart` from the test harness. If a service needs
  a restart to converge, that's an idempotency / notify-handler
  bug in the role.
- **Catching-and-ignoring deploy errors** — `try { celilo deploy
  X } catch {}`, `|| true` on a celilo command. The whole point
  is to detect failures.
- **Running modules out of dependency order to "see if it works
  anyway"** — recovery is real-operator territory; e2e tests
  verify the happy path. Order is part of the contract.
- **Using `docker exec` to edit configs inside a deployed
  container** — the test should drive everything via celilo CLI
  or the module's documented surface. If you can't fix it via
  celilo, that's the bug.
- **Test-only branches in production code** — `if (process.env
  .E2E_TEST) { skip_thing() }`. cele2e exists specifically to
  run production paths.
- **Mocking out the simulators** — replacing pebble /
  namecheap-dns / comcast-resolver with mocks that always say
  "yes". The simulators' whole purpose is to push back like the
  real internet.
- **Adding zone-crossing routes that wouldn't exist on a real
  router** — `ip route add 10.0.30.0/24 via 10.0.20.1` on an app
  machine to reach the secure zone directly. Zones are isolated
  for a reason.
- **Sleeping to mask race conditions** — `setTimeout(5000)`
  instead of `waitFor(observable_condition)`. Tests should poll
  on the actual condition the deploy is supposed to satisfy.

**When a test fails because of a connectivity/timing issue:** the
correct response is to fix the deployment so the prerequisite (DNS
record, DNAT rule, firewall opening) is in place *before* the
dependent step needs it. Not to relax the simulation.

**⚠️ CRITICAL: `cele2e build-infra` must be re-run after ANY of these changes:**

The user CANNOT pick up these changes without rebuilding. Always tell the user explicitly:
> "You need to run `cele2e build-infra` before testing this."

Changes that require `cele2e build-infra`:
- Any file under `packages/e2e/docker/` (Dockerfiles)
- Any file under `packages/e2e/config/` (scripts, services, configs copied into images)
- Any file under `packages/e2e/simulators/` (simulator entrypoints, Caddyfiles, etc.)
- `packages/e2e/src/docker-compose-generator.ts` (affects generated compose files — rebuild ensures the new compose is used)
- `modules/celilo-website/site/public/install.sh` (baked into management at build-infra time via the simulated celilo.computer)
- Any file under `modules/celilo-website/site/` that affects the published static site (the website-sim image COPYs the dist/)
- Any source change to a workspace package whose tarball install.sh fetches: `apps/celilo`, `packages/capabilities`, `packages/cli-display`, `packages/e2e`, `packages/event-bus` (build-infra packs them via `bun pm pack` and feeds them to the npm-registry-sim)

Changes that do NOT require `cele2e build-infra` (bun runs TypeScript directly):
- `packages/e2e/src/runner.ts`
- `packages/e2e/src/container-manager.ts`
- `packages/e2e/src/parse-line.ts`
- `packages/e2e/src/network-builder.ts`
- Any other `.ts` source file in `packages/e2e/src/`

**⚠️ CRITICAL: Command Completion Testing**

**Every CLI command MUST have working tab completion.** The completion test suite automatically discovers commands and validates completions.

**When adding new commands:**
1. Add command to `src/cli/completion.ts` in the appropriate section
2. Run `bun run test:completion` to verify coverage
3. Tests will fail if any discovered command lacks completion
4. Regenerate and install the live completion script:
   ```bash
   ~/hobby/infra/apps/celilo/completions/install-zsh-completion.sh
   ```
   This regenerates from the command registry, installs to `~/.zsh/completions/_celilo`, and clears the zcompdump cache. The user must then run `exec zsh` to reload. **Never write the completion file manually** — always use this script.

**Completion infrastructure:**
- `CommandTreeParser` - Discovers commands from `--help` output
- `CompletionHarness` - Test utilities for completion validation
  - Supports **partial word matching** via `getCompletions(words, partial=true)`
  - Example: `harness.getCompletions(['celilo', 'se'], true)` returns `['service', 'secret']`
- `test-integration/completion/coverage.test.ts` - Ensures 100% command coverage
- `test-integration/completion/positions.test.ts` - Validates position-specific completions
- All completions use **prefix matching** via `filterSuggestions()` function

**Example (adding a new subcommand):**
```typescript
// In src/cli/completion.ts
if (command === 'module' && currentIndex === 1) {
  const subcommands = [
    'import',
    'list',
    'remove',
    'your-new-command', // Add here
  ];
  return filterSuggestions(subcommands, args[1] || '');
}
```

**⚠️ CRITICAL: Test Database Isolation**

**NEVER use production database in tests.** All automated tests MUST use isolated test databases.

**Production database location:**
- macOS: `~/Library/Application Support/celilo/celilo.db`
- Linux: `/var/lib/celilo/celilo.db`

**Test isolation:**
- Unit tests: Set `process.env.CELILO_DB_PATH` to temp file before any database access
- Integration tests: Use `setupIntegrationTest()` which returns `ctx.cli` with isolated environment
- NEVER call `getDb()` or run CLI without setting test environment variables first

**Example (unit test):**
```typescript
import { getDb } from '@/db/client';

const TEST_DB_PATH = '/tmp/test-celilo.db';

beforeEach(() => {
  process.env.CELILO_DB_PATH = TEST_DB_PATH;
});

test('my test', () => {
  const db = getDb(); // Uses test database
  // ...
});
```

**Example (integration test):**
```typescript
import { setupIntegrationTest } from '@/test-utils/integration';
import { runCli } from '@/test-utils/cli';

let ctx: IntegrationTestContext;

beforeEach(async () => {
  ctx = await setupIntegrationTest(); // Creates isolated DB
});

afterEach(async () => {
  await ctx.cleanup(); // Removes test DB
});

test('my test', () => {
  const output = runCli(ctx.cli, 'service list'); // Uses isolated DB
  // ...
});
```

**Verification:**
- After running tests, check production database has no test data
- `bun run test` should create/delete temp databases only
- If production DB contains test data, tests are misconfigured

**⚠️ CRITICAL: Integration Test Process Management**

**ALWAYS use `CLIContext` for integration tests. NEVER use `runCli()`.**

**Why `runCli()` is dangerous:**
- Spawns a NEW bun process for EACH command
- Creates orphaned processes that hog CPU and hang tests
- Much slower (process spawning overhead)
- No proper cleanup mechanism
- Causes test timeouts and system resource exhaustion

**Why `CLIContext` is correct:**
- Creates ONE persistent process reused for all commands in a test
- Fast (no spawning overhead)
- Proper cleanup with `dispose()`
- No orphaned processes
- Can test interactive prompts and multi-step workflows

**Required pattern:**
```typescript
import { CLIContext } from '@/test-utils/cli-context';
import { setupIntegrationTest, type IntegrationTestContext } from '@/test-utils/integration';

describe('My Feature', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create persistent CLI process (reused for all commands)
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
    });
  });

  afterEach(async () => {
    await cli.dispose(); // CRITICAL: Clean up process
    await ctx.cleanup();
  });

  test('my test', async () => {
    // ✅ CORRECT - reuses persistent process
    (await cli.run('module import ./path')).expectSuccess();
    const result = await cli.run('module list');
    expect(result.stdout).toContain('module-id');
  });
});
```

**NEVER do this:**
```typescript
// ❌ WRONG - spawns 10+ processes, causes hangs
test('my test', () => {
  runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
  runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8"');
  runCli(ctx.cli, 'module import ./path');
  // ... 7 more commands = 10 bun processes!
});
```

**The ONLY valid use case for `runCli()`:**
- One-off manual testing/debugging outside the test suite
- Scripts that need to run a single CLI command

**In automated tests: ALWAYS use `CLIContext`. Zero exceptions.**

**Reference implementation:** `test-integration/interactive-prompts-example.test.ts`

---

## Project Phase

**Status**: Early Development (Phase 0)

This project is in early development with:
- ZERO customer data
- No production deployments
- No databases anyone cares about maintaining
- Active architectural exploration

**What this means**:
- Feel free to break things and iterate quickly
- Database migrations can be destructive
- Schema changes don't need backward compatibility
- Manual testing is acceptable
- Documentation gaps are expected but should be filled

**When we transition to Phase 1** (production-ready):
- More careful migration strategies
- Backward compatibility requirements
- Formal release process
- User communication for breaking changes

---

## Publishing Protocol

`bun run publish` (driver: `scripts/publish.ts`) ships @celilo/* workspace packages to npm and modules to the celilo registry. Two preflight gates apply:

1. **Workspace stale-version**: a package source change since the last `package.json` bump while the current version is on npm — would cause `bun publish` to silently no-op.
2. **Module stale-manifest**: source files in a module changed after the last `manifest.yml` commit — the registry would publish stale code under an unchanged version.

### ⚠️ Changesets — decided at PR time, NOT at publish time

**EVERY PR must carry a changeset — including docs, CI, tests and tooling.**
This is enforced in CI by `.forgejo/workflows/changeset-check.yml`, so a PR
without one fails its checks. It is part of "done" for the PR, not something to
sort out later at release: without one the release never bumps or publishes the
change, so it sits in `main` looking shipped and never reaches the fleet.

```bash
bunx changeset          # a real version bump (patch/minor/major)
bunx changeset --empty  # NO package release — CI, docs, tests, tooling
```

`--empty` is not a formality to dodge the check; it is how you state on the
record that this PR ships no package.

### ⚠️ Stubbing another branch's work — mark it `PROVISIONAL`

Sometimes you need a file that only exists on a peer's branch. Writing it
yourself against their stated signature is the right call — it keeps you moving
and the mismatch surfaces as a compile error. What is *not* safe is the rebase
afterwards: if your copy survives the merge, `main` ships your guess of their
code. It compiles, your tests pass against it, and nothing anywhere objects.

So every stub carries a marker naming the PR that will replace it:

```ts
// PROVISIONAL: celilo#486 — delete this file, import from main
```

`.forgejo/workflows/provisional-check.yml` fails any PR whose diff still carries
a marker whose referenced PR has already merged. While that PR is open the marker
is fine — it is a note to your future self; once it merges the marker is a bug.

This is not a hypothetical failure. Two branches recently shared
`effectiveBackupSchedule()`: one decides whether to *alert* that a backup is
stale, the other whether to *run* one. The real implementation defaults an
absent `backup.schedule` to **daily**; a plausible stub defaults it to
`'manual'`. Ship the stub and every module with no explicit schedule is alerted
as stale forever and never backed up — strictly worse than the bug both branches
were fixing, and present in neither branch alone.

Which bucket you're in is decided by what you touched:

| Changed | What it needs |
|---|---|
| A published workspace package (`apps/celilo` = `@celilo/cli`, `packages/*`) | a changeset in `.changeset/` |
| A module (`modules/<id>/**`) | bump `manifest.yml#version` — **NOT** a changeset |
| Both | both, as separate concerns |

**ALWAYS read `.changeset/config.json`'s `ignore` list first** — naming an
ignored package in a changeset **breaks the release workflow** (not
hypothetical: it broke release run 917, fixed by PR #368). The list is
currently **empty**: every publishable `@celilo/*` package, `@celilo/e2e`
included, is released by changesets and takes a normal changeset.

`@celilo/e2e` used to be ignored because its tarball 413'd on npm (ISS-0047),
so it was "released manually". That size problem was fixed; the restriction
was not lifted until it was noticed that hand-bumping had silently drifted —
the repo sat at 0.10.1 while npm's latest was 0.10.0, and nothing was red,
because `npm-consumer-smoke` installs from locally-packed tarballs and never
consults npm. Don't hand-bump a workspace package's version to route around
the release pipeline; if a package genuinely can't be published, ignore-list
it AND make something fail when its published copy goes stale.

Modules ship via the celilo registry, not npm, so a module content change needs
a real `manifest.yml#version` bump (a fix is a patch). The `+N` suffix is an
auto-assigned build revision — never write it, and never let it stand in for a
content bump: consumers can't `require` it.

### Recommended flow

```bash
# 1. Survey the state. No side effects, exits 1 if anything would block.
bun run publish --dry-run

# 2. If a workspace package drifted, bump its version manually
#    (semver judgment — script won't do this for you):
#      edit apps/celilo/package.json (or packages/<x>/package.json),
#      commit, then re-run --dry-run to confirm clean.
#    Module drift does NOT need a manual step — see step 3.

# 3. Publish. Module drift is auto-handled inside this command: if any
#    module manifest is stale relative to its source files, publish
#    prompts to release-touch + commit + continue in one step.
bun run publish
```

### Flag reference

| flag | effect |
|------|--------|
| `--dry-run` / `-n` | Run preflight, print all issues at once, exit 0 if clean / 1 otherwise. No publishing, no file edits. |
| `--release-touch` | Append `# released: <ISO timestamp>` marker to every drifted module manifest, then exit. Use when you want to touch without publishing (e.g. bundling the touch with other deliberate work). For the common case, plain `bun run publish` already prompts to do this inline. |
| `--allow-stale` | Bypass both stale checks (stale-manifest AND the ISS-0104 bundled-dep gate). ⚠️ **Claude must NOT pass `--allow-stale` without the operator's explicit OK** — see the rule below. |
| `-y` / `--yes` | Auto-confirm publish prompts (including the inline release-touch prompt). Doesn't bypass safeguards. |

### When you (Claude) are driving the publish

- Always run `bun run publish --dry-run` first and report the full preflight to the user before any action.
- If only modules drifted, `bun run publish` will offer to touch + commit + continue in one step. The auto-commit message lists the touched module names — that's the documented release event.
- For workspace drift, pick the semver bump and bump it. Patch-vs-minor-vs-major follows from what changed: a fix is a patch, new backward-compatible surface is a minor, a breaking change is a major. Say which you chose and why when you report; the operator can override.
- **NEVER pass `--allow-stale` without the operator's explicit OK.** It bypasses
  the stale-manifest check AND the ISS-0104 bundled-dep gate — the exact
  safeguards that stop a stale-bundle or stale-manifest publish from silently
  shipping the wrong code. When a publish is blocked by a stale check, STOP and
  surface it: name what's stale (which manifest / which bundled `@celilo/*` vs
  workspace) and the proper fix (release-touch, bump the module's
  `scripts/package.json` dep to match the workspace, etc.). Only use
  `--allow-stale` when the operator has explicitly approved it for that publish,
  having seen what it's bypassing. "It's benign here" is the operator's call, not
  yours.
- Per `feedback_publish_via_stash.md`: clean the tree with `git worktree add /tmp/infra-publish-$(date +%s) HEAD` if needed, **never** `git stash` (has lost in-flight work twice).

### Operating celilo on the server — `/celilo-deploy`

To deploy / redeploy / update a module (or operate celilo at all) **on
celilo-mgr**, use the **`/celilo-deploy`** skill — it knows the full CLI (so
you don't reinvent commands celilo already has), verifies the server + its
DNS, places modules correctly, attaches the interview responder, and streams
clean numbered progress instead of raw SSH. Reach for it any time you'd
otherwise hand-craft `ssh peba@10.0.120.10 'sudo -u celilo celilo …'`.

> **Remote API (`celilo --remote`).** celilo-mgr can now be driven directly with
> `celilo --remote celilo-api@celilo-mgr <command>` — a typed SSH API with
> per-operation authz (per-key forced command → principal → grants), streamed
> output, and no root shell / no screen-scraping. See `openspec/changes/replace-ssh-cli-api/proposal.md`;
> grant a principal with `celilo api grant`. Prefer `/celilo-deploy` for guided
> deploys (it handles placement, DNS, interviews); reach for `--remote` for
> scripted or one-off commands. Note: deploys with config/secret/ensure/aspect
> prompts still need `/celilo-deploy` until the remote interview bridge covers
> those families.

### Shipping a change all the way to the live fleet — `/celilo-release`

Publishing is only stage 1. To get a committed change *running on
celilo-mgr*, use the **`/celilo-release`** skill — it drives the full chain
(publish → `.deb` → apt → `module update`/redeploy → verify) and bakes in
the delivery-chain freshness gates that have bitten us repeatedly.

The skill's load-bearing insight is the **"what changed → what must ship"
decision** — each layer reaches the fleet by a *different* path, and
shipping the wrong path silently fails to deliver the fix:

- **A module's own script** (`modules/<m>/scripts/*`) → republish that
  module → `module update` + `module deploy`. **No `.deb`.**
- **`@celilo/capabilities`** (capability *implementation*) → publish
  capabilities → **republish EVERY consuming module** (a module runs the
  capability code it *bundles*, not the main install — ISS-0104) → redeploy.
- **`@celilo/cli`** (`apps/celilo/src/**`) → publish cli → build `.deb` →
  `apt_publish` → `apt upgrade` on celilo-mgr.
- **A DB migration** → ships with the cli but apt won't auto-apply it
  (ISS-0100) — verify/apply on celilo-mgr before deploys.

`/celilo-release` composes `/ship-alpha` (publish) and `/celilo-deploy`
(on-server redeploy); always **verify by the real signal** (dig the
resolver, curl the header), never "it ran." Full chain + pitfalls:
memory `project_celilo_release_rollout_chain`.

---

**Path Conventions:**

**⚠️ CRITICAL: Shell Command Path Handling**

macOS default directories contain spaces (e.g., "Application Support"). **ALWAYS** escape paths in shell commands:

```typescript
// ❌ WRONG - breaks with spaces in path
execSync(`cd ${modulePath} && npm install`);
execSync(`tar -czf archive.tar.gz ${directory}`);

// ❌ WRONG - manual quoting is error-prone
execSync(`cd "${modulePath}" && npm install`);

// ✅ CORRECT - use shellEscape utility
import { shellEscape } from '@/utils/shell';
execSync(`cd ${shellEscape(modulePath)} && npm install`);
execSync(`tar -czf archive.tar.gz ${shellEscape(directory)}`);
```

**Why this matters:**
- Encountered 3 times during Phase 0 Part 4
- Causes mysterious failures that are hard to debug
- macOS paths like `/Users/user/Library/Application Support/celilo` WILL break unquoted commands
- Security: prevents command injection from malicious paths

**Shell Escape Utility (`src/utils/shell.ts`):**
- `shellEscape(path)` - Escapes single path for shell usage
- `shellEscapeArray(paths)` - Escapes array of paths
- `safeShellEscape(path)` - Validates then escapes path
- `needsEscaping(path)` - Checks if path contains special characters (for logging)

**Testing requirement:** All path-handling code MUST be tested with paths containing:
- Spaces: `/tmp/test module`
- Single quotes: `/tmp/Bob's Files`
- Special characters: `/tmp/$VAR`, `/tmp/test&bg`

Test fixtures available: `test-fixtures/paths-with-spaces/`

**General Path Rules:**
- NEVER hardcode absolute paths to specific user directories (e.g., `/Users/operator/...`)
- Use relative paths from working directory (e.g., `../modules/homebridge`)
- Use `process.cwd()` or `__dirname` for dynamic path resolution when needed
- In documentation, use relative paths or generic placeholders (e.g., `modules/...`)
- This ensures portability across development environments

**Identifier Naming Conventions:**

Use **kebab-case** for all user-facing identifiers:
- Module IDs: `dns-external`, `homebridge`, `caddy`
- Module directory names: `modules/dns-external/`
- DNS hostnames: `dns-ext`, `iot`, `www`
- Ansible inventory names: `dns-ext`, `iot`
- Package files: `dns-external.netapp`

Use **camelCase** only for code variables (TypeScript/JavaScript):
- Variables: `dnsExternal`, `moduleId`, `hostName`
- Functions: `loadModule()`, `getHostname()`

**Rationale:**
- DNS RFC-compliant (hostnames cannot contain underscores per RFC 952/1123)
- Ecosystem alignment (npm, Docker, Kubernetes all use kebab-case)
- Single consistent rule reduces cognitive load for users
- Works in URLs, git repositories, filesystems without escaping

**Validation Pattern:**
```regex
/^[a-z0-9]+(-[a-z0-9]+)*$/
```
- No underscores, no uppercase, no leading/trailing hyphens
- Examples: `dns-external` ✅, `homebridge` ✅, `dns_external` ❌, `DNS-External` ❌

**Drizzle ORM Query Conventions:**

⚠️ **CRITICAL:** Drizzle where clauses have a common bug pattern that silently returns ALL rows instead of filtering.

```typescript
import { eq, gt, lt, gte, lte, ne, like, and, or } from 'drizzle-orm';

// ❌ WRONG (returns ALL rows - condition ignored!)
db.select()
  .from(users)
  .where(users.id === 123);

// ❌ WRONG (returns ALL rows - callback form doesn't filter!)
db.select()
  .from(users)
  .where((u) => u.id === 123);

// ✅ CORRECT (uses Drizzle operator functions)
db.select()
  .from(users)
  .where(eq(users.id, 123));
```

**Why it breaks:**
- `table.col === val` evaluates to boolean in JavaScript BEFORE Drizzle sees it
- Drizzle receives `true`/`false`, not a SQL expression
- Result: WHERE clause ignored, returns ALL rows
- Tests may accidentally pass if there's only one row in test data

**Common operators:**
- `eq(col, val)` - Equality (=)
- `ne(col, val)` - Not equal (!=)
- `gt(col, val)` - Greater than (>)
- `lt(col, val)` - Less than (<)
- `gte(col, val)` - Greater than or equal (>=)
- `lte(col, val)` - Less than or equal (<=)
- `like(col, pattern)` - Pattern matching (LIKE)
- `and(cond1, cond2, ...)` - Combine conditions with AND
- `or(cond1, cond2, ...)` - Combine conditions with OR

**Multiple conditions:**
```typescript
// ✅ CORRECT
db.select()
  .from(users)
  .where(and(
    eq(users.role, 'admin'),
    gt(users.loginCount, 10)
  ));
```

**ALWAYS use operator functions. NEVER use JavaScript operators (===, !==, >, <, etc.) in where() clauses.**

**Celilo Variable Templating:**

Celilo uses `.tpl` (template) files that contain Celilo variables which are resolved during module generation.

**Variable Syntax (two forms):**
```hcl
# Simple syntax (for standalone variables)
vmid = $self:vmid                    # Stops at whitespace/punctuation
hostname = "$self:hostname"          # Stops at closing quote

# Braced syntax (for concatenation)
size = "${self:disk}G"               # Explicit delimiter for suffixes
url = "${system:base_url}/api"       # Concatenation with other text
```

**Variable Types:**
- `$self:path` - Module's own configuration
- `$system:path` - System-wide configuration
- `$secret:path` - Module secrets (encrypted)
- `$system_secret:path` - System secrets (encrypted)
- `$capability:name.path` - Cross-module capability data

**Important: Colon-based syntax avoids conflicts with Terraform**
- Celilo: `${self:disk}` (has colon) → We process
- Terraform: `${var.hostname}` (uses dot) → We ignore
- Terraform: `${local.ip}` (uses dot) → We ignore

This allows both syntaxes to coexist safely in `.tf.tpl` files.

**Template Processing:**
- `.tf.tpl` → Celilo resolves variables → `main.tf` (Terraform then processes)
- `.yml.tpl` → Celilo resolves variables → `playbook.yml` (Ansible then processes)

**Examples:**
```hcl
# Terraform template (main.tf.tpl)
resource "proxmox_lxc" "app" {
  target_node = "$self:target_node"         # Celilo resolves
  vmid = $self:vmid                         # Celilo resolves
  hostname = "${var.hostname}"              # Terraform resolves (ignored by Celilo)

  rootfs {
    size = "${self:disk}G"                  # Celilo resolves with suffix
  }

  network {
    ip = "${local.container_ip}"            # Terraform resolves (ignored by Celilo)
  }
}
```

## Architectural Decision Process

**When implementing features with under-specified design:**

1. **Read design docs first** - Check `design/` directory for relevant specifications
2. **Identify gaps** - Note any architectural decisions not covered by existing design
3. **Consult before implementing** - Present options and recommendations to user before writing code
4. **Document decisions** - Update design docs with approved approach before or during implementation

**Examples of decisions requiring consultation:**
- Security mechanisms (encryption, authentication, secrets management)
- Data storage locations and persistence models
- File formats and integrity verification
- Template resolution strategies
- Error recovery workflows
- Module lifecycle state transitions

**Why:** Maintains architectural coherence, enables informed review, ensures project direction aligns with user's vision.

## Design Document Process

**When planning features that involve architectural decisions:**

1. **Create design document** - ALWAYS create a design document in `apps/celilo/designs/` directory
   - Name format: `FEATURE_NAME.md` (e.g., `CONFIG_INTERVIEW.md`)
   - Include: Context, user vision, design decisions, implementation plan, verification
   - This is REQUIRED 100% of the time when planning features

2. **User review required** - Design documents are for user review and comments
   - User will add inline HTML comments: `<!-- COMMENT ... -->`
   - Wait for user approval before implementing
   - Design phase is collaborative exploration, not solo decision-making

3. **Document location**:
   - Feature designs: `apps/celilo/designs/FEATURE_NAME.md`
   - High-level architecture: `design/TECHNICAL_DESIGN_*.md` (root-level)
   - Module guides: `reference/MODULE_DEVELOPMENT_GUIDE.md`

**Template structure:**
```markdown
# Feature Name

## Context
Why is this needed? What problem does it solve?

## User's Vision
What does the user want to achieve?

## Design Decisions
Key architectural choices with rationale

## Implementation Plan
Phased approach with file changes

## Testing Strategy
How will we verify it works?

## Critical Files
New, modified, and reference files
```

**This ensures:**
- User can review and comment before implementation starts
- Architectural decisions are documented
- Implementation plan is clear and approved
- No surprises during code review

## Comment Review Workflow

**When the user says any of the following:**
- `/review`
- `/review-comments`
- `RDR`
- "review inline comments"
- "review my comments"
- ✅ (checkmark emoji)

**Then follow this process:**

1. **Read the file** that was just modified and identify all inline comments (HTML comments, YAML comments, etc.)
2. **List each comment** with the surrounding context
3. **Ask clarifying questions** about any comments that are ambiguous or require architectural decisions
4. **Wait for user responses** to ALL questions before making any changes
5. **After all questions are resolved:**
   - Update the file to incorporate approved decisions
   - Remove all inline comments
   - Finalize the document

**What this workflow means:**
"I've added inline comments to a file you created or modified. Read them carefully, discuss anything unclear with me, then update the file once we've reached agreement on all points."

**Example:**
```
User: ✅
Assistant: I've reviewed the inline comments in PHASE0_PART_2.5_TECHNICAL_DESIGN_MODULE_PLACKAGING.md. Here are my questions:

1. Line 11: You suggest .netapp instead of .cpl - should I update all references?
2. Line 56: You ask about verifying signature.sig tampering - should we add signature checksum to DB?
[... more questions ...]

Once you've answered these, I'll finalize the document.
```

## Issue Filing Protocol

**Issues live in Forgejo, not in this repo.** As of 2026-06-27 the local
`v2/issues/` YAML database is retired; all tracked tech-debt, audits, and design
defects are **issues in the `celilo/celilo` Forgejo project**:

> https://git.celilo.computer/celilo/celilo/issues

(The historical migration from the local YAML issue database to Forgejo is recorded
in git history. The old `ISS-NNNN` ids no longer exist as files but remain searchable — every
migrated issue's body ends with `> Migrated from ISS-NNNN …`, so an old
reference like `ISS-0143` resolves via Forgejo issue search.)

**When the user says any of the following:**
- "please file an issue..."
- "file an issue for..."
- "add an issue..."
- "open an issue..."

**Or — without being asked — when you discover a defect outside the scope of
your current task.** File it before you continue, then carry on with what you
were doing. Do not park it in a mail, a status message, or "I'll mention it at
the end": your context ends and the finding ends with it. This trigger exists
because everything below it was already complete and correct and still only
fired on human request, so out-of-scope findings never reached it. Measured cost
of that gap in one day: the `bun run setup` failure documented under *Testing on
a fresh worktree* was independently rediscovered by four agents, each starting
from the same misleading error, and was still unfiled at the end of it.

Two calibrations, so this does not become noise:
- **A defect, not a preference.** Something is wrong, not merely unlovely.
- **Outside your scope, not inside it.** If it is yours to fix on this branch,
  fix it. This is for what you would otherwise drop on the floor.

**Then do exactly this — no need to ask how:**

1. **Create the issue in Forgejo `celilo/celilo`** — use the `gitea`/Forgejo MCP
   tools (`issue_write` with `method: create`, owner `celilo`, repo `celilo`) or
   the web UI. Do NOT write a YAML file and do NOT create a GitHub issue (GitHub
   is a read-only mirror; see Rule 9).
2. **Title** — imperative mood, at the *defect-class* level ("Replace hand-rolled
   hook types"), not one instance. Forgejo owns the issue number.
3. **Body** — Markdown with these sections (carried over from the old schema):
   - a 2–3 sentence **summary** (what the problem is and *why* it matters);
   - **## Scope** — where to look / what to grep; name files, symbols, regexes,
     and concrete seed instances;
   - **## Acceptance** — a checkable DoD as a task list (`- [ ] …`); for audit
     issues the last item is a *recurrence gate* (a lint rule / test / CI step);
   - **## Related** — link related issues (by Forgejo `#number`) and design docs.
4. **Labels** — apply `category:<…>` (bug/design/feature/tech-debt/docs/policy/
   tooling/enhancement/task/codegen) and `severity:<low|medium|high>`. Add the
   `in-progress` label if work has already started. Create a missing label first.
5. **State** — open by default; create as closed (or close after) only when the
   issue is already resolved/wontfix.
6. **Do NOT** create an OpenSpec change for a single bug/ticket — OpenSpec changes
   ([openspec/changes/](./openspec/changes/)) track whole efforts; individual tickets
   are Forgejo issues.
7. Report the new Forgejo issue number + title (and URL) back.

This is a BLOCKING expectation: when the user uses that phrasing, create the
Forgejo issue directly rather than discussing whether/how to track it.

## Module Development - Definition of Done

**When creating or modifying Celilo modules:**

Celilo's role is to **generate** complete Infrastructure-as-Code projects (Terraform, Ansible) that match industry-standard structures. Celilo orchestrates; it does not replace tool-native systems.

### Universal Infrastructure Abstraction

**CRITICAL:** NO module should be hardcoded to use only container services OR only machines. ALL modules use the same infrastructure selection algorithm:

1. **First priority:** Container services in the required zone
   - Proxmox, Digital Ocean, etc.
   - Creates new containers via Terraform
   - Provisions and configures via Ansible

2. **Second priority:** Machines in the pool for that zone
   - Existing VPS, Raspberry Pi, bare metal
   - No Terraform (machine already exists)
   - Configures via Ansible only

3. **No infrastructure:** Clear error with guidance

**Example:** dns-external module in `external` zone:
- If Digital Ocean service configured → creates new droplet
- If existing VPS in machine pool → uses that VPS
- If neither → error: "Add service or machine for external zone"

**Module manifest:** Use `source: infrastructure` for derived variables:
```yaml
variables:
  declares:
    - name: public_ip
      source: infrastructure  # NOT user input!
      derive_from: "$infrastructure:public_ip"
      description: Auto-derived from selected infrastructure
```

**Implementation:** Generator must inject infrastructure-derived values:
- Container service → from Terraform output or provider API
- Machine → from machine.ipAddress, machine.hostname
- Before template generation, populate these into module_configs

### ⚠️ CRITICAL: `requires.system` is the MINIMUM; deployed VM/LXC size is canonical infra state

A module manifest's `requires.system` (cpu / memory / disk / storage / zone)
declares the module's **minimum** needs so celilo can *select or provision* a
suitable host. It is **NOT** the size of the deployed instance.

The actual size of a celilo-provisioned VM/LXC is a property of the **system**,
not the module — **canonical infrastructure state, managed through the
infrastructure command tree (`celilo proxmox …`), never module config.** A module
must not own or set the size of the box it happens to run on: another module can
be co-hosted on the same system, and the system's size outlives any one module's
config. Treating sizing as a module-config value scopes a host-level fact to one
module and makes it non-canonical (a side-table value rather than authoritative
infra state).

- ❌ Wrong: bump `requires.system.memory`/`cpu` in the manifest to resize a
  deployment (conflates "needs to run" with "how big this one is"; silently
  resizes every future deployment).
- ❌ Wrong: `celilo module config set <m> memory …` — sizing is **not** module
  config.
- ✅ Right: a first-class infra operation (e.g. `celilo proxmox vm resize <vm>
  --memory …`) sets the **system's** size; celilo reconciles via
  Terraform/Proxmox; `requires.system` stays the validation floor (resize below
  it is rejected; resize is capacity-checked against `celilo proxmox node list`).

**Known gap (the build-bus cele2e-on-builder case — the builder was under-RAM):**
this canonical sizing surface doesn't exist yet — VM Terraform reads
`$self:requires.system.memory` directly and there is no `celilo proxmox` resize
verb. The fix is to **build that surface**, not to bump the manifest minimum and
not to bolt sizing onto module config. File/track an issue.

### Core Principles

1. **Match Reference Implementation Structure**
   - Generated output must match the structure in `reference_implementation/`
   - Use tool-native conventions (Ansible inventory, host_vars, vault)
   - Enable users to understand and modify generated files

2. **Let Tools Do What They're Good At**
   - Ansible resolves variables with Jinja2
   - Terraform manages infrastructure state
   - Celilo orchestrates generation and deployment

3. **Support All Data Types**
   - Primitives (string, number, boolean) → host_vars/group_vars
   - Arrays → host_vars/group_vars (YAML lists)
   - Objects → host_vars/group_vars (YAML objects)
   - Secrets → Ansible Vault encrypted files

### Ansible Module Requirements

**MUST generate:**
- `inventory/hosts.ini` - Host definitions with groups
- `inventory/host_vars/<hostname>.yml` - Per-host configuration (supports arrays, objects)
- `inventory/group_vars/all.yml` - System-wide configuration
- `inventory/secrets.yml` - Ansible Vault encrypted secrets
- `playbook.yml` - Main Ansible playbook
- `roles/` - Role directories with tasks, templates, handlers

**Templates MUST use:**
- Ansible Jinja2 syntax: `{{ variable_name }}`
- NOT Celilo syntax: `$self:variable_name` ❌

**File extensions:**
- `.yml`, `.yaml` - Pure Ansible files (no Celilo resolution)
- `.j2` - Ansible Jinja2 templates (Ansible will resolve these, NOT Celilo)

### Terraform Module Requirements

**MUST generate:**
- `main.tf` - Resource definitions
- `variables.tf` - Input variable declarations
- `outputs.tf` - Output value definitions
- `terraform.tfvars` - Variable values (non-sensitive)
- Secrets via `TF_VAR_*` environment variables (not in tfvars)

### Phase 0 Part 4 Requirements

**Modules MUST use Phase 0 Part 4 features:**

- [ ] **Auto-derived inventory** - NO manual `inventory.*` variables in manifest
  - `inventory.hostname` → auto-derived from `hostname`
  - `inventory.ansible_host` → auto-derived from `container_ip` or `vps_ip`
  - `inventory.ansible_user` → auto-defaults to "root"
  - `inventory.groups` → auto-derived from module ID
  - Users only configure: `hostname`, `container_ip`/`vps_ip` (NOT inventory keys)

- [ ] **IPAM auto-allocation** (container-based modules only)
  - NO manual `vmid` or `container_ip` variables in manifest
  - Use `ipam.subnet` variable for subnet allocation
  - VMID and container IP auto-allocated during `module generate`
  - VPS-based modules skip this (use manual `vps_ip`)

- [ ] **Minimal configuration** - Only app-specific settings required
  - Core infrastructure (vmid, IPs, inventory) auto-managed
  - Users configure: app name, ports, domain, app-specific options
  - Target: < 5 required user variables for simple modules

### Idempotency Requirements

**Ansible tasks MUST be idempotent:**

- [ ] **One-time setup files** - Use `creates:` parameter for initial config
  ```yaml
  - name: Deploy app config (initial only)
    template:
      src: config.json.j2
      dest: /var/lib/app/config.json
    args:
      creates: /var/lib/app/config.json
  ```
  - User-managed config files NOT overwritten on re-run
  - Examples: Homebridge config.json, application databases

- [ ] **No placeholder overwrites** - Secrets not reset to "CONFIGURE_IN_UI"
  - If config managed by UI/app, generate minimal initial config only
  - Do NOT template all possible platform configurations
  - Let users add/configure platforms via application UI

- [ ] **State preservation** - User changes persist across Ansible runs
  - System changes (packages, services) → always managed by Ansible
  - App configuration (modules, platforms, users) → initial setup only

### Capability System Requirements

**For modules that provide or consume cross-module data:**

- [ ] **Capability declarations** in manifest.yml
  ```yaml
  provides:
    capabilities:
      - name: dns_external
        version: 1.0.0
        data:
          server:
            ip:
              primary: $self:vps_ip
          zone:
            primary_domain: $self:primary_domain

  requires:
    capabilities:
      - name: dns_external  # Declares dependency
  ```

- [ ] **Capability data schema** - All cross-module data included
  - Server endpoints (IPs, ports, hostnames)
  - Authentication (TSIG keys, API tokens - references only)
  - Zone information (domains, nameservers)
  - Use `$self:` and `$system:` variable references

- [ ] **Capability variable usage** - Templates use `$capability:` syntax
  ```hcl
  # In Caddy module using dns_external capability
  acme_dns = "$capability:dns_external.server.ip.primary"
  domain = "$capability:dns_external.zone.primary_domain"
  ```

- [ ] **Capability version compatibility** - Semantic versioning
  - Breaking changes increment major version
  - Backward-compatible additions increment minor version

### Definition of Done Checklist

A module is complete when:

**Phase 0 Part 4 Compliance:**
- [ ] **Auto-derived inventory** - No manual `inventory.*` variables; uses `hostname` + `container_ip`/`vps_ip`
- [ ] **IPAM auto-allocation** - Container modules use `ipam.subnet` (no manual vmid/IP)
- [ ] **Minimal configuration** - < 5 required user variables (app-specific only)
- [ ] **Idempotency** - User-managed configs use `creates:`, not overwritten
- [ ] **Capabilities declared** - `provides` and `requires` sections in manifest (if applicable)

**Technical Requirements:**
- [ ] **Manifest valid** - `manifest.yml` defines all variables, capabilities, resources
- [ ] **Schemas exist** - `schema/user_config.json` and `schema/secrets.json` (if needed)
- [ ] **Templates use tool-native syntax** - Ansible uses `{{ var }}`, not `$self:var`
- [ ] **Inventory structure generated** - hosts.ini, host_vars, group_vars, secrets.yml
- [ ] **Supports complex data** - Arrays and objects work in host_vars

**Testing:**
- [ ] **Test values added** - Configuration in `test-fixtures/test-values.yml`
- [ ] **Golden files created** - Reference output in `test-fixtures/golden/<module-id>/`
- [ ] **Integration tests pass** - `bun run test:integration` succeeds
- [ ] **Unit tests pass** - `bun test` succeeds

**Quality:**
- [ ] **Matches reference implementation** - Semantic equivalence to `reference_implementation/`
- [ ] **README documents usage** - Installation, configuration, deployment instructions
- [ ] **No hardcoded paths** - Uses relative paths and dynamic resolution
- [ ] **Shell commands quote paths** - All shell commands use `shellEscape()` or array arguments
- [ ] **Tested with paths containing spaces** - Module works with `test module` directory names
- [ ] **Inventory updated** - `apps/celilo/CELILO_CORE_MODULES.md` reflects this module
      (added/removed/repurposed, and any `provides`/`requires` change). If the change also
      touched a core-system primitive/capability or its entry-point, update
      `apps/celilo/CELILO_SUBSYSTEMS.md` too.

### Common Mistakes to Avoid

❌ **Using Celilo variables in Ansible templates**
```yaml
# WRONG
DNS={{ $system:dns.primary }}
```

✅ **Using Ansible variables**
```yaml
# CORRECT
DNS={{ dns_primary }}
```

❌ **Trying to resolve arrays with Celilo**
```yaml
# WRONG - Celilo can't resolve arrays
{% for item in $self:array_variable %}
```

✅ **Passing arrays to Ansible**
```yaml
# CORRECT - Array in host_vars, Ansible resolves
{% for item in array_variable %}
```

❌ **Injecting secrets directly into templates**
```yaml
# WRONG - Secrets exposed in plaintext
password: $secret:db_password
```

✅ **Using Ansible Vault**
```yaml
# CORRECT - Secrets in encrypted vault file
password: {{ db_password }}  # From secrets.yml
```

### Related Documents

- [TECHNICAL_DESIGN_ANSIBLE_GENERATION.md](./openspec/specs/ansible-generation/spec.md) - Ansible generation architecture
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./openspec/specs/module-lifecycle/spec.md) - Module lifecycle
- [INTEGRATION_TESTS.md](./apps/celilo/INTEGRATION_TESTS.md) - Testing requirements
- [MODULE_DEVELOPMENT_GUIDE.md](./reference/MODULE_DEVELOPMENT_GUIDE.md) - Module authoring guide

---

## Standards by Category

### 1. Documentation & Comments

**Philosophy**: Code should be self-documenting. Comments that restate what the
code does are noise. If code needs a comment to be understood, rewrite the code.

**Rules**:

- **Rule 1.1**: Remove comments that restate what the code already says. Prefer
  renaming functions, extracting well-named helpers, or using type signatures
  to communicate intent.
  - *Example*:
    ```typescript
    // Before
    // Get the user's session from the database
    const session = await sessionService.getSession(userId);

    // After
    const session = await sessionService.getSession(userId);
    ```

- **Rule 1.2**: Clean up TODO/FIXME markers before merging. If work remains,
  create a ticket and reference it instead.

- **Rule 1.3**: Keep documentation short and maintainable. Verbose docs that
  drift out of date are worse than no docs. If you cannot commit to maintaining
  a doc, do not write it.

- **Rule 1.4**: Workaround or limitation comments should include author name
  and date (e.g., `// @psbanka - 2026-03: ...`) so future developers know
  who to ask and whether the constraint may be resolved.

### 2. Code Organization

**Philosophy**: Modules should be focused and loosely coupled. Dead code is an
active liability. Import only what you use.

**Rules**:

- **Rule 2.1**: Import only what you need. Remove unused imports immediately --
  treat them as build-breaking defects.
  - *Example*:
    ```typescript
    // Before
    import { Config, config, loadConfig } from './config';
    // only using config

    // After
    import { config } from './config';
    ```

- **Rule 2.2**: Do not call private helpers (prefixed with `_`) from other modules.
  If external access is needed, expose a public wrapper.
  - *Example*:
    ```typescript
    // Before
    return authService._getMockAuthInfo();

    // After
    return authService.getMockAuthInfo();
    ```

- **Rule 2.3**: Wrap I/O side effects behind injectable dependencies to improve
  testability and reduce coupling.
  - *Example*:
    ```typescript
    // Before
    async function submitFeedback(feedback: FeedbackRequest) {
      await database.insert(feedback); // direct coupling
    }

    // After
    async function submitFeedback(
      feedback: FeedbackRequest,
      feedbackStore: FeedbackStore
    ) {
      await feedbackStore.save(feedback);
    }
    ```

- **Rule 2.4**: Delete dead code and unused features rather than commenting
  them out. Reduce surface area when features are out of scope.

- **Rule 2.5**: Promote shared utilities (logging, config, validation) into
  a common package rather than duplicating across modules.

### 3. Type Safety

**Philosophy**: Use the strictest types possible. `Record<string, any>` is a code
smell. The type system should prevent runtime errors and make code self-documenting.

**Rules**:

- **Rule 3.1**: Replace `Record<string, any>` with proper interfaces or types
  to make data contracts explicit.
  - *Example*:
    ```typescript
    // Before
    const params: Record<string, any> = { by: by };

    // After
    interface AggregateStatsParams {
      by: string;
    }
    const params: AggregateStatsParams = { by: by };
    ```

- **Rule 3.2**: Annotate arrays and collections with their element types.
  Unannotated collections hide the contract.
  - *Example*:
    ```typescript
    // Before
    const agents = [vclAgent, docsAgent, statsAgent];

    // After
    const agents: BaseAgent[] = [vclAgent, docsAgent, statsAgent];
    ```

- **Rule 3.3**: Guard nullable values before use. Never pass `string | null`
  into APIs that expect `string` -- check first and return early.
  - *Example*:
    ```typescript
    // Before
    function processUser(userId: string | null) {
      return getUserName(userId); // Type error
    }

    // After
    function processUser(userId: string | null) {
      if (!userId) {
        throw new Error("User ID is required");
      }
      return getUserName(userId);
    }
    ```

- **Rule 3.4**: Avoid nullable types when a default value exists. If a parameter
  always resolves to a concrete type, represent it as such. **Exception**: `null`
  is correct when it means "this entire section/feature is absent" (e.g., an
  optional config block), not "this value was not provided."
  - *Example*:
    ```typescript
    // Before
    function search(maxResults: number | undefined = 10) {
      // maxResults is always number here

    // After
    function search(maxResults: number = 10) {
      // Type correctly reflects runtime reality
    }
    ```

- **Rule 3.5**: Use targeted `@ts-expect-error` only for untyped third-party
  libraries. Document why types are suppressed. Never use broad `@ts-ignore`.
  - *Example*:
    ```typescript
    // Before
    // @ts-ignore
    const result = untypedLib.doThing();

    // After
    // @ts-expect-error - untyped-lib doesn't provide types for doThing
    const result = untypedLib.doThing() as ResultType;
    ```

- **Rule 3.6**: Prefer explicit parameters over rest parameter objects. Make
  APIs self-documenting.
  - *Example*:
    ```typescript
    // Before
    function search(query: string, options: Record<string, any>) {
      const topicFilter = options.topicFilter;
      const maxResults = options.maxResults ?? 5;
    }

    // After
    function search(
      query: string,
      options: { topicFilter?: string; maxResults?: number } = {}
    ) {
      const { topicFilter, maxResults = 5 } = options;
    }
    ```

- **Rule 3.7**: Any data from outside the system must use runtime validation (Zod,
  io-ts, etc.) AND static typing. This includes: config files, API responses,
  user input, LLM outputs, database queries. Whenever real data might not match
  expected shape, validate at the boundary.

- **Rule 3.8**: Prefer `unknown` over `any` for truly unknown types. `unknown`
  requires explicit type checking before use; `any` disables type checking entirely.
  - *Example*:
    ```typescript
    // Before
    function parseJson(input: string): any {
      return JSON.parse(input);
    }
    const data = parseJson('...');
    data.anything.works; // No type safety

    // After
    function parseJson(input: string): unknown {
      return JSON.parse(input);
    }
    const data = parseJson('...');
    // data.anything.works; // Type error - must validate first

    if (isValidData(data)) {
      data.validProperty; // Type-safe
    }
    ```

- **Rule 3.9**: A refactor isn't done until the old name is *deleted*. When you
  rename or replace a field, type, function, or config key, remove the old name
  **everywhere** — type, schema, reads, writes, tests, comments. Never leave a
  deprecated alias, a `new ?? old` fallback, or an "accept-both" shim "to be safe."
  Those aren't safety; they're where the next bug hides. Two load-bearing reasons:

  1. **Keeping the old field in the *type* blinds the type-checker.** If the type
     still permits the old field, every stale read compiles clean — there is no
     type error, because the type allows it. *Delete the old field from the type
     first*, then let `tsc` enumerate every stale reference; fixing those compile
     errors is how you perform the refactor. Removing the legacy name isn't the
     cleanup step — it's the tool that does the work.
  2. **A fallback lets dead tests stay green.** A unit test that feeds the
     deprecated field passes while every real caller — now on the new field —
     breaks. Tests must exercise the *canonical* path; a test that only passes via
     the legacy alias is testing a corpse.

  One canonical name, one accessor. Lean on type-checking and unit tests to *prove*
  a refactor is complete — that's what they're for. Do not rely on being careful.
  - *Origin*: `requires.machine → requires.system` shipped the renamed manifests
    plus a `requires.system ?? requires.machine` fallback but left `machine` in the
    manifest type — so `tsc` never flagged the ~6 stale reads, and a unit test that
    fed the deprecated field stayed green while every real deploy broke at
    infrastructure selection.

### 4. Configuration

**Philosophy**: Configuration should be centralized, schema-validated, and
fail-fast. Scattered `process.env` calls and silent fallback chains are
technical debt.

**Rules**:

- **Rule 4.1**: Use strict schema validation (Zod) for configuration. Load from
  per-environment files, validate at startup, and fail fast on errors.
  - *Example*:
    ```typescript
    // Before
    const config = {
      projectId: process.env.PROJECT_ID || "",
      apiKey: process.env.API_KEY // undefined if missing
    };

    // After
    import { z } from 'zod';

    const configSchema = z.object({
      projectId: z.string().min(1),
      apiKey: z.string().min(1),
    }).strict();

    const rawConfig = {
      projectId: process.env.PROJECT_ID,
      apiKey: process.env.API_KEY,
    };

    const config = configSchema.parse(rawConfig);
    // Throws descriptive error if validation fails
    ```

- **Rule 4.2**: Fail fast on missing required config. Throw with an actionable
  error message rather than silently falling back to alternative env vars.

- **Rule 4.3**: Use a single config source of truth with consistent naming
  (`config.section.camelCase`). Do not scatter `process.env` calls across modules.
  - *Example*:
    ```typescript
    // Before
    const bucketName = process.env.GCS_BUCKET_NAME;
    const region = process.env.GCS_REGION;

    // After
    import { config } from './config';
    const bucketName = config.gcs.bucketName;
    const region = config.gcs.region;
    ```

- **Rule 4.4**: Do not write defensive code for pathological configuration
  scenarios. Trust validated config; guard at the boundary, not everywhere.

### 5. Naming

**Philosophy**: Names should communicate intent without external documentation.
If a function needs a comment, rename the function.

**Rules**:

- **Rule 5.1**: Function names should describe what they do, making comments
  redundant. Prefer `extractUserInfoFromHeaders(request)` over `getUser(request)`
  with a comment explaining the source.

- **Rule 5.2**: Do not shadow imported names with local wrappers. Keep imported
  names and local wrappers distinct to prevent confusion.
  - *Example*:
    ```typescript
    // Before
    import { processQuery as routeAndProcessQuery } from './agent';
    async function processQuery(query: string) { ... }

    // After
    import { processQuery } from './agent';
    async function formatProcessQuery(query: string) { ... }
    ```

- **Rule 5.3**: Expand abbreviations in variable names when their meaning is not
  immediately obvious. `commitTimestamp` over `commitTs`; abbreviations are only
  acceptable when universally understood in context (e.g., `userId`, `httpRequest`).

### 6. Error Handling

**Philosophy**: Fail loudly and early. Silent failures are worse than crashes.
Every error path should be observable.

**Rules**:

- **Rule 6.1**: Validate config and required identifiers at initialization,
  not at call time. Fail during startup, not at runtime.

- **Rule 6.2**: Silent failures must be observable. If you swallow an exception,
  add structured logging or metrics.
  - *Example*:
    ```typescript
    // Before
    try {
      await captureMetric(data);
    } catch {}

    // After
    try {
      await captureMetric(data);
    } catch (error) {
      logger.warn('Failed to capture metric', { error, data });
      metrics.increment('metric_capture_failure');
    }
    ```

- **Rule 6.3**: Validate external API payloads before accessing properties.
  Treat third-party response shapes as untrusted. Use runtime validation (Zod).
  - *Example*:
    ```typescript
    // Before
    const data = await externalAPI.fetch();
    return data.user.id; // Can throw if shape is unexpected

    // After
    const responseSchema = z.object({
      user: z.object({ id: z.string() })
    });
    const data = responseSchema.parse(await externalAPI.fetch());
    return data.user.id; // Type-safe and runtime-safe
    ```

- **Rule 6.4**: Default values for auth/authorization must be restrictive
  (deny-by-default). Use `null` or explicit `"unauthenticated"` marker, never
  a permissive role like `"user"`.
  - *Example*:
    ```typescript
    // Before
    const role = headers.get('x-user-role') ?? 'user';

    // After
    const role = headers.get('x-user-role');
    if (!role) {
      throw new AuthenticationError('Missing role header');
    }
    ```

### 7. Testing

**Philosophy**: Tests should validate real behavior and run in CI. Stale tests
are worse than no tests.

**Testing on a fresh worktree — run `bun run setup`, not `bun install`.**
`modules/*/scripts` are standalone packages, deliberately excluded from the root
workspace globs, so a bare `bun install` leaves them empty and the suite fails
with:

```
Cannot find module '@celilo/capabilities' from modules/<m>/scripts/<hook>.ts
```

That error names a test file, so it reads as "my change broke something" rather
than "my checkout is incomplete" — four agents independently burned time on it in
a single day. `scripts/setup-dev.sh` (wired as `bun run setup`) does the root
install and then a per-module `bun install`, and has fixed this the whole time.

**Rules**:

- **Rule 7.1**: Classify tests accurately. If you mock external calls, it's a
  unit test, not an integration test.

- **Rule 7.2**: Guard nullable values in tests before dereferencing. Use explicit
  assertions that fail with clear messages.
  - *Example*:
    ```typescript
    // Before
    const session = await service.getSession(sessionId);
    expect(session).toBeDefined();
    expect(session.state.test).toBe('value'); // Type error if session nullable

    // After
    const session = await service.getSession(sessionId);
    if (!session) {
      throw new Error('Session should exist');
    }
    expect(session.state.test).toBe('value'); // Type-safe
    ```

- **Rule 7.3**: Validate or remove stale tests. If tests are not running in CI,
  either fix them or delete them -- they provide false confidence.

- **Rule 7.4**: Run all tests before committing. ALWAYS run `bun test` and verify
  all tests pass before staging changes. For Celilo specifically, also run the
  integration test workflow documented in `apps/celilo/INTEGRATION_TESTS.md`.
  Catching regressions before commit is mandatory.

- **Rule 7.5**: Track known test failures explicitly. Before starting new work, check
  `KNOWN_TEST_FAILURES.md` -- it should be EMPTY. If test failures exist:
  - Fix them immediately, OR
  - Document in `KNOWN_TEST_FAILURES.md` with root cause, fix required, priority, and owner
  - **Goal**: Zero known failures before marking a feature complete
  - Document format:
    ```markdown
    ## Failure Name (N tests)
    **File:** path/to/test.ts
    **Status:** Pre-existing | New | Investigating
    **Root Cause:** Specific technical explanation
    **Fix Required:** Concrete, actionable steps
    **Priority:** Blocker | High | Medium | Low
    **Owner:** Name or Unassigned
    **Created:** YYYY-MM-DD
    ```
  - When fixed, move to "Recently Resolved" section, then archive after 30 days
  - This prevents "this was already broken" confusion and ensures technical debt is visible

### 8. Formatting & Linting

**Philosophy**: Let tools enforce formatting. Treat unused imports and linting
violations as build-breaking defects.

**Rules**:

- **Rule 8.1**: Use Biome for formatting and linting. Keep imports organized:
  external packages first, then local modules.

- **Rule 8.2**: Do not use template literals without interpolation. Use plain
  string literals when there's nothing to format.
  - *Example*:
    ```typescript
    // Before
    console.log(`Successfully obtained identity token`);

    // After
    console.log('Successfully obtained identity token');
    ```

- **Rule 8.3**: Do not bind error variables you don't use. Keep catch blocks minimal.
  - *Example*:
    ```typescript
    // Before
    try {
      await operation();
    } catch (error) {
      await cleanup();
      throw error;
    }

    // After
    try {
      await operation();
    } catch {
      await cleanup();
      throw;
    }
    ```

- **Rule 8.4**: Prefer modern TypeScript patterns. Use optional chaining (`?.`)
  and nullish coalescing (`??`) over explicit checks when appropriate.
  - *Example*:
    ```typescript
    // Before
    const model = request.model !== undefined ? request.model : 'unknown';

    // After
    const model = request.model ?? 'unknown';

    // Before
    const name = user && user.profile && user.profile.name;

    // After
    const name = user?.profile?.name;
    ```

### 9. Git Workflow & PRs

**⚠️ The canonical git remote is the self-hosted Forgejo, NOT GitHub.**
`origin` = `https://git.celilo.computer/celilo/celilo.git` (a Forgejo
instance) — this is where `main` lives and where PRs are opened and merged
(use the `gitea`/Forgejo MCP tools, e.g. `pull_request_write`, or the
Forgejo web UI). The `github` remote
(`git@github.com:psbanka/infra.git`) is a **secondary mirror** — never the
PR target, and its `github/main` can lag the real `origin/main`. Note there
are commonly **two local clones of the same repo** (`~/hobby/infra` and
`~/hobby/celilo`); always `git fetch origin` before reasoning about
`origin/main`, since a given clone's ref can be stale. Don't re-derive which
forge to use — it's Forgejo.

**⚠️ You CAN read Forgejo Actions/CI over the API — do not accept "it's
auth-walled" secondhand.** The `gitea`/Forgejo MCP tools authenticate with the
configured token and reach CI state directly. Verified working on this forge
(Forgejo 15.0.0+gitea-1.22.0): `actions_run_read` `get_run`/`list_runs`,
`GET /api/v1/repos/celilo/celilo/actions/tasks`,
`GET /api/v1/repos/celilo/celilo/actions/runs/{id}`, and
`GET /api/v1/orgs/celilo/actions/runners` (the last is how you see which runner
is offline — the usual reason a `runs-on:` job dies in ~1s with no logs). Only
`list_jobs` / `list_run_jobs` / `list_workflows` 404 — a version gap on this
forge, **not** an auth wall; per-step logs need a different route but run status,
history, durations, and runner state are all reachable. When you hit a 404,
suspect the endpoint version or an id-space mix-up before concluding you're
locked out. History: a bead (`ce-wbs`) asserting "Forgejo run-logs are
auth-walled to scripting" was accepted without testing and blocked two P1
CI-diagnosis beads for days; the API worked on the first real attempt. Test the
access claim yourself before recording or citing "agents structurally can't
reach X."

**⚠️ Watching a CI run: PIN THE IDENTITY, AND VERIFY THE ARTIFACT.**
This API never errors when you ask about the wrong thing — it answers, plausibly,
about something else. Two rules, both learned the hard way in one evening:

1. **Never poll "the latest run".** `dispatch_workflow` returns
   `{"message":"workflow dispatched"}` — **no run id, no handle on what you just
   started**. So callers infer "which run is mine" by recency, and that inference
   is wrong in exactly one window: between dispatch and the task appearing. Which
   is the only window you'd ever poll in. A watcher grepping the most recent
   `release` task read the *previous* run's `success` and reported a release
   finished that was still installing dependencies. Fix: capture
   `max(run_number)` **before** dispatching and require strictly greater, or poll
   a specific `run_number` you have confirmed is yours.
2. **`run_id` ≠ the URL's run number.** `/actions/runs/617` is `get_run` id 659
   in this range, so querying by the number in the web URL silently returns a
   *different run's* status — valid-looking, entirely unrelated. Relatedly,
   `/actions/tasks`'s `id` is a **task** id, a third id space. This trap was
   already documented here and was walked into anyway, which is the point:
   **documentation does not mitigate an API that answers wrong questions
   confidently.** Only pinning does.

**And do not take the run's own verdict as the result.** A run's status reports
whether its steps exited zero, which is not the same as whether the thing you
wanted happened. Both directions have been observed on this repo in one evening:
a green run that published nothing (the publish step was skipped — see #543), and
a failing run that had already published all five packages (it died afterwards,
in the module phase — #544). Verify the CONTRACT instead: query npm for the
version, `dig` the record, `curl` the endpoint. In both cases the artifact was
right and the verdict was wrong. This is the same rule as Rule 7.x's "a gate
nobody has seen fail is not a gate", applied to reading CI rather than writing it.

**Philosophy**: PRs are reviewable units of work. Each PR should do one thing well.
Resolve review feedback before merging.

**Rules**:

- **Rule 9.1**: PRs should match their stated purpose. Unexpected or unrelated
  changes should go in separate PRs.

- **Rule 9.2**: Resolve all review comments before merging. Do not merge with
  open threads and fix later -- knowledge gets lost.

- **Rule 9.3**: Do not keep commented-out code in production. If a step can fail,
  it should fail loudly.

- **Rule 9.4**: Never commit without running tests. Before creating any commit,
  run `bun test` to verify unit tests pass, and run integration tests if applicable.
  A commit with broken tests is a defect. Fix tests first, then commit.

- **Rule 9.5**: Always consult the user before committing changes. Present what will
  be committed and ask for approval, especially when:
  - Multiple files with different purposes are staged
  - Documentation or planning files are included
  - The commit scope is unclear or ambiguous
  - Working documents (TESTING_GAPS.md, SPIKE_*.md, etc.) that may not be ready for commit

  Never assume what should be committed. When in doubt, ask first.

  **Standing exception — working an approved OpenSpec change.** Once the user has
  approved a change's `tasks.md` and implementation is underway, commits at
  **task-group boundaries** do NOT need per-commit approval. Commit when the group
  is complete and the gates are green (`bunx tsc --noEmit`, `bunx biome check`, the
  affected tests), then **report what went in** rather than asking first. The point
  of 9.5 is that the user is never surprised by a commit's contents — an approved
  task list already tells them, so stopping at every boundary is friction without
  information.

  The exception is scoped, and these still require asking:
  - Anything outside the change's task list (an unrelated fix noticed in passing,
    a dependency bump, a rename that wasn't specced).
  - A commit that would be red on any gate — that's Rule 9.4, and no standing
    approval overrides it.
  - Publish config, and hand-edited `package.json` version fields. (The semver
    LEVEL in a `.changeset/` entry is not on this list — choose it yourself from
    what changed, and state the choice.)
  - **Merging.** Approval to commit is not approval to land; see Rule 9.1/9.2.

  Absent an approved change, the default stands: ask first.

  **Pushing a branch and opening a PR do NOT need approval.** They were on the
  ask-first list and should not have been: both are reversible, neither touches
  `main`, and a PR is how work becomes reviewable in the first place. The cost of
  holding them was real — agents finished work, correctly declined to publish it,
  and their panes died with the branch unpushed and the reasoning unrecorded, so
  the next person found a local branch and no PR explaining it. Push early and
  open the PR; that is what makes the work visible. Merging is still the
  operator's call, and Rule 9.4 (never push a red gate) is unchanged.

### 10. Functions

**Philosophy**: Functions must be intuitively understandable, easily typeable, and easily testable. They must expose clean public APIs with full and complete typing that are easy to understand without opening the module they are exported from.

Every function must have a single obvious reason to change. If a function would
need modification for multiple independent concerns (e.g., validation rules,
execution strategy, external integrations, or response formatting), it is
incorrectly composed and must be split.

**Rules**:

- **Rule 10.1**: Don’t mix *Policy*, *Planning*, *Execution*, and *Presentation* in the same function.

  Mental model:
  - Policy decides *if* we can run.
  - Planning decides *how* we run.
  - Execution performs the work.
  - Presentation explains the result.

  A function must belong to **exactly one** of these categories:

  1) **Policy** — validation and normalization
     - validate inputs, clamp bounds, normalize strings
     - resolve defaults or reject invalid requests

  2) **Planning** — deciding *what strategy to use*
     - choose execution modes or branches (e.g., hybrid vs structured)
     - compute derived parameters (query plans, thresholds, prefilter sizes)

  3) **Execution** — performing side effects or external work
     - database queries, vector search, network calls, filesystem writes
     - delegation to other tools or services

  4) **Presentation** — shaping results for output
     - formatting responses, pagination metadata, serialization
     - mapping internal models to response models

  If a function requires multiple categories, split the logic into helpers so
  each function remains single-category and independently testable.

  Rationale:
  AI-generated code frequently collapses these responsibilities into one large
  async function, which makes behavior hard to reason about and brittle to change.

  Enforcement heuristics:

  - If a function contains BOTH:
      (a) a decision tree that selects an execution strategy
      AND
      (b) any external call (DB / network / filesystem),
    it is mixing Planning and Execution and should be split.

  - If a function performs validation AND builds the final response payload,
    it is mixing Policy and Presentation.

  - If a function could be unit-tested only with mocks for external systems,
    it likely contains Execution logic and should not also contain Planning.

- **Rule 10.2**: Avoid "parameter creep": prefer a single Options/Request object over long argument lists.

  This rule applies primarily to **public functions and tool/service entrypoints**.
  Small private helpers may exceed these limits when clarity is not reduced.

  A function MUST NOT expose a long list of independent parameters.
  If a function needs more than:
  - **4 required/positional** parameters, OR
  - **6 total** parameters (required + optional),
  then replace the signature with a single, typed Options/Request object.

  The Options/Request object MUST:
  - group related settings (filters, pagination, sorting, time window)
  - have explicit defaults
  - make "advanced" behaviors discoverable without adding more parameters

  Type choice:
  - Use a **type / interface** for *internal-only* options.
  - Use **Zod schema** when the options cross a boundary (API endpoint, CLI,
    config, external data) or when you need runtime validation.

  Rationale:
  Long parameter lists turn functions into mini-languages. They are hard to call
  correctly, hard to evolve, and invite "just add one more flag" growth—especially
  with AI code assistants.

  Benefits:
  - stable call sites (fewer breaking changes)
  - easier testing (construct one object and vary fields)
  - fewer hidden interactions between unrelated parameters

- **Rule 10.3**: Public functions must not expose internal control flags.
  A function that is part of a public API surface (tool entrypoint, service method,
  library API, or anything callable by other modules) MUST NOT accept parameters
  whose primary purpose is to alter internal execution mechanics rather than express
  business intent.

  Public API surface includes:
  - exported functions
  - tool entrypoints
  - service-layer methods
  - anything imported across modules/packages

  Disallowed examples (conceptual):
  - recursion guards (`_internal_call`, `prevent_recursion`)
  - bypasses (`skip_delegation`, `bypass_cache`, `disable_validation`)
  - "trust me" modes (`unsafe`, `no_auth`, `force`)
  - test hooks (`use_fake_backend`, `mock_mode`)

  Allowed:
  - parameters that express user/business intent (filters, pagination, sorting, scope)
  - explicit policy choices that are part of the contract (e.g., `dry_run=True`
    in a CLI where it’s a documented feature)

  What to do instead:
  - Move internal flags to a **private helper** (`_execute(...)`) not imported elsewhere
  - Split into **planner/executor**: public API returns a `Plan`; executor consumes it
  - Use a **context object** (internal-only) that cannot be constructed at call sites
    outside the module/package

  Enforcement heuristic:
  - If a parameter name starts with `_` or contains words like `skip`, `bypass`,
    `disable`, `unsafe`, `force`, `internal`, treat it as a likely violation and
    require justification or refactoring.

- **Rule 10.4**: Separate *planning* from *execution* when behavior has multiple paths.

  This rule is a specialization of Rule 10.1: planning and execution must not
  live in the same function when multiple strategies exist.

  If a function must choose between multiple execution paths (a "strategy"),
  the decision logic MUST be extracted into a **planner** (pure function or class)
  that produces an explicit `Plan`. The executor then performs the plan.

  Examples of "multiple execution paths":
  - selecting between algorithms (fast vs accurate, cached vs fresh)
  - choosing a backend (database A vs database B, local vs remote)
  - applying fallbacks (try X, then Y if X fails/returns empty)
  - deciding whether to split work (batching, chunking, pagination strategies)
  - conditional enrichment (fetch extra data only when requested)

  Required shape:
  - `plan = Planner.plan(request)` MUST be pure (no DB/network/filesystem calls)
  - `execute(plan)` performs side effects (DB/network/filesystem calls)
  - the `Plan` must make the chosen path explicit (e.g., `strategy="cached"`)

  Rationale:
  When planning and execution are interleaved, changes to parameters often
  introduce surprising behavior changes and make the function hard to test.
  A planner makes the "state machine" explicit and testable without mocks.

- **Rule 10.5**: Tool entrypoints must be "thin adapters".
  Any function exposed as a Tool MUST:
  - accept a typed Request model
  - call exactly ONE orchestrator/service
  - return a typed Response model

  Tool functions must not contain:
  - query planning
  - fallback logic
  - delegation decisions
  - direct database queries

  Enforcement heuristic:
  - If a tool function contains `if/elif` branching based on request parameters,
    it is likely violating this rule.

- **Rule 10.6**: Functions must return typed domain objects, not ad-hoc objects.

  Any public function or service-layer function MUST return a typed model
  (interface, type, class, or Zod-validated object). Raw `Record<string, any>`
  responses are not allowed unless immediately converted to a typed object.

  Rationale:
  AI-generated code frequently builds responses incrementally using mutable
  objects. This makes return shapes implicit, hard to evolve, and difficult to
  type-check. Typed return models make contracts explicit and allow static
  analysis to enforce correctness.

  Allowed:
  - `return new SupportTicketsResponse(...)`
  - `return ResultModel.fromRows(rows)`
  - `return { status: 'success', data: tickets } satisfies ApiResponse`

  Not allowed:
  - building a `result: Record<string, any>` across many branches
  - conditionally adding properties that aren't part of a defined type

  Enforcement heuristics:
  - If a function constructs `Record<string, any>` over multiple lines, require
    a typed response model.
  - If callers must check properties dynamically (`if ('artifact' in result)`),
    the return type is likely insufficiently structured.
