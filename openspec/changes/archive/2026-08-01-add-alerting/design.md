## Context

celilo has detection without delivery. Three subsystems already produce
health/failure signal, and none of them reaches a human:

| existing | file | shape |
|---|---|---|
| module `health_check` hooks (13 modules) | `apps/celilo/src/services/health-runner.ts` | `{ status, checks: [{ name, status: pass\|warn\|fail, message }] }` |
| system drift/health audit (14 checks) | `apps/celilo/src/services/audit/*` | `DriftFinding[]` with severity + stable code |
| event bus | `packages/event-bus/` | durable events, glob subscribers, retry, `dedupKey`, dispatcher heartbeat, `timer.tick.{5m,15m,1h,1d}` |

`design/SQLITE_EVENT_BUS.md:375` already anticipated this ("An admin alert
subscriber listens for this and pages") and left the socket empty.

The bus also carries a second, less obvious asset: the **interview system**
(`apps/celilo/src/services/bus-interview.ts`). It already reaches a human, waits
indefinitely for an answer, and accepts replies from pluggable responders
(terminal, remote-SSH, programmatic). An alert and an interview question are the
same message with different reply semantics. This design treats them as one
mechanism.

Constraints taken as given:

- **No new bus primitives.** The bus is load-bearing and deliberately minimal;
  its timer menu is fixed by design (`packages/event-bus/src/timer.ts:32`).
- **Modules never import celilo backend code** (CLAUDE.md); a transport reaches
  celilo only through the capability contract.
- **`internal` is a placement zone**, not "behind the firewall". Nothing in this
  design pins a literal address to a zone role.

## Goals / Non-Goals

**Goals**

- Scheduled evaluation of signal that already exists, with an alert lifecycle
  that never lies about state.
- One page per underlying fact, not one per affected module.
- Escalation to a second human when the first does not respond.
- Alert acknowledgement from a phone, and — via the same path — headless deploy
  interviews answerable from a phone.
- Zero changes to `packages/event-bus`.

**Non-Goals**

- Time-series metrics, range queries, or graphs. No Prometheus/LGTM in this
  change; `monitors.kind` stays open so an Alertmanager webhook can arrive later
  as just another monitor source.
- Surviving celilo-mgr being down. Nothing is evaluated in that case; the answer
  is a dead-man's switch, deferred.
- Multiple transports. Signal only. Twilio/SMTP/Matrix are deferred, and the
  design is transport-agnostic so adding them costs a module, not a redesign.
- On-call rotations, per-person severity routing beyond a floor, quiet-hours
  enforcement beyond the column existing.

## Decisions

### D1 — Transports are modules providing a `notification` capability. There is no transports table.

**Why:** a parallel registry would duplicate what modules already give you —
named kebab-case IDs, encrypted secrets, versioning, `health_check`, capability
ABI versioning. Both hosted and deployless transports fit: `signal` hosts a
signal-cli daemon and needs a system; Twilio would be a deployless
credential-only module on the `modules/namecheap/` pattern (`requires.capabilities: []`,
no deployment, capability functions only). Precedent for one capability with both
hosted and external providers already exists: `firewall` is provided by both
`iptables` (deployed) and `greenwave` (external device).

**Contract:**

```ts
interface NotificationCapability {
  send(req: { address: string; body: string; token?: string }): Promise<{ messageId: string }>;
  receive?(since: string): Promise<InboundMessage[]>;   // bidirectional only
}
```

`receive` being optional *is* the directionality flag — the type system then
enforces the consequence (D6: a route that cannot ack never stops escalation).

**Alternatives considered:** a `notification_transports` table mirroring
`backup_storages`. Rejected — `backup_storages` exists because a storage backend
is not a deployable thing; signal-cli is.

### D2 — Escalation snaps to the 5-minute grid. No bus changes.

`alerts.next_escalation_at` is swept by a subscriber on the existing
`timer.tick.5m`. Delivery retry, dedup, and restart-survival are already the
bus's job.

**Consequence accepted:** escalation timing is accurate to ±5 minutes. For
home-lab escalation intervals (10m, 30m) that is immaterial.

**Alternative considered:** a due-time queue with arbitrary delays. Rejected —
`timer.ts` documents the fixed menu as deliberate, and the accuracy is not worth
a new primitive.

### D3 — Reuse `health_check`. Do not add `on_check`.

13 modules already declare it, and it returns `pass|warn|fail` per *named item* —
already the right granularity for a stable alert key. A new hook means 13
migrations to arrive where we already are.

The manifest gains exactly one field:

```yaml
hooks:
  health_check:
    script: scripts/health.ts
    interval: 15m        # module's SUGGESTION; operator's monitors row wins
```

A `pollable: true` flag was considered and rejected: if a `health_check` is not
safe to run repeatedly, that is a bug in the check, not a property to declare.
The operator's escape hatch is a longer interval or a disabled monitor.

**Follow-up (not a design input):** audit `on_install` hooks for verification
logic that belongs in `health_check`. Sampling technitium/caddy/forgejo did not
substantiate it; file as a tracking issue.

### D4 — Alert keys, and a distinct module-level key.

```
  <source>:<target>[/check:<name>]

  module:caddy/check:cert-validity          a health_check item
  module:caddy                              the hook could not run at all
  builtin:machines_reachable/machine:iot
  builtin:backups/module:forgejo
```

The check-item name is part of the key so that two different problems on one
module are two alerts (acking one must not silence the other).

The **module-level key is not a degenerate case** — "couldn't run" is the most
common real failure, and it is what the machine-level alert suppresses (D7). The
hierarchy only composes because this key exists.

### D5 — Resolution is set difference, and an errored run resolves nothing.

`health_check` returns the *current* state of the world. It has no way to say
"resolved", and requiring module authors to track what they previously reported
would be wrong constantly. So celilo computes resolution by comparing successive
failing-key sets: keys present in the previous set but absent from the current
one are resolved.

This handles check renames and removed checks without zombie alerts. (Module
*uninstall* is handled by a different rule — deleting a monitor resolves its
alerts — not by set difference.)

**The trap this must not fall into:** two different situations produce an
identical empty set —

```
  "ran every check, found nothing wrong"  → { }   trustworthy
  "could not run anything at all"         → { }   meaningless
```

Naive set difference against the second emits a false ALL-CLEAR at the exact
moment a machine goes offline, and fires nothing to replace it. That is the worst
failure mode an alerting system has: confident false reassurance.

`health-runner.ts` already distinguishes these (`status: 'healthy'` vs
`'error'`), so the rule is a branch:

| run outcome | item-level alerts | module-level alert |
|---|---|---|
| `healthy` / `degraded` / `unhealthy` | set difference applies: present → firing, absent → **resolved** | resolved |
| `error` (could not run) | **frozen** — no resolves, no new fires | **fires** |

**Observed in e2e (2026-07-28): the `error` branch is rarer than assumed.**
A well-authored hook catches its own transport failures and reports them as
failed *items* rather than throwing. Stopping sshd under caddy produced two
failing checks, not an execution error — so `status: 'error'` fires only when a
hook genuinely throws, times out, or the module is not installed at all.

The branch is still necessary (those cases are real, and a hook that does not
catch is exactly the one that would emit the false all-clear), but two
consequences follow:

1. For defensive hooks, an unreachable system yields N item alerts rather than
   one module-level alert — so the module-level suppression edge never engages,
   and the **machine-level** edge is the only thing collapsing the storm. That
   makes a `machines_reachable` monitor load-bearing rather than optional; the
   coverage check should arguably flag its absence.
2. Hook-authoring guidance should say which behaviour is wanted. Reporting a
   transport failure as a failed item is more informative per check; throwing
   gets you one alert instead of N. Neither is wrong, but the choice changes
   what an operator sees at 3am and is currently unstated.

### D6 — Severity: the item status modulates a per-monitor severity.

```
  fail → the monitor's configured severity → pages (escalation policy runs)
  warn → warning                           → visible in `celilo alerts`, never pages
  pass → no alert
```

`warn` never paging is the MVP call: it gives modules a place to put "cert
expires in 20 days" without anyone having to decide whether that is a 3am
problem. Promoting warns to pageable is later a per-monitor flag, not a redesign.

Warn-level alerts are ordinary alerts in every other respect: they auto-resolve
by the same set-difference rule (D5) and are swept on the same retention horizon
as pageable alerts. They differ only in never invoking an escalation policy.

### D7 — Suppression edges are derived from topology, never configured.

`module_systems` (`apps/celilo/src/db/schema.ts:373`) already records
`moduleId`, `hostname`, `zone`, `infraType`, `machineId`, `serviceId` — a
complete module→system→zone map.

```
              firewall / internet
                     │
                   zone
                     │
      system  (machine | container_service)
                     │
                  module
                     │
               check-item
```

> **Rule:** alert A suppresses alert B iff A is firing and A's target is an
> **ancestor** of B's target in that topology.

A machine-unreachable alert therefore suppresses every module alert on that
machine, and `module:caddy` suppresses `module:caddy/check:*`. Six pages become
one. Suppressed alerts are still **recorded** — `celilo alerts` shows the full
blast radius — but never notify and never escalate.

A deploy is the same mechanism with a `suppression_windows` row as the source
instead of an alert, which is why deploy auto-silencing is not a second feature.

**Alternative considered:** operator-configured dependency graph. Rejected —
celilo already knows the topology; asking the operator to restate it guarantees
drift.

**Zone-level edges are derived from capability providers.** A zone-level alert is
not a new alert *source* — it is a second edge kind on the same rule. Modules
declare zone-scoped capabilities in their manifest (e.g.
`modules/greenwave/manifest.yml`: `capabilities: - name: firewall … zones: [internal]`),
and the `capabilities` table records provider→capability. So:

> A firing alert on a module that **provides** a zone-scoped capability
> suppresses alerts whose target sits in the zones that capability declares.

`firewall` is the obvious case. `dns_internal` is the more valuable one: when the
internal resolver is down, every health check that resolves a hostname fails, and
the operator wants one page rather than forty.

Two guards, both one line:

- A capability-provider alert never suppresses **itself** or its own
  check-item alerts via the zone edge (the D4 module-level key already covers
  that relationship directly). Without this, a resolver whose own health check
  fails because DNS is down suppresses its own alert.
- The zone edge is subject to S4 — it never suppresses an unsuppressible
  self-monitor.

**Over-suppression risk accepted:** if the firewall module is unhealthy but the
zone is otherwise fine, real problems in that zone are hidden. This is the same
trade as machine-down, with the same recovery: one page for the actual cause, and
S2's confirming-run surfaces anything still broken once the ancestor resolves.

MVP implements the machine-level edge and this capability-provider edge.
Internet/firewall-boundary-level suppression above the zone is out of scope.

Five subtleties, each a column:

- **S1 — evaluate suppression at notify-time, not fire-time.** Monitor ordering
  is not guaranteed; the module check may fire seconds before the machine check.
  A **60s grace window** (`alerts.grace_until`) on step 0 lets co-firing
  ancestors land first, and damps flapping for free. Highest-value column in the
  schema.
- **S2 — do not page on un-suppression; wait for one confirming run.** When a
  machine returns, its suppressed module alerts almost certainly came back with
  it. Page only if still failing after the next *successful* run.
- **S3 — the escalation clock starts at un-suppression.** `unsuppressed_at`, not
  `first_fired_at`, is the origin for `next_escalation_at`. Otherwise leaving a
  maintenance window instantly escalates to the secondary.
- **S4 — self-monitors are unsuppressible.** `monitors.suppressible = false` for
  bus-health and (later) alert-path self-test. A cascading failure must not
  silence the thing reporting it.
- **S5 — ack ≠ suppress ≠ silence.** Three columns, three meanings:
  `acked_by` (a human has it; escalation stops, alert still firing),
  `suppressed_by` (derived; no notify, may still be real),
  `silenced_until` (deliberate, expires, audited). Collapsing any two is how
  alerting systems become untrustworthy.

### D8 — People, routes, escalation policies.

A **route** is a person's address on a transport plus its policy —
`(person, transport_module, address, severity_floor, can_ack, enabled)`.

Recipient addresses live on routes, **not in module config**. signal-cli holds
exactly one credential (its own registration); recipients are addresses, not
credentials. Putting them in module config would make adding a person a module
redeploy.

Escalation policies are **named and reusable**, referencing routes (not people —
"page Peter" is ambiguous about how):

```
  policy "default"
    step 0  route:peter-signal   +0m
    step 1  route:wife-signal    +10m
    step 2  route:peter-email    +30m
```

Per PagerDuty/incident.io convention: an ack from a secondary is broadcast to
everyone already paged, and a resolve notifies everyone who was paged.

### D9 — The inbound path: celilo-mgr polls the transport.

```
   celilo-mgr — events daemon (already supervised)
     ├── dispatcher loop
     ├── timer ticks
     └── receive poller  ← NEW, ~10s, plain setInterval
                │  calls receive() on every bidirectional transport
                ▼
   signal module's container — signal-cli daemon
```

mgr → module, matching every existing hook. This buys: no new process (the
events daemon already runs supervised), no new direction of communication, and —
critically — **no public ingress**. An SMS/Twilio inbound webhook would need
caddy + DNS + certs, making the ack path depend on the infrastructure being paged
about. Polling has none of that.

10s rather than a bus timer tick because `timer.tick.5m` is far too coarse for
"I texted ack and nothing happened". This is an interval inside an existing
process, not a bus primitive.

Each inbound message becomes one `notification.inbound.<transport>` bus event;
everything downstream is an ordinary subscriber.

### D10 — Per-delivery reply tokens, and the interview unification.

```
  🔴 caddy: disk-space FAIL
     /var 94% used on caddy.dmz
     reply K7QM2X
```

```
  notification_deliveries
    token       K7QM2X
    kind        'alert' | 'interview'
    target_id   → alerts.id  OR  the bus event_id
    route_id    → which person, transport, address
    sent_at, expires_at
```

**Per-delivery, not per-alert**, because the token then identifies *who*
replied — required for "acks from secondary broadcast to primary" and for the
audit trail. It does double duty as identity and as capability.

Authn is two cheap factors: the token must be valid and unexpired, **and** the
sender address must match the route it was issued to. Unknown senders are dropped
and logged without reply (replying confirms the number is live).

The payoff is that alerts and interviews share everything but `target_id`:

```
  ALERT PATH                        INTERVIEW PATH
  alert fires                       deploy needs an answer
       │                                 │
  escalation policy → route         responder → route
       └─────────────┬─────────────────┘
                     ▼
          send(address, body, token)        ← same send path
                     ▼
          notification_deliveries           ← same token table
        ┌────────────┴────────────┐
   kind='alert'              kind='interview'
   ack the alert             bus.reply(replyFor=event_id)
                     ▲
          notification.inbound.*            ← same inbound path
```

Building the alerting transport makes phone-answerable deploys nearly free.

**v1 grammar is bare `ack` only.** `snooze`/`resolve` verbs are deferred. If
exactly one alert is outstanding for a person, a bare `ack` with no token is
accepted.

### D11 — The Signal responder refuses the `secret.required.*` family.

Not "warn", not "opt-in" — refuse, and reply telling the operator to answer at a
terminal.

This is **compliance with an existing requirement, not a new rule.** The
`headless-cli-interview` spec already mandates *"Secrets never travel in a reply
payload"*: a responder writes the plaintext out-of-band to the encrypted store
and replies only `{ acknowledged: true }`. A messaging transport cannot satisfy
that — the operator would have to type the secret into a chat, putting it in
signal-cli's message store, the device's message history, and any other route on
the policy, all before the responder ever sees it. The out-of-band write has no
meaning when the inbound channel is itself the leak.

So the Signal responder declines the family and defers to a terminal responder,
which can satisfy the existing requirement.

### D12 — Responder precedence: terminal wins when a TTY is attached.

Signal is the headless fallback, additive and never exclusive. `bus.query` uses
`expect: 'first'` so racing responders cannot deadlock, but two humans could
answer differently and one would silently lose. Without this rule, a deploy
started from a laptop mysteriously waits for a text message.

### D13 — Quiet hours delay criticals, not just warnings.

`people.quiet_hours` gates **all** notification to that person's routes,
including critical severity. A page that comes due inside a person's quiet
window is deferred to the window's end, not dropped.

**Rationale:** this is a home lab, not a pager rotation. Very little here is
worth waking someone for, and an alerting system that wakes you for things you
would not have acted on until morning trains you to ignore it.

**Consequences, accepted deliberately:**

- A firewall failure at 01:00 tells nobody until quiet hours end.
- If the primary's and secondary's quiet windows overlap, escalation is silent
  for the whole overlap. Escalation steps continue to *advance* on schedule
  (D2's 5m sweep); only delivery is deferred, so nothing is skipped — it
  arrives batched when the window opens.
- A deferred alert that **resolves** before the window ends is delivered as
  neither a page nor an all-clear. It closes silently. This is the desired
  behaviour and falls out of the S2 re-check: suppression and quiet hours both
  re-evaluate current state at notify time rather than replaying history.

**Escape hatch (schema now, unused in MVP):**
`escalation_policies.bypass_quiet_hours` — a boolean for the small number of
conditions that genuinely cannot wait. Adding the column now is free; adding it
later is a migration, and the decision is otherwise unrevisable.

### D15 — Scheduled checks do not move module state; health gets its own column.

`module-health-checks` already specifies INSTALLED ↔ VERIFIED transitions driven
by health-check results. Scheduling those checks would make that transition fire
unattended every interval — silently changing what `VERIFIED` means (from "someone
deliberately verified this" to "it was up 15 minutes ago") and churning state on
every transient failure.

**Decision:** scheduled runs observe only. `celilo module health <id>` remains the
sole driver of the state transition. Continuously observed health is surfaced as a
**separate column on `celilo module list`, derived from live alert state.**

Two things forced this. First, the alert lifecycle already implements flap-damping
(grace windows, suppression, confirm-after-un-suppression); making module state
track health would mean building a second copy of all of it, or accepting churn we
deliberately engineered against. Second, and decisive: a two-valued enum cannot
express what an operator needs. There are at least four conditions worth acting on —

```
  healthy                      monitored, nothing firing
  failing (n)                  monitored, n alerts firing
  suppressed                   failing, but an ancestor explains it
  not observed                 no monitor, or no health_check hook at all
```

— and `INSTALLED` alone would conflate the last two with the first.

**"Not observed" is a finding, not a blank.** A deployed module nothing is watching
is unverified infrastructure: it fails exactly the way a broken one does, only later
and with less warning. Once checks are scheduled this becomes durable rather than
transient — a monitored module resolves to healthy or failing within one interval,
so anything still unobserved is structurally blind. Hence the `health_coverage`
built-in check (spec: *Unmonitored modules are surfaced, not silently trusted*),
which reads the module roster against the monitor set and contacts nothing.

**Checked before deciding:** every non-test consumer of `VERIFIED` treats it as
interchangeable with `INSTALLED` (`backup-create.ts:252`,
`dns-provider-backfill.ts:72`, `system-update.ts:475`). Nothing branches on
`VERIFIED` alone, so auto-transitioning would not have *broken* anything — the cost
would have been meaning and churn, not function. Worth stating plainly so this is
not later re-litigated on a false premise.

### D16 — The signal-cli contract, verified against the real daemon.

An earlier draft of this design described uncertainty about signal-cli's
JSON-RPC surface as an inherent limit of simulator-based testing. That was
wrong twice over: the protocol is open source and documented, and the
uncertainty was unchecked recall dressed up as a property of the problem.
Everything below is now verified by running signal-cli 0.14.6 in a container
and reading its published JSON schemas.

**Verified:**

| behaviour | fact |
|---|---|
| endpoint | `POST /api/v1/rpc` |
| content type | `application/json` required — **415** otherwise |
| errors | JSON-RPC `error` member inside **HTTP 200** |
| unknown method | `-32601 "Method not implemented"` |
| `send` result | `{ "timestamp": N, "results": [ … ] }` |
| `receive` | a real JSON-RPC method taking `account` |
| `listAccounts` | real; returns an **array** |
| `version` | `{ "version": "0.14.6" }` |
| health | `GET /api/v1/check` → 200, no account needed |
| SSE | `GET /api/v1/events` → `text/event-stream`, event name `receive` |
| envelope | `source`, `sourceNumber`, `sourceUuid`, `sourceName`, `sourceDevice`, `timestamp`, `dataMessage`, `receiptMessage`, `typingMessage`, `syncMessage`, `callMessage`, `editMessage`, `storyMessage` |
| send param | `recipient` (singular) — `subparser.addArgument("recipient").nargs("*")` |

**A THIRD failure mode, found only by reading the schemas.** Beyond the
HTTP-200-carrying-an-error trap, `send-message-result.schema.json` has a `type`
enum: `SUCCESS`, `NETWORK_FAILURE`, `UNREGISTERED_FAILURE`, `IDENTITY_FAILURE`,
`RATE_LIMIT_FAILURE`, `INVALID_PRE_KEY_FAILURE`. So a call can return a
`result` with no `error` and still not have delivered. signal-cli raises an
error only when NOTHING succeeded (`SendMessageResultUtils.outputResult`:
`if (!sendMessageResults.hasSuccess())`), so partial failure arrives inside a
success. celilo sends to one recipient at a time, which makes total and partial
failure the same case today — but a client that only checks `error` is one
group-send away from recording an undelivered page as sent.

**Two operational facts that only came from running it:**

- signal-cli 0.14.6 is class-file 69 and needs a **Java 25** JRE.
- it requires the native `libsignal-client` (`signal_jni`), shipped **x86_64
  only** — as is the "Linux-native" build. The e2e image is amd64-pinned, and
  the tarball is extracted on the builder's own architecture because `tar`
  fails under qemu on arm64.

**On testing against a real Signal network.** DNS is ours in e2e, and the TLS
trust store is a swappable classpath resource (`whisper.store`, password
`"whisper"` — `WhisperTrustStore.java`), so neither is a barrier. The
unfakeable part is CDSI/SVR2 **SGX remote attestation**, whose measurements are
compiled into `StagingConfig` and whose entire purpose is to make substitution
impossible. So: the local JSON-RPC contract is fully verifiable with an
UNLINKED daemon, and only actual delivery to a phone is out of reach. The
former is where every mistake in this design lived.

### D14 — `celilo alerts` renders a flat table.

No TUI in MVP, despite `system audit` having one. Alert triage is a list-scan,
not an exploration, and a table is greppable, pipeable, and trivially rendered
over the Remote API to the MCP surface. A TUI is a later addition that changes
nothing structural.

### D16a — The sim internet SERVES signal-cli; the download is never skipped.

The signal module's ansible role downloads signal-cli from GitHub at deploy
time, and the e2e network is sealed. Skipping the download under a test flag
would have been a prohibited cheat — it would prove nothing about the path an
operator actually runs.

Instead the artifact is served, the way npm-registry-sim and apt-repo-sim
already serve theirs: `Dockerfile.signal-release` fetches the tarball at BUILD
time (on the builder's own architecture) and serves it at the same path shape
GitHub uses, reachable at `signal-release.lab`. The module gains a
`release_base_url` config defaulting to the real GitHub releases URL — the
identical shape as a configurable ACME directory URL pointing at pebble.
Production behaviour is unchanged; only the base host differs in e2e.

Two things this cost, both worth recording:

- **`.lab` names, not container names.** e2e containers resolve through the
  internal resolver rather than Docker's embedded DNS, so `http://signal-cli:8080`
  never resolves and the wait simply times out with no useful error.
- **The `notification` capability was unreachable.** `CAPABILITY_MODULE_MAP` is
  a hand-maintained table and `notification` was not in it, so
  `loadNotificationTransport` reported "does not provide the notification
  capability" for a module that plainly did. A recurrence gate now asserts that
  every capability shipping a `defineCapabilityFunction` is in the map;
  data-only capabilities (`apt_publish`, `celilo_event_bus`) are correctly
  excluded, since they are read through `$capability:` variables and have
  nothing to load.

The e2e therefore deploys the module for real — which is what makes `target_ip`
derive honestly — and asserts everything short of delivery: the sealed-network
deploy, the derived address, the unlinked account being REPORTED failing, a
question raised in one process being picked up by the responder in another, and
the `secret.*` refusal happening before any transport call. Delivery to a phone
stays unprovable for the D16 reason (SGX attestation), and the
delivered-and-answered loop is covered against the simulator in unit tests.

### D16b — signal-cli is x86_64-only, so a signal host must be x86_64.

Verified by running it, not by reading about it: on arm64 the daemon dies at
startup with `no signal_jni in java.library.path` — `libsignal-client` ships
x86_64 natives only, and this is true of BOTH the `-Linux-native` build and the
plain JVM tarball. The JVM does not help; the missing piece is a native library.

Consequences, all of them real rather than test artefacts:

- A **deployed** signal host must be x86_64. An arm64 Pi cannot run this
  transport. That belongs in the module README, not only here.
- `signal-contract.test.ts` runs anywhere because its container pins
  `--platform=linux/amd64` and runs under emulation — slow, but it only needs
  the HTTP surface.
- `interview-over-transport.test.ts` deploys onto a real machine container,
  which takes the host's architecture, so it `skipIf`s off x86_64 rather than
  failing misleadingly on an Apple-silicon workstation. A skip that names an
  upstream binary constraint is a statement of fact; making the test pass by
  faking the daemon would be the prohibited kind of shortcut.

**The resolution: build the native ourselves.** Every system in this lab is
aarch64, so "requires x86_64" means "cannot be deployed anywhere we own" —
not an acceptable resting place for the alerting transport. The Rust source
builds for aarch64 fine; upstream just does not publish that target. We have
aarch64 hardware and a build pipeline, so a native build is straightforward and
one-time, and the artifact ships through the same `release_base_url` path the
signal-cli tarball already uses.

Three alternatives were considered and rejected:

- **An x86 VPS in the `external` zone** — declined. Not paying monthly for one
  small host.
- **Full-system x86 emulation on Proxmox** — qemu TCG with no KVM, 5–20×
  slowdown, an entire OS booted to run one JVM.
- **qemu-user + binfmt inside the container** — much lighter, and observed
  working (the daemon came up in ~20s under `qemu-x86_64`). Rejected for the
  same reason as the VM, which is the load-bearing one: it puts the alerting
  transport — the component whose entire job is to work when other things do
  not — on an emulation layer. A dependency you would not choose for the thing
  that tells you the lab is broken.

### D17 — The interview responder QUERIES for unanswered questions.

**Correction.** An earlier draft of this decision claimed `bus.watch` only
fires for in-process emissions. That is false, and the claim is retracted:
every watch runs a 250ms polling loop alongside its in-process callback,
sharing a `seenIds` set so nothing fires twice (`packages/event-bus/src/bus.ts`).
That is exactly how `remote-responder.ts` — which runs in the `api-serve`
parent while the command runs in a child — sees anything at all. The original
test failure had a different cause and was misdiagnosed.

The implementation stands, for two reasons that are actually true:

1. **A watch only sees the future.** It seeds its high-water mark to `MAX(id)`
   at registration, so a question raised thirty seconds before the responder
   starts is invisible to it. On a five-minute poll that is the normal case,
   not an edge one.
2. **`celilo alerts poll` is a one-shot process.** A 250ms watch loop needs the
   process to stay alive to be worth anything; this one does its work and exits.

So "what is still unanswered" has to be a question asked of the table:

```sql
SELECT id, type, payload FROM events
 WHERE reply_for IS NULL
   AND emitted_at <= ?                    -- see D17a
   AND (type LIKE 'interview.required.%' OR type LIKE 'config.required.%' OR …)
   AND NOT EXISTS (SELECT 1 FROM events r WHERE r.reply_for = events.id)
```

### D17a — A question is left alone for 90s before it reaches a phone.

`remote-responder.ts` watches `interview.required.*` and answers over the wire;
this responder polls an overlapping set of families. Both can see the same
question.

This is **not** a correctness problem — the bus already handles racing
responders: the first reply wins and the rest are recorded as audit-only
`stale-reply` events. It is a NOISE problem, which for an alerting channel is
its own kind of serious: a phone that buzzes about a question you are already
answering at your terminal is a phone you learn to ignore, and then it fails to
reach you when something is actually wrong.

Rather than coordinate, wait. A responder that is actually attached — a
terminal, or the wire bridge in `api-serve` — answers within seconds. Only a
question nobody has touched for 90 seconds is worth someone's phone.

This is D12's "a terminal wins when stdin is a TTY" extended to responders this
process cannot see: it cannot detect them, but it can decline to race them.

### D18 — "Already asked" is the delivery row, not memory.

The corollary, and the reason it matters: the CLI runs **one process per
invocation** and the poll runs every few seconds. An in-memory "already
delivered" set would re-send every outstanding question on every poll.

The record of what has been asked is the `notification_deliveries` row itself
(`kind: 'interview'`, `targetId` = the bus event id) — the same row the inbound
path looks a reply up by. Asking and answering are therefore free to happen in
different processes minutes apart, which is the normal case, not the edge one.

An **expired** delivery is deliberately not counted as asked: if nobody
answered in a day, asking again is right.

### D19 — An interview reply is routed by delivery KIND, not by parsing.

`interpretInbound` authenticates a reply (valid token + matching sender) and
returns the delivery. The poller then branches on `delivery.kind`:

| kind | targetId | what the body means |
|------|----------|--------------------|
| `alert` | `alerts.id` | the reply acknowledges |
| `interview` | a bus event id | the reply IS the answer |

Nothing about the message text decides this. An earlier cut let the poller
call `acknowledgeAlert` for every authenticated reply, which for an interview
delivery looked up an alert by a bus event id, found nothing, and silently
swallowed the answer.

### D20 — Quiet hours defer the MESSAGE by writing it down.

D13 says steps advance while delivery waits. Making that true needed two
columns on `alerts` (`deferred_until`, `deferred_route_id`) and an explicit
flush step in the sweep, ordered BEFORE new notifications so an overnight page
arrives ahead of whatever the morning's sweep decides.

The flush re-checks state at window end rather than scheduling a send in
advance — that is the entire point of doing it this way. An alert that
resolved at 03:00 must not arrive at 07:00 announcing a problem that no longer
exists, and one that someone acked overnight must not be re-announced.

Only the earliest pending deferral is kept: if a second step defers behind a
longer window, the operator still hears about it as soon as anyone is
reachable.

## Risks / Trade-offs

**[R1 — RETRACTED: secrets on the bus are already handled]** → An earlier draft
of this design claimed `secret.required.*` replies sit in cleartext in the bus
`events` table and asked for a separate issue. That was wrong — it was written
against a checkout 108 commits behind `main`. The `headless-cli-interview` spec
already carries a *"Secrets never travel in a reply payload"* requirement, and
`bus-interview.ts` / `terminal-responder.ts` implement it: the responder writes
the plaintext out-of-band to the encrypted store and replies only
`{ acknowledged: true }`. No issue to file. D11 is unaffected in substance — its
justification is the message-store exposure, not the bus — and is now framed as
*complying with* that existing requirement rather than inventing a new one.

**[R2 — The phone number problem]** → signal-cli needs a number to register;
Signal blocks most VOIP ranges and bans bot-ish registrations. **Decision: link
as a secondary device** to an existing Signal account (`signal-cli link`) — free,
no registration. Trade-off accepted: alerts appear to come from the operator's
own account. If this proves unworkable, **Matrix** is the fallback: fully
bidirectional, self-hostable, no phone number, and it slots into the identical
`NotificationCapability` contract. The design is transport-agnostic by
construction, so the swap costs a module, not a redesign.

**[R3 — Registration state IS the account]** → signal-cli's data directory is the
identity. Losing it forces re-registration, which changes the safety number and
notifies every contact. Must be in the module's `on_backup` hook from day one,
not retrofitted.

**[R4 — At-least-once inbound]** → if the poller dies between reading and
processing, a message is lost. Persist the cursor; rely on token actions being
naturally idempotent (`ack` twice is harmless). Exactly-once machinery is not
warranted.

**[R5 — Health-check cost at fleet scale]** → `health_check` SSHes to remote
systems through code paths built for interactive use (FuelGauge). 20 modules
every 5m is real load, and a hanging hook can starve dispatcher delivery slots.
Mitigate with a bounded concurrency budget, a hard per-check timeout, and a
non-interactive logger path.

**[R6 — S2's silent window]** → "wait for one confirming run" means a real
problem that survives a machine reboot is silent for up to one monitor interval
(15m) *after* the machine returns. **Decided: accept the 15m silence.** The
alternatives — paging immediately on un-suppression, or the narrower "page only
alerts already past their grace window when suppression began" — both risk the
storm this design exists to prevent, in exchange for latency that does not matter
at home-lab timescales.

**[R7 — Check-item renames produce a spurious all-clear plus a new page]** →
correct but noisy (D5). Accepted; the alternative is zombie alerts.

**[R8 — The alert path is downstream of everything it monitors]** → internet,
firewall, DNS, celilo-mgr, or dispatcher failure means nothing is delivered or
even evaluated. Accepted for MVP. The answer is a dead-man's switch (celilo pings
an external endpoint on `timer.tick.5m`; that service alerts when pings stop)
plus a periodic alert-path self-test. Both deferred, both cheap when added.

## Migration Plan

No data migration — all new tables. Ships additive and inert: with no monitors
configured, nothing changes.

**MVP cut line (agreed):**

1. Schema + migration for the eight new tables.
2. `notification` capability contract in `packages/capabilities/`.
3. `modules/signal/` — signal-cli daemon, linked as a secondary device,
   `send`/`receive`, `on_backup` covering registration state.
4. `celilo person` / `celilo route` / `celilo escalation-policy` CLI + completion.
5. Monitors over `health_check` and `builtin:machines_reachable` only.
6. Alert lifecycle with the D5 errored-run rule and D7 suppression (machine
   edge + capability-provider zone edge).
7. One escalation policy; bare `ack` inbound only.
8. Signal responder for `interview.required.*`, refusing `secret.required.*`.
9. `celilo alerts` as a flat table (D14).

**Deferred:** Twilio/SMTP/Matrix, dead-man's switch, alert-path self-test,
Prometheus/LGTM webhook monitors, `snooze`/`resolve` grammar, quiet-hours
enforcement, on-call rotation.

**Rollback:** delete the monitors. Alerting is inert without them; nothing else
in celilo depends on these tables.

**Sequencing note:** the `celilo service` → `celilo container-service` rename is
agreed but independent — this change uses `celilo person` / `celilo route` /
`celilo alerts`, so there is no naming collision to resolve first.

## Resolved Questions

Recorded here rather than deleted, so the rationale survives review.

1. **S2's confirming-run delay** → **accept the 15m silence.** See R6.
2. **Zone-level suppression sources** → **derived from capability providers**,
   not a new alert source. See D7's zone-edge subsection. `firewall` and
   `dns_internal` are the two that matter; `dns_internal` is the higher-value
   one, since a dead resolver fails every hostname-based check.
3. **Quiet hours semantics** → **delay criticals too**, with a
   `bypass_quiet_hours` column reserved but unused. See D13.
4. **Warn-level retention** → same set-difference auto-resolution, same
   retention horizon as pageable alerts. See D6.
5. **`celilo alerts` presentation** → flat table, no TUI. See D14.

## Open Questions

1. **Internet/firewall-boundary suppression above the zone** — D7's hierarchy
   names it, MVP stops at zone. Deferred pending a concrete signal source; the
   dead-man's switch (R8) is probably the right place for it.
2. **Escalation-step advance vs delivery during quiet hours** — D13 says steps
   advance and delivery batches at window end. If a policy has three steps and
   the whole night passes, the operator receives all three at 07:00. Is
   collapsing them to one delivery worth the complexity?
3. **Per-route vs per-person quiet hours** — the schema puts quiet hours on
   `people`. A person with both a Signal and an email route might reasonably
   want email always-on and Signal quiet. Not needed for MVP (one transport).
