## 1. Shipped on main (93e08a43) — do NOT redo

- [x] 1.1 `--receive-mode=manual` in `signal-cli.service.j2`, with the unit comment marking it load-bearing
- [x] 1.2 `TransportReceive` typed outcome (`received` / `unidirectional` / `failed`) replacing the bare `catch {}` returning null
- [x] 1.3 `failures[]` and `unheard[]` on the poll report; `rejected`/`ignored` deleted rather than kept alongside (Rule 3.9)
- [x] 1.4 `celilo alerts poll` prints why, not just counts
- [x] 1.5 e2e simulator corrected to refuse `receive` by default instead of answering unconditionally — the reason the suite stayed green against behaviour the real daemon does not have
- [x] 1.6 signal manifest bumped and republished

## 2. Diagnostic surface — built on branch `module-log-tail`, not merged

- [x] 2.1 Read-only op reading ANY deployed module's daemon logs via the celilo API, no SSH (`celilo module journal`)
- [x] 2.2 Read-only PROVED by asserting on what reaches the remote shell: exact command match, only one remote command emitted, forbidden-token sweep against quote-blanked syntax
- [x] 2.3 MCP surface (generated from the registry via `READ_VERBS`)
- [x] 2.4 Tests including a queued message still pending after the diagnostic runs, and a non-transport module reaching its journal
- [ ] 2.5 Merge `module-log-tail` into this line of work
- [ ] 2.6 Server-side: `celilo api grant` needs `module:journal` on the RO principal before the MCP tool works against celilo-mgr
- [ ] 2.7 Regenerate the live zsh completion (`apps/celilo/completions/install-zsh-completion.sh`) — writes into the operator's home, so operator-run

## 3. Collection placement (Decision 4) — gated by 3.0

- [x] 3.0 GATE (Decision 6): measure whether a manual-mode `receive` generates a wide-area round trip to Signal on EVERY call. Do this BEFORE dropping the interval — at the current 5-minute tick the cost is ~288 calls/day and invisible; at ~10s it is ~8,600/day from a linked account that can be rate-limited or flagged
- [x] 3.0a ANSWERED: every poll IS a full authenticated-websocket connect/drain/disconnect (ReceiveHelper.receiveMessages, v0.14.6 lines 101/111). Taking the local-spool mechanism (signal-cli stays `on-start`; a same-host consumer holds the SSE over localhost and appends to a durable spool; the module's `receive()` drains the spool). Removes the latency-vs-traffic tradeoff rather than balancing it
- [x] 3.0b Recorded the measurement and the resulting choice IN `design.md` before writing interval code. "Manual mode already shipped" is explicitly NOT sufficient grounds to skip this — correct at 5 minutes does not imply correct at 10 seconds
- [ ] 3.1 Build the local spool: signal-cli stays `on-start`; a same-host consumer holds the SSE over localhost and appends to a durable spool; supervise with `Restart=always`
- [ ] 3.1a Change the signal module's `receive()` to drain the spool rather than call JSON-RPC `receive`; bump the manifest and republish signal alone
- [ ] 3.1b Revert `--receive-mode=manual` ONLY as part of 3.1/3.1a landing together — manual mode is what makes acks work today and must not be removed before the spool replaces it
- [ ] 3.1c Move collection into `celilo events run` as a ~10s `setInterval` (safe once polling is local)
- [ ] 3.2 Retire the `handler: 'celilo alerts poll'` registration on `timer.tick.5m` (`monitors.ts:177`); keep the command runnable by hand
- [ ] 3.3 Keep the persisted cursor semantics — a restart resumes rather than re-reads or skips
- [ ] 3.4 Test: collection runs on its own interval, not on the 5-minute tick

## 4. Inbound as event-bus records (Decision 4)

- [ ] 4.1 Emit `notification.inbound.<transport>` with `{senderAddress, body, receivedAt, messageId}` at the transport boundary
- [ ] 4.2 Emit BEFORE interpretation, for every message — unknown sender, no token, gibberish included
- [ ] 4.3 Keep `packages/event-bus` ignorant of Signal; the transport-specific part lives in `apps/celilo`
- [ ] 4.4 Verify `celilo events tail` shows a message that matches no route
- [ ] 4.5 Test: an unmatched message still produces an event

## 5. Acknowledgement as a subscriber (Decision 4)

- [ ] 5.1 Move `pollInbound`'s interpretation behind the inbound event; leave token/route logic unchanged (it is correct — it was never fed)
- [ ] 5.2 Keep at-least-once semantics: replaying an inbound event must stay idempotent
- [ ] 5.3 Test: an inbound event carrying a valid token acks; a replayed one does not double-ack

## 6. Close the last silent discard (Decision 5)

- [ ] 6.1 `receiveMessages` reports a non-array JSON-RPC result instead of returning `[]` (`signal-rpc.ts:182`)
- [ ] 6.2 Report unrecognised envelopes with their structure; keep receipts, typing indicators and third-party transcripts silent
- [ ] 6.3 Structure only — members present, sender, timestamp. Never body content
- [ ] 6.4 Test: an unrecognised payload is surfaced; a receipt is not; no test asserts a body reaching a log
- [ ] 6.5 Bump `modules/signal/manifest.yml`, republish signal ALONE (not the whole fleet), redeploy

## 7. Live verification — the only proof that counts

- [ ] 7.1 Fire a real page to the operator's route
- [ ] 7.2 Operator replies with the token from their own phone
- [ ] 7.3 Confirm `celilo alerts list` shows the alert `acked` with a non-null `acked_by`
- [ ] 7.4 Confirm the inbound message is visible in `celilo events tail`
- [ ] 7.5 Close #501 only after 7.3 and 7.4 — not on a green test suite

## 8. Housekeeping

- [x] 8.1 Delete the superseded `apps/celilo/designs/SIGNAL_INBOUND_EVENT_BUS.md`
- [x] 8.2 File the `destinationNumber ?? destination` identifier-form risk (#507)
- [ ] 8.3 Fold in the stale comment at `signal-rpc.test.ts` ("and sync messages" is false since the parse fix) while the file is open
- [ ] 8.4 `module logs` is read-only but is not in `READ_VERBS`, so it routes on the RW principal — worth its own issue, since changing it alters authz for an existing command
- [ ] 8.5 Update `CELILO_SUBSYSTEMS.md` for the diagnostic entry point
- [ ] 8.6 Changeset for the workspace packages touched; module changes are manifest bumps, not changesets
