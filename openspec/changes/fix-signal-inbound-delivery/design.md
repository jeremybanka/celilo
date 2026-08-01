## Context

Verified live 2026-07-31: the operator replied `ack BPRJEH` to a firing alert; `celilo alerts poll` reported `1 transport(s), 0 message(s), 0 acked`; both alerts stayed `FIRING`. This was after the note-to-self parse fix was deployed and VERIFIED, and after `celilo module health signal` passed both `daemon_responding` and `account_linked` against the same HTTP endpoint. Transport up, account linked, route address identical to the account number — and still nothing arrived.

### How signal-cli 0.14.6 actually behaves

Verified by running the real daemon in a container, reading its published JSON schemas, and reading its source. Restated here so this document stands alone:

| behaviour | fact |
|---|---|
| JSON-RPC endpoint | `POST /api/v1/rpc` |
| errors | JSON-RPC `error` member arrives inside an **HTTP 200** |
| `receive` | a real JSON-RPC method, takes `account` |
| `listAccounts` | real; returns a bare array |
| SSE stream | `GET /api/v1/events` → `text/event-stream`, event name `receive` |
| health | `GET /api/v1/check` → 200, no account needed |
| receive modes | `--receive-mode` ∈ {`on-start` (default), `on-connection`, `manual`} |

The decisive detail is what the modes do to the *handler*. `on-start` registers a **strong** receive handler (`DaemonCommand.java:78, :114`), which starts a continuous receive thread and makes `Manager.isReceiving()` permanently true (`ManagerImpl.java:1494-1501, :1567`). Two consequences compose: every message is drained off the Signal server into an SSE stream, and any `receive` call is **refused outright** with `"Receive command cannot be used if messages are already being received."` (`ManagerImpl.java:1605` → `ReceiveCommand.java:125`).

`--receive-mode=manual` registers the handler as **weak**: no receive thread, `isReceiving()` false, and `receive` drains the server-side queue on demand — celilo's polling model.

Only one thing about this transport is genuinely unverifiable in an automated test: delivery to a physical phone, because CDSI/SVR2 use SGX remote attestation whose purpose is to make substitution impossible. Everything above was reachable by reading open source. That distinction matters and is revisited in Decision 2.

### What was wrong, and what is now fixed

Three defects composed. The first two are fixed on main (93e08a43); the third is what remains.

1. **The daemon was started in a mode that refuses celilo's read.** The unit ran `daemon --http` with no `--receive-mode`. **Fixed:** `--receive-mode=manual`, with a comment in the unit marking it load-bearing rather than a tuning knob.
2. **The refusal was swallowed.** `makeReceiver` ended in a bare `catch {}` returning null, so a *refused* read reported the same `0 message(s)` as a transport nobody had replied on — while `send` and every health check kept passing. A health check that proves the daemon answers structurally cannot see a read being rejected by a daemon that is otherwise perfectly healthy, and the swallowed error text was the only place the reason existed anywhere in the system. **Fixed:** `TransportReceive` is a typed outcome (`received` / `unidirectional` / `failed`), the report carries `failures[]` and `unheard[]` — the latter naming the sender and why each message was discarded — and the old `rejected`/`ignored` counters were deleted rather than kept alongside.
3. **Inbound leaves no durable record, and collection runs in the wrong process.** Unfixed. This is what this change is now about.

The parse bug fixed earlier (a note-to-self arrives as `syncMessage.sentMessage`, never `dataMessage`) was real and sat *underneath* all of this: the parse was correct and had simply never been reached, because the RPC never returned an envelope to parse.

### The inbound path that was already specified

`openspec/specs/notifications/spec.md` already requires collection "from the long-running management process", and that "Each inbound message SHALL be emitted onto the event bus so downstream handling is ordinary subscriber logic."

```
   celilo-mgr — events daemon (already supervised)
     ├── dispatcher loop
     ├── timer ticks
     └── receive poller  ← ~10s, plain setInterval
                │  calls receive() on every bidirectional transport
                ▼
   signal module's container — signal-cli daemon
```

Three numbers are easy to conflate: the receive poller's **~10s** interval (the one that matters); the dispatcher's **1s** bus-delivery loop (`--poll-ms 1000`, unrelated); and the **5-minute** `timer.tick.5m`. There is no 5-second interval anywhere.

That daemon runs **on celilo-mgr (10.0.120.10)** as the systemd *user* unit `celilo-events.service`, owned by the `celilo` user:

```
ExecStart=/usr/local/bin/celilo events run --poll-ms 1000 --concurrency 4
Environment=EVENT_BUS_DB=/var/celilo/events.db
Restart=on-failure
```

