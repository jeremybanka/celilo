## 1. Retire --no-interactive

- [ ] 1.1 Drop the `--no-interactive` flag from `cli/command-registry.ts` and its parsing in `cli/commands/module-deploy.ts` / `cli/index.ts`
- [ ] 1.2 Remove `noInteractive` from `DeployOptions` and every downstream service that threads it (`services/module-deploy.ts`, `deploy-ansible.ts`, `deploy-terraform.ts`, `aspect-runner.ts`, `health-runner.ts`, `backup-restore.ts`, `build-stream.ts`, `config-interview.ts`)
- [ ] 1.3 Remove the `--no-interactive` usage in `test-utils/bus-responder.ts` and any e2e tests still passing it
- [ ] 1.4 Confirm the responder-liveness probe covers the fail-fast case the flag used to provide

## 2. Claude config-responder subagent

- [ ] 2.1 Write `~/.claude/agents/celilo-config-responder.md` subscribing to `config.required.*` / `secret.required.*` / `ensure.required.*`
- [ ] 2.2 It answers from manifest defaults, prior deploys, and stated intent; for secrets it confirms with the user before `module secret set`

## 3. Validation re-emit with bounded retry

- [ ] 3.1 On a winning reply that fails the var's `pattern`, re-emit the query with `previousError` and `attempt`
- [ ] 3.2 Bound retries (3) then fail with an actionable "responder kept replying with invalid values" error

## 4. Test-harness safety net

- [ ] 4.1 Detect a `config.required.*` pending beyond N seconds with no responder fixture and fail the test naming the missing fixture

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration`
- [ ] 5.2 e2e: a deploy with a `busResponder` fixture completes with no `--no-interactive` and no explicit `module config set`
- [ ] 5.3 Multi-responder race: two responders compete, first reply wins, loser sees the query is no longer pending
