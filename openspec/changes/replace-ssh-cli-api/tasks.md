## Status

**~71% done (12/17 implementation tasks fully done; 3 partial, 2 not-done).** Archive candidate: **NO**.
Evidence:
- Wire protocol + serve + client + authz all shipped: `packages/core/src/protocol.ts:19`, `apps/celilo/src/api/serve.ts:107`, `apps/celilo/src/services/api-access.ts:145`.
- Interview bridge forwards ONLY the generic `interview.required.*.*` family; config/secret/ensure/aspect deferred as a follow-up: `apps/celilo/src/services/remote-responder.ts:49` (+ comment lines 10-12).
- `cancel` message and remote envelope-secret-set are unimplemented: `packages/core/src/protocol.ts:37` ("Slice 3+: CancelMessageSchema").

**Capabilities touched:** `remote-cli-api`

## 1. Wire protocol + core (shipped — verify)

- [x] 1.1 Versioned Zod tagged union covers `command`/`progress`/`log`/`result`/`error` — done: `packages/core/src/protocol.ts:19-114` (also `ready` handshake)
- [x] 1.2 `api-serve` dispatches a structured `command` with protocol-mode output + forwarded markers — DONE (superseded): dispatches via a child `Bun.spawn` of the CLI (non-TTY → protocol mode) rather than in-process `runCli(argv)`; markers forwarded by `translateOutputLine`, `apps/celilo/src/api/serve.ts:67-80`

## 2. SSH transport + client + authz (shipped — verify)

- [x] 2.1 `celilo api-serve --principal=<id>` runs as the sshd forced command — done: `renderAuthorizedKeys` emits `command="celilo api-serve --principal=…"`, `apps/celilo/src/services/api-access.ts:145-154`
- [x] 2.2 `celilo --remote <dest>` ships argv and renders `progress` through local `ProgressDisplay` — done: `packages/core/src/remote-client.ts:148-218`
- [x] 2.3 principal → grants → allow/deny per `command:subcommand`, deny-by-default — done: `grantsAllow`/`isAuthorized`, `apps/celilo/src/services/api-access.ts:64-73,129-137`
- [x] 2.4 `celilo api grant` / `api key new` enroll keys and manage `authorized_keys` — done: `apps/celilo/src/cli/commands/api.ts:26,136` + `handleApiAuthorizedKeys:126`

## 3. Interview bridge (mid-run interviews)

- [x] 3.1a Extend the protocol with `interview` / `answer` messages — done: `packages/core/src/protocol.ts:26-32,91-104`
- [ ] 3.1b Extend the protocol with `cancel` — not found; explicitly deferred (`packages/core/src/protocol.ts:37` "Slice 3+: CancelMessageSchema")
- [x] 3.2 For a run's duration, register a remote responder (`kind:'daemon'`) on the bus — done: `startRemoteResponder`, `apps/celilo/src/services/remote-responder.ts:45`; wired at `apps/celilo/src/api/serve.ts:98`
- [x] 3.3a Forward the generic `interview.required.*` family as `interview` messages — done: `apps/celilo/src/services/remote-responder.ts:49-69`
- [ ] 3.3b Forward the deploy families config/secret/ensure/aspect — not found; the responder watches only `interview.required.*.*`. Explicitly a follow-up (`remote-responder.ts:10-12`), matching CLAUDE.md's note that deploys with those prompts still need `/celilo-deploy`
- [x] 3.4 Support all `InterviewKind`s (`text`/`confirm`/`select`/`multiselect`) — done: `InterviewMessage` kind enum `packages/core/src/protocol.ts:94`; client renders all four, `packages/core/src/remote-client.ts:22-46`
- [x] 3.5 Carry the client's `answer` back via `bus.reply` with `replyFor` correlation (first-reply-wins) — done: `bus.emitRaw(...{replyFor})`, `apps/celilo/src/services/remote-responder.ts:68`; first-reply via `busInterview` `expect:'first'`, `apps/celilo/src/services/bus-interview.ts:268`
- [x] 3.6 On the client, drive a local responder on `interview` and send `answer` — DONE (superseded): client renders directly via clack (`defaultRenderInterview`) rather than a `TerminalResponder`, then sends `answer`, `packages/core/src/remote-client.ts:195-199`
- [x] 3.7 Handle questions raised mid-run identically to up-front ones — done: `void handleCommand(...)` fire-and-forget keeps the read loop consuming `answer` messages while the command runs, `apps/celilo/src/api/serve.ts:151-155`

## 4. Secrets + cancellation + audit

- [ ] 4.1 A secret interview carries only `{acknowledged}`; value never enters the events DB — PARTIAL: the bus secret-interview design already uses `{acknowledged}` (`SecretAck`, `apps/celilo/src/services/bus-interview.ts:144`), but the secret family is NOT bridged over the wire (see 3.3b), so the remote-API secret path isn't wired
- [ ] 4.2 A remote `secret set` uploads an envelope-encrypted blob straight to the encrypted store — not found (no envelope/secret-over-wire path in `apps/celilo/src/api/` or `remote-responder.ts`)
- [ ] 4.3 `cancel` aborts an in-flight command (Ctrl-C semantics) — not found (blocked on 3.1b; no `cancel` message/handling)
- [x] 4.4 Record who ran what, when, with what result — done: `audit()` writes `[api-audit] principal=… op=… decision=… exit=…` per attempt, `apps/celilo/src/api/serve.ts:33-38,93,101`

## 5. Verify

- [ ] 5.1 `bun test && bun run test:integration` — (manual/runtime — not verified here); unit tests exist: `apps/celilo/src/api/protocol.test.ts`, `apps/celilo/src/api/remote-client.test.ts`, `apps/celilo/src/services/api-access.test.ts`, `apps/celilo/src/services/remote-responder.test.ts`
- [x] 5.2a Authz grant/deny matrix (unit) — done: `apps/celilo/src/services/api-access.test.ts:21-45`
- [ ] 5.2b Forced-command round-trip over a real sshd — (manual/runtime — not verified here)
- [ ] 5.3 Drive a deploy that raises a mid-run ensure interview end-to-end over the API — (manual/runtime — not verified here); ALSO blocked: the ensure family isn't forwarded over the wire yet (see 3.3b)

## 6. Deferred (tracked, not v1)

- [ ] 6.1 Track a WSS/browser transport adapter (WebAuthn client auth) — Forgejo issue (tracking task — issue existence not verified here)
- [ ] 6.2 Track a dry-run/plan pass to batch most interviews up front — Forgejo #278 (tracking task — not verified here)
