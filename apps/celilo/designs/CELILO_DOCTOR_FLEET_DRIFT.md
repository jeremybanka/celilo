# celilo doctor — fleet/runtime drift detection + defensive wiring

## Status

**Design for review. 2026-06-14.** Workstreams C (drift detection) + D (defensive
hardening) from the celilo-mgr reconvergence planning. Author: Claude (Fable), at
psbanka's request. Awaiting inline-comment review before implementation.

## Context

This session has been a game of whack-a-mole against **production drift** on
celilo-mgr after the turnip→celilo-mgr migration. Each facet was found *by hand*,
one debugging session at a time:

- the event dispatcher wasn't running (ISS-0086)
- the bus `subscribers` table was empty — the migration dropped it (ISS-0088)
- the caddy→authentik→forgejo `dmz_ip` capability chain wasn't populated, so
  forgejo can't regenerate (`$self:idp_dmz_ip not found`, ISS-0095 family)
- a service hostname (forgejo git-ssh) was registered at its container IP instead
  of the firewall natIp, unroutable from the LAN (ISS-0094 / ISS-0111)

Every one of these was **silent** — no error until someone tried to use the thing.
A migration that "looks done" but dropped the reactive layer and half the capability
wiring is the dangerous kind of broken (ISS-0088's own words).

The recurring meta-instinct of this session — terms-of-art guardrails, the issue-DB
integrity gate, the e2e least-privileged vantage (ISS-0106) — is *turn hand-caught
problems into automated detection*. This doc applies that instinct to production
state.

## User's vision

Two coupled capabilities:

- **C — `celilo doctor` detects drift.** One command an operator (or an agent) runs
  against a live box that reports every drifted facet at once, with a remediation
  for each — so the next migration/refactor doesn't require a multi-session manual
  hunt. Run today on celilo-mgr it would surface ISS-0086, ISS-0088, `idp_dmz_ip`,
  AND the git-ssh record in a single pass.
- **D — celilo defends against drift.** The same checks, wired into the moments
  drift is *introduced* (deploy, migration cutover, generate), so the system fails
  loud at the source instead of silently weeks later.

## Design decisions

### D1. Extend `system doctor`, don't build a new command

`celilo system doctor` already exists (`src/cli/commands/system-doctor.ts`) with the
right bones: per-check findings (✔/⚠/✗), remediation hints, a summary, non-zero exit
on issues, and an opt-in `--fix`. Today it has two **sections**: system
prerequisites, and `@celilo/*` package-version drift. We add a third **section**:
*fleet runtime*.

- Keep the existing sections (install-environment health) untouched.
- The new section is **state-aware** — it reads the celilo DB (modules,
  capabilities), the event bus (`subscribers`, `dispatcher_heartbeat`), and the
  module health surface. The existing two sections are stateless; this one isn't, so
  it's skipped cleanly when there's no initialized DB (a fresh dev box).
- Gate it so a dev-box `doctor` run isn't noisy: the fleet section runs only when a
  celilo DB exists (i.e. on a management plane), or behind `--fleet`.

### D2. The checks ARE this session's issues (one check per drift class)

| Check | Detects | Issue | Heal (`--fix`) |
|---|---|---|---|
| **dispatcher running, supervised & current** | no dispatcher — OR a running orphan on stale code that delivers but never emits timer ticks (see D5) | ISS-0086 | suggest `systemctl --user enable --now celilo-events.service` / `celilo events install-daemon`; do not auto-install |
| **subscribers reflect the fleet** | bus `subscribers` ≠ deployed modules' manifest `subscriptions:` (e.g. after restore) | ISS-0088 | `celilo events resync-subscriptions` (already exists; safe + idempotent) |
| **capability-derived config resolves** | a deployed module's `source: capability` / `derive_from` value is empty/unresolvable (e.g. `idp_dmz_ip` ← authentik idp.dmz_ip ← caddy public_web.dmz_ip) | ISS-0095 / idp_dmz_ip | name the ordered redeploy (provider→consumer); do not auto-redeploy |
| **service DNS at natIp, not container IP** | an internal split-horizon record for a public/service hostname points at a zone-side container IP a LAN device can't route to | ISS-0094 / ISS-0111 | suggest the provider redeploy; flag the record |

Each check yields a `FleetFinding { id, status, summary, detail, remediation, autoFixable }`
in the existing finding shape. `--fix` runs only the checks marked `autoFixable` and
non-destructive (today: subscribers resync). Everything else is *report + named
manual remediation* — never an unattended prod redeploy (no-surprises; the operator
owns cascading redeploys).

### D2.1. The capability-chain check is built on ISS-0114 — one walker, not two

Session B filed **ISS-0114 (capability-chain trace)** from the same `idp_dmz_ip`
rollout: an interactive `celilo capability chain <module> <var>` that walks a derived
var *backward* through its `$capability:`/`$self:`/`$infra:` chain and pinpoints the
first empty hop (the real break was authentik's empty `caddy_dmz_ip`, two hops upstream
of where forgejo tripped). That backward-walk is the **shared primitive** — and it lives
where derivation already resolves: `apps/celilo/src/variables/declarative-derivation.ts`.

Build it ONCE, consume it in three places:
1. the interactive trace (ISS-0114),
2. this doctor's capability check (the finding is just "trace returned a broken hop"),
3. the generate/preflight error of D4 (the message *names the broken hop* instead of
   the generic last-hop "not found").

It should also surface the **bare-vs-embedded-ref gotcha** ISS-0114 names — a
cross-capability `derive_from` resolves a *bare* `$self:`/`$infra:` ref, not an embedded
template — when that's the cause. Net: ISS-0114 owns the primitive + the interactive UX;
ISS-0113 consumes it for the sweep and the fail-loud-at-source wiring. Don't ship two
chain-walkers.

### D3. Detection is read-only and cheap; healing is opt-in and conservative

The default `doctor` run mutates nothing — it reads DB + bus + (optionally) probes
the resolver. `--fix` is allow-listed to safe, idempotent operations. This mirrors
the read-only-first / separately-scoped-mutation split we want for the celilo MCP
(ISS-0112) — and the fleet checks are the natural first tools that MCP would expose.

### D4 (workstream D). Wire the checks into where drift is BORN

The detector is reactive (run it and find out). Defensiveness means the same
predicates run at the introduction points:

1. **Deploy preflight** (`deploy-preflight.ts`): before a deploy that depends on a
   capability-derived value, assert the provider's capability data actually carries
   it — so `idp_dmz_ip not found` becomes a clear preflight error ("authentik's
   idp.dmz_ip is empty — redeploy authentik first") instead of a cryptic
   generate-time crash.
2. **Generate-time** template resolution: an unresolved `$self:<x>` that derives from
   a capability should fail with the *named* missing link, not a generic "not found
   in module configuration". This is exactly ISS-0115's spec (the data-plane sibling
   of ISS-0088 — migration drops *derived capability data*; forgejo's
   `$self:idp_dmz_ip not found` was the symptom) — D4#2 plus the doctor's capability
   check are how ISS-0115 gets satisfied.
3. **Migration / restore DoD**: the cutover isn't "done" until the fleet section is
   green — dispatcher up, subscribers match the fleet, capability chains resolve.
   (ISS-0088 already mandates this in prose; this makes it a runnable gate:
   `celilo system doctor --fleet` must pass.)

D4 is where C pays for itself: the detector's predicates become the preventer's
assertions. Build the predicates once (D2), call them from both.

### D5. Assert the real signal, not a proxy (the dispatcher lesson)

Workstream B's reconvergence proved why a naive check is worse than none. The
dispatcher *was running* on celilo-mgr — but it was a Jun-11 `events run` orphan
(PPID 1, not systemd), predating today's alpha-4 upgrade, so its in-memory code
lacked `emitDueTimerTicks`: healthy for delivery, silently never emitting timer
ticks (the namecheap 15m DDNS never fired). A "is a dispatcher process running?"
check reports **green while broken** — the same trap as ISS-0106 (the e2e passed
from a privileged vantage) and ISS-0088 ("migration looks done, isn't").

So every fleet check asserts the *outcome*, not a proxy for it. Concretely the
**dispatcher check is four-part**: (1) a dispatcher is running, (2) it's the
*supervised* one (systemd/launchd, survives reboot — not an orphan), (3) it's the
*current* code (its reported version matches the installed CLI — the orphan's
didn't), and (4) it's actually *emitting + delivering* (recent timer ticks,
deliveries succeeding). The dispatcher heartbeat + the `deliveries` table carry (3)
and (4) — reading them is the same introspection ISS-0116 exposes to operators.

### D6. The reactive-layer cluster — division of labor

Four issues converge on "make the reactive/capability/fleet layer inspectable and
fail-loud." Keeping them distinct so the parallel sessions don't build conflicting
things:

- **ISS-0114** — the capability-chain *trace primitive* + interactive
  `celilo capability chain` tool (the backward derive-from walk).
- **ISS-0115** — the *bug + spec*: migration drops derived capability data; generate
  must fail actionably (this doc's D4#2 + capability check satisfy it).
- **ISS-0116** — *event/delivery/dispatcher observability* CLI: the `deliveries`
  data + dispatcher logs the doctor's D5 check reads, and the operator-facing surface
  its findings point to.
- **ISS-0113 (this doc)** — the *sweep* tying them together: detect drift across all
  of the above, built on 0114's primitive and 0116's introspection, satisfying 0115's
  prevention.

## Implementation plan

- **Phase 1 — the fleet section (C, read-only).** Add `runFleetChecks(): FleetFinding[]`
  composing existing building blocks (`subscribers-status` / the bus heartbeat for
  dispatcher + subscribers; capability-data lookups for the derived-value check).
  Render as a third section in `system-doctor.ts`; skip cleanly with no DB. Unit-test
  each predicate against a seeded isolated DB + bus (the pattern used in
  `module-subscriptions.test.ts`).
- **Phase 2 — `--fix` for the safe ones.** Wire subscribers-resync into `--fix`;
  everything else stays report-only with a named remediation.
- **Phase 3 — defensive wiring (D).** Lift the predicates into a shared module and
  call them from deploy-preflight + generate + the migration DoD gate.
- **Phase 4 — DNS-record check.** The natIp-vs-container-IP predicate (needs a
  resolver probe or the registrar's record values); lands last because it's the
  fuzziest to assert without a vantage (cf. ISS-0106).

## Testing strategy

- Per-predicate unit tests on isolated DB + bus (seed a fleet, drop the dispatcher /
  empty the subscribers / null a capability value, assert the finding fires; then
  heal and assert it clears).
- A doctor-renders-fleet-section integration test.
- No cele2e required for the detector; the migration-DoD gate (Phase 3) is the piece
  an e2e would exercise.

## Critical files

- `apps/celilo/src/cli/commands/system-doctor.ts` — add the fleet section
- `apps/celilo/src/services/` — new `fleet-checks.ts` (the shared predicates)
- compose: `subscribers-status.ts`, the bus `dispatcher_heartbeat`,
  `module-subscriptions.ts` (`resyncAllSubscriptions`), capability-data lookups
- wire (Phase 3): `deploy-preflight.ts`, the generate path, the migration/restore DoD

## Related

- Issues: ISS-0086, ISS-0088, ISS-0094, ISS-0095, ISS-0106, ISS-0111, ISS-0112 (the
  MCP that would expose these checks as tools), ISS-0114 / ISS-0115 / ISS-0116 (the
  reactive-layer cluster — see D6).
- This is the detection/prevention counterpart to **workstream B** (the manual
  reconvergence) — once C/D land, B becomes a one-command check + named fixes.