So the poller, the event bus, and the acknowledgement subscriber are all the same host and the same supervised process — celilo-mgr reaching *out* to the transport. The signal container is a separate system at 10.0.120.11. Both sit in the **secure-mgmt** zone on vlan 120; neither is in `dmz`, and no traffic on this path crosses a firewall-segmented tier.

What was actually built diverged on both counts: collection is registered as `handler: 'celilo alerts poll'` on `timer.tick.5m` (`monitors.ts:177`) and spawned per tick by `Bun.spawn` (`dispatcher.ts:237`) — the exact mechanism the design rejected as too coarse — and there are zero event emissions.

### The path a reply takes

Steps 1–7 work today. Steps 8–12 are what this change builds.

```mermaid
sequenceDiagram
    autonumber
    participant P as Operator's phone
    participant S as Signal servers<br/>(durable queue)
    participant D as signal-cli daemon<br/>signal 10.0.120.11
    participant R as receive poller<br/>celilo-events.service
    participant B as event bus (SQLite)<br/>celilo-mgr 10.0.120.10
    participant A as ack subscriber
    P->>S: reply "ack BPRJEH" (note-to-self)
    Note over S: HELD. In manual mode the daemon never<br/>fetches on its own — celilo may be down<br/>for hours and nothing is lost.
    R->>D: POST /api/v1/rpc {receive, account} — setInterval ~10s
    D->>S: fetch + ack
    S-->>D: envelope
    D-->>R: syncMessage.sentMessage<br/>(a note-to-self is never a dataMessage)
    Note over R: extractReply: destination == linked account ✓
    R->>B: emit notification.inbound.signal
    Note over B: Emitted BEFORE interpretation, for every<br/>message — unknown sender, no token,<br/>gibberish included. celilo events tail.
    B->>A: dispatch delivery
    Note over A: token BPRJEH matched to route;<br/>delivery consumed (single-use)
    A->>A: alert → acked, acked_by = peba
    A-->>D: broadcast "someone has it" to other paged routes
```

The same diagram with zone boundaries drawn explicitly, as editable draw.io: [`inbound-ack-path.drawio`](./inbound-ack-path.drawio) ([PNG](./inbound-ack-path.drawio.png), [SVG](./inbound-ack-path.svg)).

![Signal inbound acknowledgement path](./inbound-ack-path.drawio.png)

Two things this makes visible. First, step 2 is where durability lives: in manual mode the message is *Signal's* to store until celilo asks, so an outage anywhere to the right of it delays acknowledgement rather than losing it. Second, the event is emitted at step 8 — before any interpretation — so if acknowledgement later goes wrong, the record of what actually arrived already exists and the two failures cannot be confused.

## Goals / Non-Goals

**Goals**

- Every inbound message is on the event bus, including ones matching nothing.
- Collection runs in the long-running management process, at an interval suited to interactive acknowledgement.
- A module's daemon logs are reachable through celilo, without SSH.
- Nothing unrecognised is discarded silently.

**Non-Goals**

- Re-deciding *whether* manual mode works. It does, and the reasoning is recorded above so it is not relitigated. What is **not** settled is what a poll costs at the interval this change wants — see Decision 6.
- Changing secondary-device enrolment. Signal blocks VOIP registration, so the transport links to an existing account. Not reopened.
- Widening inbound handling generally. A sync transcript counts as a reply only when its destination is the linked account itself.
- A bespoke module debug hook — see Decision 3.

## Decisions

### Decision 1 — The original failure was categorical, not a race

Worth preserving because it is the thing everyone's intuition gets wrong first. The question raised in review was whether some process on the signal machine could not be trusted to *store* messages, and whether a dispatcher checking in every few minutes let something get dropped in between.

Neither. Under `on-start` there was no store to read late: the daemon fetched on arrival, acked the message off Signal's servers, and pushed it to a stream nobody held — and then refused celilo's read outright. Polling every second would have failed exactly as completely as polling every fifteen minutes. "Poll more often" and "persist a better cursor" were both non-fixes.

### Decision 2 — Read the source before proposing to probe the fleet

An earlier draft of this document proposed a **live probe against the fleet** as a hard gate: hold the SSE stream open, send a note-to-self, restart in manual mode, observe. It framed the choice between receive modes as settleable only by observation.

That was wrong, and the record is kept here because the mistake is instructive. The answer was in `DaemonCommand.java`, `ManagerImpl.java` and `ReceiveCommand.java` — open source, readable in an afternoon, and *more* conclusive than a probe would have been, because it explains **why** rather than only what. Reading it produced the exact refusal message, which is the detail that turned a plausible theory into a diagnosis.

