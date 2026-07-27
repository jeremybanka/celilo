## Why

The only way to make celilo *do* something on celilo-mgr today is to SSH to the box
and run the `celilo` binary (`ssh peba@10.0.120.10 'sudo -u celilo celilo …'`). This
"SSH + run the binary" pattern is a de-facto API with poor characteristics: authz is
all-or-nothing (a shell login, not a per-operation grant), callers screen-scrape human
stdout, interviews can't survive a one-shot `ssh exec`, and streaming is a firehose of
ANSI bytes rather than discrete progress events.

celilo already has the two serialization seams an API needs — they just terminate at a
local pipe: `ProgressDisplay` **protocol mode** (execution → presentation) and the
event-bus **interview** (question → answer). The API is a network transport spliced into
these seams, keeping SSH's security characteristics by *using* SSH (a per-key forced
command, exactly like Forgejo `git push`), so no new inbound port is introduced.

**Partial-ship note:** Slices 1–2 (the wire protocol, `api-serve`, `celilo --remote`
client, SSH transport, and per-principal authz) have shipped (PR #297) — `celilo --remote
celilo-api@celilo-mgr <cmd>` runs non-interactive commands today. This change scopes the
**unshipped remainder**: the interview bridge (Slice 3, including mid-run interviews),
secret-over-the-wire handling, cancellation, and the deferred phase-2 (WSS/browser) and
pre-flight/plan enhancements.

**Overlap:** the shipped substrate of this change is what `celilo-mcp-service` (the
`celilo-mcp` MCP adapter) builds on — the MCP server drives celilo over this same
`runRemoteClient` transport. The `unified-management-no-ssh` change is unrelated SSH work
(banning raw SSH *inside module hooks*), not the operator→server API surface here.

## What Changes

- A versioned, transport-neutral message protocol (Zod tagged union: `command` |
  `progress` | `log` | `interview` | `answer` | `result` | `error` | `cancel`) carries a
  structured `argv` request and streamed output — never a shell string handed to `exec`.
- `celilo api-serve --principal=<id>` runs as the sshd **forced command** for an enrolled
  key, authorizes the requested `command:subcommand` against the principal's grants
  (deny-by-default), and dispatches into in-process `runCli(argv)` with `ProgressDisplay`
  forced to protocol mode.
- Principal + grant storage: a celilo DB table maps `principal → public key(s) → grants`;
  `celilo api grant <principal> --key <pubkey> --can <command:subcommand>` renders the
  forced-command line into the API account's `authorized_keys` (operator never hand-edits).
  `celilo api key new` generates a dedicated client-side keypair (private key never leaves
  the client).
- **Interview bridge (the core unshipped piece):** for a run's duration the server
  registers a remote responder (the reserved `kind:'daemon'` slot) on the bus, forwards
  every `*.required.*` family (config/secret/ensure/aspect/generic) as `interview`
  messages, and carries the client's `answer` back via `bus.reply`. Supports all
  `InterviewKind`s and questions raised **mid-run** identically to up-front ones.
- Secret values stay out-of-band even over the encrypted channel: a secret interview
  carries only `{acknowledged}`, and a remote `secret set` uploads an envelope-encrypted
  blob written straight to the encrypted store — no secret lands in the events DB.
- Cancellation: the client can abort an in-flight command (Ctrl-C semantics) via `cancel`.
- Auditability: who ran what, when, with what result.
- Deferred (tracked, not v1): a WSS/browser transport adapter (public-key client auth via
  WebAuthn as the browser analog of `authorized_keys`) and a dry-run/plan pass to batch
  most interviews up front.

## Capabilities

### New Capabilities

- `remote-cli-api`: a per-principal, deny-by-default, audited remote-execution API over
  SSH that dispatches structured `argv` into `runCli`, streams typed progress, and bridges
  the event-bus interview (including mid-run questions) to the connecting client.

### Modified Capabilities

<!-- none -->

## Impact

- `apps/celilo/src/api/protocol.ts` (new) — versioned Zod tagged-union wire schema.
- `apps/celilo/src/cli/index.ts` — `api-serve` handler; reuse `runCli(argv)` +
  `serverMode()` NDJSON framing idea.
- `packages/cli-display/src/progress-display.ts` — protocol-mode markers forwarded as
  `progress` messages.
- `apps/celilo/src/services/bus-interview.ts`, `responder-probe.ts` (`kind:'daemon'`) —
  the remote-responder bridge.
- New `celilo api grant` / `api key new` commands + a principal→key→grants DB table +
  managed `authorized_keys` lines.
- No new inbound port; rides the existing sshd (reconciles with the no-inbound-port
  build-bus decision).
