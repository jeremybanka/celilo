## Status

**Implemented (21/22).** Only 5.4 (live verification against a running
server) is outstanding. Archive candidate: **NO** — not until 5.4 is done.

Task 0 is already done and is the reason the rest are sized as they are — see
`apps/celilo/src/services/bus-interview-park.test.ts`.

**Capabilities touched:** `remote-cli-api`

## 0. Prove the load-bearing claim (DONE — do not skip when re-reading)

- [x] 0.1 Demonstrate end-to-end that a real command parks on an unanswered interview and
      resumes when answered later by event id — done:
      `apps/celilo/src/services/bus-interview-park.test.ts`. A `module update` sweep sat
      3s on an unanswered confirm, stayed alive, then resumed and reported a `false` reply
      as a genuine decline. **This is why the design carries no checkpointing work.** If
      this test is ever deleted or weakened, the rest of this change is mis-sized.
- [x] 0.2 Establish that `events list-pending` cannot observe a parked interview (it reads
      `deliveries`, not `events`) — done: same file, second test. This is why §4 exists.

## 1. Stop consuming the query

- [x] 1.1 Remove the `{error}` bus reply from `remote-responder.ts` — when `ask` rejects,
      emit nothing and leave the query unanswered
- [x] 1.2 Remove `InterviewReply.error` / the `InterviewUnansweredError` throw path in
      `askInterview` that it feeds (`bus-interview.ts`), now that no error reply arrives.
      Keep the `responder-probe` no-responder throw — that is a different case (nobody is
      listening at all) and must still fail fast
- [x] 1.3 Rework `module update`'s unanswered branch: with the command parking instead of
      throwing, the sweep no longer sees `InterviewUnansweredError` from this path. Keep
      the declined/unanswered/abandoned distinction in the summary
- [x] 1.4 Delete the now-dead assertions in `module-update.test.ts` /
      `remote-responder.test.ts` that assert on the error reply — per Rule 3.9, remove the
      old path rather than leaving it as a fallback

## 2. Session lifetime

- [x] 2.1 Session registry in `api-serve`: session id → child, principal, started-at,
      parked-on query id, output ring buffer
- [x] 2.2 Keep the child alive when the transport closes; stop `runRemoteClient` from
      killing a session that is parked rather than finished
- [x] 2.3 Buffer output produced while no client is attached, so an attaching client sees
      what it missed rather than only what follows
- [x] 2.4 TTL + reaper: expire parked sessions, answer the outstanding query as
      `abandoned`, release the child and any module-operation lock, retain the record

## 3. Protocol + clients

- [x] 3.1 `blocked` server message (session id, query event id, question) in
      `packages/core/src/protocol.ts`
- [x] 3.2 `attach` client message; authorize against the session's owning principal
- [x] 3.3 Finish `cancel` (deferred at `protocol.ts:37`) — a parked session needs a
      deliberate abandon, not only a timeout
- [x] 3.4 `runRemoteClient` handles `blocked`: return it to the caller rather than
      waiting; `--remote` on a TTY should instead keep waiting, since a terminal operator
      *is* a decider
- [x] 3.5 MCP: return `{blocked, sessionId, eventId, question}` from a parked tool call,
      and add an attach tool to collect the outcome. `answers` (PR #607) stays the
      short-circuit for a caller that already knows

## 4. Observability

- [x] 4.1 `celilo events list-unanswered` — query events with no correlated reply, with
      scope/key, age, and blocked session id. Add tab completion (`completion.ts` +
      `bun run test:completion`)
- [x] 4.2 Correct `events reply`'s doc comment, which currently sends operators to
      `events tail --type '…'` to find questions by hand
- [x] 4.3 Expose it as an MCP tool so a driver can find what it is blocked on without a
      shell

## 5. Gates

- [x] 5.1 **Recurrence gate:** a test asserting `list-unanswered` is **non-empty** while a
      command is parked on an unanswerable question. This is the assertion that would have
      caught both the original fabricated-decline bug and PR #607's blind spot
- [x] 5.2 A test that a parked session survives its client disconnecting, and that an
      attaching client receives the buffered output and the terminal result
- [x] 5.3 A test that an expired session reports `abandoned` — and specifically not
      `operator declined`. **Watch this one red before believing it.** The reaper is the
      only thing standing between a parked session and the 20-day module-operation lock
      outage repeating; a reaper nobody has seen fire is decorative. Drive a session to
      expiry deliberately and watch the assertion fail without the reaper, exactly as the
      #607 gates were watched red
- [ ] 5.4 Live verification (cannot be unit-tested): drive a real MCP session into a park,
      answer it out-of-band, confirm the session survives and the command completes. Note
      this also settles whether #607 fixed the #606 wedge, which is still inference from
      ordering