Worse, the same draft quoted the prior design note establishing that signal-cli's contract is "fully verifiable" and that describing such uncertainty as inherent was "unchecked recall dressed up as a property of the problem" — and then proposed a probe anyway. Citing a lesson is not the same as applying it.

**Standing rule for this area:** when behaviour of a dependency is in question and that dependency is open source, read the source first. Reserve live probing for what is genuinely unobservable otherwise — here, only delivery to a physical phone.

### Decision 3 — No bespoke module debug hook; a general read-only surface instead

Adding a module hook was rejected: the hook-name type is a **closed union**, so a new name means changing the capabilities package, the hook types, and the manifest contract, then republishing every module that bundles capabilities — a fleet-wide blast radius for one module's debug surface.

Instead, a read-only operation for reading **any** deployed module's recent daemon logs. Built general from the start: the gap it closes — a module's daemon knows something celilo cannot report — is not specific to this transport. The decisive evidence in this whole investigation was a `Received sync sent message` line reachable only by SSH.

Read-only is load-bearing: a diagnostic that consumed inbound messages would steal the very replies the collection path needs, turning the debugging tool into a second cause of the bug. That property must be *proved* by asserting on what reaches the remote shell, not asserted in a comment.

### Decision 4 — Collection returns to the long-lived daemon, and every message becomes an event

Restore both specified properties. The receive poller becomes a `setInterval` inside the already-supervised events daemon at ~10s, replacing the per-tick spawned process. Each inbound message is emitted as one `notification.inbound.<transport>` event **before** interpretation, and for every message — unknown sender, no token, gibberish included.

A per-transport event type lets subscribers wildcard `notification.inbound.*` while keeping the generic bus package ignorant of what Signal is.

Acknowledgement then becomes an ordinary subscriber rather than the thing that reads the transport, so a bug in interpretation can no longer masquerade as a bug in delivery. The event bus is the system of record for inbound; a count in a poll report is not a record, and its absence is precisely why the original failure had no evidence to inspect.

### Decision 5 — Nothing unrecognised is discarded silently

The `unheard[]` array now on the poll report covers messages that were read and then discarded, with a reason each. One gap remains: `receiveMessages` returns `[]` when the JSON-RPC result is not an array (`signal-rpc.ts:182`), so "the daemon returned something we do not understand" is still indistinguishable from "nothing arrived".

The distinction that makes this workable is **known-and-ignored versus unrecognised**:

- **Known non-replies stay silent** — delivery receipts, typing indicators, read receipts, and sync transcripts addressed to a third party. These are understood, expected, and constant; reporting them would bury the thing worth seeing.
- **Anything unrecognised is reported** — a result that is not an array, an envelope carrying none of the known message members, a shape that does not match the contract. With enough to diagnose: which members were present, the sender, the timestamp, and a truncated raw form.

**Message bodies are not logged.** The send path already refuses to log bodies, because an interview answer or alert detail may carry more than belongs in a log, and the same restraint applies inbound. Dump the *shape*, not the content. Nobody needed the body to find this bug; they needed to know a message had arrived in a form nothing understood.

### Decision 6 — The collection interval is gated on what a poll actually costs

`--receive-mode=manual` shipped on the strength of *does it work*. It does. It answered nothing about *what it costs at the frequency this change wants*, and those are different questions that this document previously conflated by treating "shipped" as "settled".

In manual mode a `receive` call drains the server-side queue **on demand**, which means each call is a wide-area round trip to Signal's infrastructure from a linked device. Today that is invisible because collection runs on the 5-minute tick. Task 3.1 drops the interval to ~10s, and that is precisely what would expose it:

| | calls/day to Signal | ack latency |
|---|---|---|
| manual polling @ 5 min (today) | ~288 | up to 5 minutes — too slow, and the thing this change exists to fix |
| manual polling @ ~10s (task 3.1) | ~8,600 | good |
| local spool on the signal host | **0** | good, and can go tighter than 10s at no additional cost |

The structural point: under manual polling, **ack responsiveness and wide-area traffic trade directly against each other**. Making acknowledgement fast means hammering somebody else's infrastructure from an account that can be rate-limited or flagged, and the failure mode of that is the account going quiet — which is the same silent failure this whole change exists to eliminate, arriving by a new route.

