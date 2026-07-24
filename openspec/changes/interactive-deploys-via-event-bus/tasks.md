## Status

**~44% done (4/9 implementation tasks).** Archive candidate: **NO**.
The user-facing `--no-interactive` deploy flag IS retired and the bus/probe path
is in place, but three of the "polish" items are unbuilt: the `noInteractive`
internal plumbing was never removed (only repurposed to `!isTTY`), the Claude
config-responder subagent does not exist, and the validation re-emit / bounded-
retry loop is declared-but-unimplemented.
Evidence:
- deploy flag gone: `apps/celilo/src/cli/commands/module-deploy.ts:19` ("there is no `--no-interactive` flag").
- `noInteractive` still threaded everywhere: `services/deploy-terraform.ts:31`, `deploy-ansible.ts:142`, `module-deploy.ts:759`, `build-stream.ts:22`, `aspect-runner.ts:110`, `health-runner.ts:48`, `backup-restore.ts:338`.
- re-emit fields declared but no logic reads them / no retry loop: `services/bus-interview.ts:88-90,230-232` (only payload fields; no `pattern.test`/retry loop in the 471-line file).

**Capabilities touched:** `bus-mediated-interview`

## 1. Retire --no-interactive

- [x] 1.1 Drop `--no-interactive` from the deploy CLI/parsing — done: deploy no longer parses it, `cli/commands/module-deploy.ts:19`. (The `backup` command keeps its own `--no-interactive` for cron, `cli/index.ts:743` — separate surface, out of scope.)
- [ ] 1.2 Remove `noInteractive` from `DeployOptions` and downstream services — NOT DONE. Still fully threaded through `deploy-terraform.ts:31`, `deploy-ansible.ts:142`, `module-deploy.ts:759/841/1116/1290`, `build-stream.ts:22/199`, `aspect-runner.ts:110/345`, `health-runner.ts:48/132`, `backup-restore.ts:338`. The flag was removed but the internal boolean survives, now derived from `!process.stdout.isTTY`.
- [x] 1.3 Remove `--no-interactive` usage in `test-utils/bus-responder.ts` and e2e tests — done: `bus-responder.ts:4` references it only in a doc-comment as "dropped"; `test-integration/deploy/validation.test.ts:5` notes the pre-stage-4 abort behavior was replaced. No test passes the deploy flag.
- [x] 1.4 Confirm the responder-liveness probe covers the fail-fast case — done: `services/responder-probe.ts` emits a short-timeout `responder.probe` query so non-TTY deploys fail fast when no responder is listening.

## 2. Claude config-responder subagent

- [ ] 2.1 Write `~/.claude/agents/celilo-config-responder.md` subscribing to `config/secret/ensure.required.*` — NOT DONE. File does not exist (`~/.claude/agents/celilo-config-responder.md` absent).
- [ ] 2.2 It answers from defaults/prior deploys/intent; confirms secrets before set — NOT DONE (no subagent).

## 3. Validation re-emit with bounded retry

- [ ] 3.1 On a reply failing the var's `pattern`, re-emit with `previousError` and `attempt` — NOT DONE. `previousError`/`attempt` exist only as payload type fields (`bus-interview.ts:88-90,230-232`); nothing writes or reads them, and there is no pattern-validation branch that re-emits.
- [ ] 3.2 Bound retries (3) then fail with actionable error — NOT DONE. No max-attempt bound or "responder kept replying with invalid values" error in the interview path (grep clean across `services/`/`cli/`; the `maxAttempts` in `module-subscriptions.ts`/`build-bus/fan-out.ts` is unrelated event-delivery retry).

## 4. Test-harness safety net

- [x] 4.1 Detect a `config.required.*` pending with no responder and fail naming it — DONE (superseded). Covered by two mechanisms: the `busResponder` fixture sets `onMissing: 'throw'` so a forgotten value fails the test loudly (`test-utils/bus-responder.ts:16-19`), and `responder-probe.ts` fails fast when no responder is attached at all. Note: not a dedicated "N-second pending" watchdog as literally worded.

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration` — (manual/runtime — not verified here)
- [ ] 5.2 e2e: deploy with a `busResponder` fixture completes with no flag / no `module config set` — (manual/runtime — not verified here)
- [ ] 5.3 Multi-responder race: first reply wins, loser sees query no longer pending — (manual/runtime — not verified here)
