Ordered by dependency. Groups 1–4 are pure additions with no runtime behaviour;
group 5 is where alerting first does something. Nothing is user-visible until
group 9, and nothing notifies until group 10.

Per CLAUDE.md: `bunx tsc --noEmit` + `bunx biome check` before every commit, the
directly-affected test files locally, and the full suite in CI. Groups touching
the generator, deploy pipeline, or manifest schema run the affected suites
locally first.

## 1. Schema foundation

- [x] 1.1 Add `people` table (name, timezone, quiet_hours_start, quiet_hours_end) to `apps/celilo/src/db/schema.ts`
- [x] 1.2 Add `routes` table (person_id, transport_module_id, address, severity_floor, can_ack, enabled, verified_at)
- [x] 1.3 Add `escalation_policies` (name, bypass_quiet_hours) and `escalation_steps` (policy_id, step_index, route_id, delay_minutes)
- [x] 1.4 Add `monitors` table (kind, target, interval_minutes, severity, suppressible, enabled, escalation_policy_id, last_run_at)
- [x] 1.5 Add `monitor_runs` table (monitor_id, ran_at, outcome `success|error`, error_message) — the record D5's branch reads
- [x] 1.6 Add `alerts` table per design D-table: key, monitor_id, state, severity, first_fired_at, last_seen_at, grace_until, suppressed_by, unsuppressed_at, awaiting_confirmation, acked_by, acked_at, silenced_until, escalation_step, next_escalation_at, escalation_policy_id, message, details
- [x] 1.7 Add `notification_deliveries` table (token, kind `alert|interview`, target_id, route_id, sent_at, expires_at, consumed_at)
- [x] 1.8 Add `suppression_windows` table (source `deploy`, scope_module_id, started_at, ends_at)
- [x] 1.9 Write the drizzle migration and verify `celilo system migrate` applies cleanly on a fresh DB and on a copy of an existing one
- [x] 1.10 Add unique index on `alerts.key` scoped to non-resolved states, so one key cannot have two live alerts

## 2. Notification capability contract

- [x] 2.1 Define `NotificationCapability` in `packages/capabilities/src/notification.ts` — `send(req)` required, `receive(since)` optional
- [x] 2.2 Define `InboundMessage` (sender address, body, received_at, transport message id)
- [x] 2.3 Export from `packages/capabilities/src/index.ts` and register in the capability registry so `list_capabilities` reports it
- [x] 2.4 Bump `packages/capabilities` version; confirm the `capability-abi` audit check passes
- [x] 2.5 Update `apps/celilo/CELILO_SUBSYSTEMS.md` with the `notification` capability and its entry points

## 3. Manifest surface

- [x] 3.1 Add `hooks.health_check.interval` to `schemas/module-manifest.schema.json` (duration string, optional)
- [x] 3.2 Parse and validate it in `apps/celilo/src/manifest/schema.ts`
- [x] 3.3 Reject an interval below the monitor sweep floor at validation time with an actionable message
- [x] 3.4 Confirm `validate_manifest` accepts manifests with and without the field

## 4. Monitor scheduling and execution

- [x] 4.1 Extract a non-interactive path through `apps/celilo/src/services/health-runner.ts` — no FuelGauge, injectable logger, hard per-run timeout
- [x] 4.2 Reuse the existing `mapConcurrent` / `HEALTH_CHECK_CONCURRENCY` cap (health-runner.ts) in the monitor sweep — the primitive exists; the sweep does not yet (spec: `module-health-checks` → *Local execution with SSH for remote checks*, MODIFIED)
- [x] 4.2a Ensure a scheduled run does NOT transition module state; only `celilo module health` does (D15)
- [x] 4.3 Implement `runModuleMonitor` → `{ outcome, failingKeys, items }`, mapping `health_check` items to keys per D4
- [x] 4.4 Implement `runBuiltinMonitor` wrapping one `services/audit/*` check, producing `builtin:<check>/<target>` keys
- [x] 4.4a Implement the `health_coverage` built-in check: deployed modules with no enabled monitor, or no `health_check` hook at all (D15). Roster + monitors only — no remote contact.
- [x] 4.5 Map item status to severity per D6: `fail` → monitor severity, `warn` → warning, `pass` → no key
- [x] 4.6 Subscribe the monitor sweep to `timer.tick.5m` — `celilo alerts sweep`, registered as `celilo-alerting-sweep` when the first monitor is created
- [x] 4.7 Auto-create a monitor on deploy when the manifest declares an interval and none exists; never overwrite an operator-set interval
- [x] 4.8 Resolve a monitor's alerts when it is deleted or disabled
- [x] 4.9 Unit tests for group 4, including the *Run reports nothing failing* vs *SSH times out* distinction

## 5. Alert lifecycle