The alternative removes the tradeoff rather than balancing it. **A local spool**: signal-cli stays in its default `on-start` mode and keeps the single persistent connection it normally maintains; a consumer on the *same host* holds the SSE stream over localhost and appends each message to a durable spool; the module's `receive()` drains the spool instead of calling JSON-RPC. celilo then polls locally, as often as it likes, at zero wide-area cost.

Its costs are real and should not be minimised: a consumer process, a spool, and supervision on the signal host; a module-code change to `receive()` rather than a one-line unit flag; and a residual lossy window if the local consumer dies while signal-cli keeps draining — small behind `Restart=always`, but not zero, where manual mode has none because the queue is Signal's.

**The gate:** before task 3.1 drops the interval, measure whether a manual-mode `receive` generates wide-area traffic on every call. If it is cheap, keep manual polling — it is one flag and already shipped. If every poll is a round trip, take the spool, because the tradeoff it removes is the one this change is trying to buy.

#### MEASURED 2026-08-01 — every poll is a full connection

Answered by reading signal-cli's source at the deployed version rather than by observing the fleet, per Decision 2. `ReceiveHelper.receiveMessages()` at tag **v0.14.6** — byte-identical to `master`, 14727 bytes, so this is not a master-versus-release discrepancy:

```java
final var signalWebSocket = dependencies.getAuthenticatedSignalWebSocket();
…
signalWebSocket.connect();                       // line 101
signalWebSocket.registerKeepAliveToken("receive");
try {
    receiveMessagesInternal(signalWebSocket, timeout, maxMessages, handler, queuedActions);
} finally {
    …
    signalWebSocket.removeKeepAliveToken("receive");
    signalWebSocket.disconnect();                // line 111
    …
}
```

Every `receive` opens an **authenticated websocket, drains, and closes it** — a full connect/teardown per call, not a read on a socket that was already open. The persistent authenticated socket that exists elsewhere in `ManagerImpl` is not what this path uses.

So the cost is worse than "a round trip": it is connection establishment and authentication, ~8,640 times a day, from an account that is a linked device rather than a server. That is the shape of thing that gets throttled or flagged, and the symptom of losing that bet is the transport going silent.

**Decision: take the local spool for the fast path. Do NOT drop the interval on manual polling.**

Two things this does *not* mean. Manual mode is not wrong and is not to be reverted — at the current 5-minute cadence it is ~288 connections a day, comparable to a phone reconnecting, and it is what makes acknowledgement work at all today. And the spool is not required for correctness — it is required for *responsiveness*, because it is the only one of the two that lets acknowledgement be fast without buying the traffic.

Deliberately NOT a reason to defer: "manual mode already shipped, so the mechanism is decided." That reasoning is what deleted this comparison from an earlier draft of this document. A shipped mechanism that is correct at one interval is not thereby correct at an interval thirty times tighter.

## Risks / Trade-offs

- **The acknowledgement path shares a process with deploy-hook dispatch.** Putting the receive poller inside the events daemon buys "no new process", but the 3am path and the machinery it reports on then have the same fate: if that daemon wedges — a known enough failure mode that `events repair` and a `stuckRunningCount` metric exist for it — acknowledgement stops, and the component that would report it is the one that stopped. The same shape as the defect fixed here: the alarm sharing fate with the thing it watches. Splitting into a second supervised process has its own cost and is not proposed, but the liveness of the ack path should be observable from somewhere that is not the events daemon.
- **Manual mode depends on upstream behaviour we do not control.** If signal-cli changes how manual mode handles retention, this breaks — and it must break loudly, which is what the typed outcome and the diagnostic surface are for.
- **Making acknowledgement fast may buy a rate-limit problem** (Decision 6). Under manual polling the two trade directly, and the failure mode — a linked account throttled or flagged for ~8,600 daily fetches — presents as the transport going quiet, which is the same class of silent failure this change exists to remove. Gated rather than assumed.
- **`extractReply` compares `destinationNumber ?? destination` against an E.164 account number.** A future signal-cli emitting only a UUID/ACI destination would silently drop replies again — the same silent-drop shape as this defect. Tracked as its own issue.

## Migration Plan

1. Land the diagnostic surface — it is what makes every later claim checkable.
2. Move collection into the events daemon; emit inbound events; make acknowledgement a subscriber.
3. Close the remaining silent-discard path in `receiveMessages`; bump the signal module's manifest, republish that module alone, redeploy. Module scripts reach celilo-mgr via `module update`; no `.deb` is involved.
4. Verify live: the operator replies to a real page, the alert moves to `acked`, and the message is visible in `celilo events tail`. Offline tests prove parsing; only a live reply proves the system.

## Open Questions

None outstanding.
