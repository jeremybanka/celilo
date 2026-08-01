## Why

The Signal return leg had never worked, for any sender. Six alert tokens were issued and zero consumed; on 2026-07-31 the operator replied `ack BPRJEH` to a live page and `celilo alerts poll` reported `1 transport(s), 0 message(s), 0 acked` with both alerts still `FIRING`.

**The root cause is now known and half of it is fixed on main** (93e08a43). The deployed unit ran `daemon --http` with no `--receive-mode`, so signal-cli took its default of `on-start`, which registers a *strong* receive handler: a continuous receive thread plus `Manager.isReceiving()` permanently true. Every reply was drained off the Signal server by the daemon into an SSE stream nothing was attached to, and celilo's `receive` call was **refused outright** — `"Receive command cannot be used if messages are already being received."` `--receive-mode=manual` registers the handler as *weak*, and `receive` drains the server-side queue on demand, which is celilo's polling model. That flag has shipped, along with a typed receive outcome and a poll report that names failures and unheard messages.

What has **not** shipped is the part that turns a working ack path into an accountable one:

- **Inbound messages still leave no durable record.** `openspec/specs/notifications/spec.md` requires that "Each inbound message SHALL be emitted onto the event bus so downstream handling is ordinary subscriber logic." There are zero such emissions in the code. This is the requirement whose absence made the original failure invisible: a count in a poll report is not a record, so when acknowledgement broke there was nothing to inspect.
- **Collection still runs in the wrong process.** The same spec requires collection "from the long-running management process". It is registered as `handler: 'celilo alerts poll'` on `timer.tick.5m` (`monitors.ts:177`) and spawned per tick — the exact mechanism the original design rejected as too coarse for "I texted ack and nothing happened".
- **A module's daemon can still know something celilo cannot report.** The decisive evidence in this investigation was a `journalctl -u signal-cli` line reachable only by SSH.
- **One silent-discard path remains.** `receiveMessages` returns `[]` when the JSON-RPC result is not an array (`signal-rpc.ts:182`), so "the daemon returned something we do not understand" is still indistinguishable from "nothing arrived".

## What Changes

- Emit every inbound message onto the event bus as one `notification.inbound.<transport>` event, **before** interpretation, including messages that match no route, carry no recognised token, or come from an unknown sender.
- Move collection into the long-running management process as a short-interval loop, retiring the per-tick spawn on `timer.tick.5m`.
- Make acknowledgement a bus subscriber rather than the thing that reads the transport, so a bug in interpretation can no longer look like a bug in delivery.
- Add a read-only diagnostic surface — recent daemon logs for **any** deployed module, and what a transport returns — reachable without SSH. Read-only is load-bearing: a diagnostic that consumed inbound messages would become a second cause of the bug it exists to diagnose.
- Report anything unrecognised rather than discarding it, while keeping known non-replies (receipts, typing indicators, third-party transcripts) silent. Structure only — never message bodies.

## Capabilities

### New Capabilities

- `transport-diagnostics`: a read-only surface for observing a deployed module's actual behaviour — its recent daemon logs, and what a transport returns — without SSH to the host running it.

### Modified Capabilities

- `notifications`: the inbound-collection requirement is tightened so that a transport is not treated as pollable unless messages are retained until celilo collects them, collection runs where the chosen mechanism can work, and event-bus emission becomes a tested obligation rather than an aspirational sentence. Adds two requirements: an unreadable transport is reported distinctly from a quiet one, and an unrecognised payload is reported rather than discarded.

## Impact

- `apps/celilo/src/services/alerting/inbound-poller.ts`, `monitors.ts` — collection placement and event emission.
- `apps/celilo/src/services/alerting/inbound.ts` — acknowledgement becomes a subscriber.
- `modules/signal/scripts/signal-rpc.ts:182` — the remaining silent-discard path. Module change: manifest bump and republish.
- `packages/event-bus` — unchanged and must stay so: it is generic and must not learn what Signal is.
- Forgejo [#501](https://git.celilo.computer/celilo/celilo/issues/501) (this defect), [#460](https://git.celilo.computer/celilo/celilo/issues/460) (the parse bug underneath it), [#507](https://git.celilo.computer/celilo/celilo/issues/507) (identifier-form assumption, latent).

**Already shipped on main, not to be redone** (93e08a43): `--receive-mode=manual` in the unit template; `TransportReceive` as a typed outcome; `failures[]` and `unheard[]` on the poll report with `rejected`/`ignored` deleted rather than kept alongside; the e2e simulator corrected to refuse `receive` by default instead of answering unconditionally.

**Built but not merged**: the diagnostic surface exists on branch `module-log-tail` as `celilo module journal`.