- [x] 5.1 Implement alert key construction and parsing (`module:<id>[/check:<name>]`, `builtin:<check>/<kind>:<target>`) as a pure module
- [x] 5.2 Implement reconciliation for a **successful** run: new keys → pending with `grace_until`; present keys → refresh `last_seen_at`; absent keys → resolved
- [x] 5.3 Implement reconciliation for an **errored** run: touch no item alerts, fire the module-level key (D5 — the rule that must not be got backwards)
- [x] 5.4 Grace window: `grace_until` set on create (`alerting/reconcile.ts`) + notify-time enforcement (`alerting/escalation.ts` `within_grace`)
- [x] 5.5 Implement ack (stops escalation, alert stays firing, records person and time)
- [x] 5.6 Implement silence (`silenced_until`, expiring, audited) as distinct from ack and suppression
- [x] 5.7 Implement resolution fan-out: all-clear to every route that received a notification; silence for alerts that never notified
- [x] 5.8 Unit tests covering every scenario in `specs/alerting/spec.md` — particularly the three *failed runs resolve nothing* cases

## 6. Suppression

- [x] 6.1 Build the topology resolver: alert key → ancestors, from `module_systems` (module→system→zone) — pure function, injectable rows
- [x] 6.2 Add the capability-provider zone edge: a firing alert on a module providing a zone-scoped capability suppresses that zone's alerts
- [x] 6.3 Guard: a provider's alert never suppresses itself or its own check items via the zone edge
- [x] 6.4 Guard: monitors marked `suppressible: false` are never suppressed by any edge
- [x] 6.5 Evaluate suppression at notify time, not fire time (S1)
- [x] 6.6 On un-suppression: set `unsuppressed_at`, set `awaiting_confirmation`, and recompute `next_escalation_at` from that moment (S2/S3)
- [x] 6.7 Clear `awaiting_confirmation` on the next **successful** run — still failing → eligible to notify; absent → resolve quietly
- [x] 6.8 Emit deploy `suppression_windows` at deploy start and close them at completion, including on failure
- [x] 6.9 Unit tests: six-modules-on-one-machine collapse, unrelated-machine non-suppression, self-suppression guard, deploy window open/close

## 7. Escalation

- [x] 7.1 Subscribe the escalation sweep to `timer.tick.5m`; select alerts with `next_escalation_at` due
- [x] 7.2 Re-check current state before acting — skip resolved, acked, silenced, suppressed, or awaiting-confirmation alerts
- [x] 7.3 Advance `escalation_step` and schedule the next step from the policy
- [x] 7.4 Apply the route severity floor; skip routes below it without consuming a step
- [x] 7.5 Broadcast a secondary's ack to everyone already notified — `acknowledgeAlert` returns the routes; the SEND is pending the inbound path
- [x] 7.6 Unit tests: self-resolve before next step, long-suppression restart-from-step-one, floor filtering

## 8. Quiet hours

- [x] 8.1 Implement the quiet-hours predicate against `people.timezone` — pure, injectable clock
- [x] 8.2 Defer delivery inside a window while letting escalation steps advance (D13)
- [x] 8.3 Deliver deferred notifications at window end, re-checking current state first
- [x] 8.4 Honour `escalation_policies.bypass_quiet_hours`
- [x] 8.5 Unit tests including *deferred alert resolves before the window ends* → neither page nor all-clear

## 9. CLI surface

- [x] 9.1 `celilo person add|list|remove|edit` — addressed by name, no UUIDs shown
- [x] 9.2 `celilo route add|list|remove|test`
- [x] 9.3 `celilo escalation-policy add|list|remove|edit`
- [x] 9.4 `celilo monitor list|enable|disable|set-interval|run`
- [x] 9.5 `celilo alerts list|ack|silence|resolve` (flat table + `--json`, D14)
- [x] 9.5a Add the observed-health column to `celilo module list`, derived from live alert state: healthy / failing(n) / suppressed / not observed (D15)
- [x] 9.6 Raise any missing required value as an event-bus interview question — no new direct stdin prompts (CLAUDE.md)
- [x] 9.7 Add every new command to `apps/celilo/src/cli/completion.ts`; `bun run test:completion` green
- [x] 9.8 Regenerate and install the zsh completion via `completions/install-zsh-completion.sh`
- [x] 9.9 Confirm the MCP tool surface picks the new commands up from `celilo commands --json` and its coverage test passes

## 10. Notification delivery

- [x] 10.1 Implement token mint/lookup/expire against `notification_deliveries`
- [x] 10.2 Implement outbound send: resolve escalation step → route → transport module → `send`, recording the delivery
- [x] 10.3 Render alert, all-clear, and interview message bodies (plain text, token included)
- [x] 10.4 Add the inbound receive poller to `apps/celilo/src/services/events-daemon.ts` — ~10s interval, persisted cursor, emits `notification.inbound.<transport>`
- [x] 10.5 Implement inbound authn: valid unexpired token **and** sender address matching the issuing route; unknown senders dropped and logged without reply
- [x] 10.6 Implement bare-token ack, and tokenless ack when exactly one alert is outstanding for that person
- [x] 10.7 Make inbound actions idempotent so at-least-once delivery is safe
- [x] 10.8 Unit tests: token-from-wrong-sender refused, expired token refused, unknown sender silent, double-processing harmless

## 11. Interview unification

- [x] 11.1 Notification responder: delivery decision, body composition, and `kind: 'interview'` token minting (`alerting/interview-responder.ts`); the bus subscription that invokes it is 11.2
- [x] 11.2 Publish the inbound reply via `bus.reply` against the waiting query — needs the responder attached to the bus as a long-running process
- [x] 11.3 **Refuse the `secret.required.*` family outright**; reply directing the operator to a terminal (D11)
- [x] 11.4 Enforce responder precedence — terminal wins when stdin is a TTY; notification responder is the headless fallback (D12)
- [x] 11.5 Unit tests: secret family never delivered, non-secret delivered, TTY precedence, token isolation between a concurrent alert and interview

## 12. Signal module

- [x] 12.1 Scaffold `modules/signal/` via `scaffold_module`, providing `notification`
- [x] 12.2 Ansible role: JVM + signal-cli + hardened systemd unit, JSON-RPC bound to the host's own address (untested against a live box — no linked Signal account yet)
- [x] 12.3 Secondary-device enrolment documented; `on_install` prints the exact `signal-cli link` command and QR instructions rather than pretending to automate a step that needs a human with a phone
- [x] 12.4 Implement `send` over signal-cli JSON-RPC
- [x] 12.5 Implement `receive` with a since-cursor
- [x] 12.6 Implement `health_check` covering daemon liveness and link validity, with a suggested interval
- [x] 12.7 Implement `on_backup` / `on_restore` covering the signal-cli registration/link state (R3 — identity loss is unrecoverable without it)
- [x] 12.8 Unit tests for the hooks; `validate_manifest` clean
- [x] 12.9 Update `apps/celilo/CELILO_CORE_MODULES.md` with the module and its `provides`

## 13. Verification

- [x] 13.1 Golden-file check: confirm no generator output changed (`UPDATE_GOLDEN=true` only if a change is intended and reviewed)
- [x] 13.2 Integration test: monitor → alert → suppression → escalation → ack → resolve, against an isolated test DB
- [x] 13.3 Integration test: errored run freezes item alerts and fires the module-level alert; recovery resolves correctly
- [x] 13.4 cele2e test: `e2e/tests/alerting.test.ts` — healthy module raises nothing; broken service names the failing check; degrading system resolves nothing; repair clears it. (One-page-per-machine collapse still needs a machines_reachable monitor in the topology — see D5 e2e note.)
- [x] 13.5 cele2e test: the deploy-interview path over a real transport (`e2e/tests/interview-over-transport.test.ts`) — deploys signal for real with the release tarball SERVED by the sim internet (never skipped), then asserts the derived `target_ip`, the unlinked account being reported failing, a question raised in one process being picked up by the responder in another, and the `secret.*` refusal. Requires an x86_64 host: `libsignal-client` ships x86_64 natives only, so the suite `skipIf`s on arm64 and logs the reason rather than showing a meaningless green (design D16b).
- [x] 13.5a Run `e2e/tests/signal-contract.test.ts` under cele2e — PASSES (37s). #412 fixed (detectTestDir now finds e2e/tests/); the daemon is addressed as `signal-cli.lab`, since e2e containers resolve through the internal resolver rather than Docker's embedded DNS.
- [x] 13.6 `bunx tsc --noEmit`, `bunx biome check`, full `bun test`, `bun run test:integration`, `bun run test:completion` all green

## 14. Documentation and follow-ups

- [x] 14.1 Operator guide: setting up people, routes, an escalation policy, and linking Signal
- [x] 14.2 Update `apps/celilo/CELILO_SUBSYSTEMS.md` with monitors, alerts, and the receive poller
- [x] 14.3 File a Forgejo issue: audit `on_install` hooks for verification logic that belongs in `health_check` (D3)
- [x] 14.4 File a Forgejo issue: dead-man's switch and periodic alert-path self-test (R8, deferred from MVP)
- [x] 14.5 File a Forgejo issue: `drizzle-kit generate` is unusable — `meta/0001_snapshot.json` and `0002_snapshot.json` both name `0000` as parent, and the journal has 16 entries against 3 snapshots, so generate errors on the collision and would emit migrations 0003–0015 as new. Migrations are hand-written today; nothing warns you of that.
