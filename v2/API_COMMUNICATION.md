# API Communication — replacing the SSH/CLI "API"

> Status: **DRAFT for review.** This is a design sketch, not an approved plan.
> Add inline `<!-- COMMENT ... -->` notes and we'll iterate per the
> Comment Review Workflow.

## Context

Today, the only way to make celilo *do* something on `celilo-mgr` is to SSH to
the box and run the `celilo` binary:

```
ssh peba@10.0.120.10 'sudo -u celilo celilo module deploy caddy ...'
```

This "SSH + run the binary" pattern is a de-facto API. It works, but it's a poor
programmatic interface, and we want to replace it.

### Why move off SSH/CLI-as-API

- **AuthN/AuthZ is all-or-nothing.** SSH access = a shell on the host. There is
  no way to grant "may deploy modules but may not read secrets." The unit of
  permission is *login*, not *operation*.
- **No structured contract.** Callers screen-scrape stdout. Any change to
  human-facing output silently breaks them. There is no typed request/response.
- **Interviews don't survive a one-shot `ssh exec`.** Interactive prompts need a
  PTY driven like a human — brittle, and exactly what the event-bus interview
  system was built to avoid.
- **Streaming is a firehose of terminal bytes** (ANSI included), not discrete
  progress events a client can render however it likes.
- **It couples the client to SSH credentials + host reachability**, instead of a
  narrow, auditable API surface.

We agree this is worth doing.

## Vision / mental model

> Run the CLI locally, except instead of executing locally it executes on
> `celilo-mgr` and streams all output back. Interviews are fully supported.

The right framing is a **remote-execution protocol**, not "a REST endpoint per
command." It has three concerns:

1. A **command channel** — client submits `argv`, server runs it.
2. A **streaming output channel** — server → client progress/log events.
3. An **interview channel** — *bidirectional*: server → client questions,
   client → server answers.

Plus a cross-cutting concern: **authN/authz per operation.**

## The load-bearing insight: celilo already has both serialization seams

This is **not** a greenfield "build an API for the CLI." celilo already has the
two boundaries an API needs; they just terminate at a local pipe today instead
of a network socket.

| Seam | Existing mechanism | Where |
|---|---|---|
| Execution → presentation | `ProgressDisplay` **protocol mode** — emits `[progress:start]`, `[progress:push]`, `[progress:done]`, `[progress:fail]` line markers when stdout isn't a TTY | `packages/cli-display/src/progress-display.ts` (`DisplayMode = 'render'\|'protocol'\|'auto'`) |
| Question → answer | Event-bus interview: `bus.query('*.required.*', …, {timeoutMs:0})` ⇄ responder `bus.reply` (`replyFor` correlation, first-reply-wins) | `apps/celilo/src/services/bus-interview.ts`, `packages/event-bus` |

There is even a **reserved-but-unbuilt responder kind** — `kind: 'daemon'` in
the `responder.probe` enum (`apps/celilo/src/services/responder-probe.ts`) — an
explicit slot for a remote/out-of-process responder.

**So the API is a network transport spliced into these two seams.** We do not
invent a new command model. The clean entry point already exists:

```ts
// apps/celilo/src/cli/index.ts
export async function runCli(argv: string[]): Promise<CommandResult>
```

and there's already a JSON-line request/response protocol used by tests
(`serverMode()` / `CLI_SERVER_MODE` over stdin/stdout) that models the shape.

### Symmetry that makes the client trivial

The *same* `celilo` binary becomes the remote client. With `--remote <host>`
(or `CELILO_REMOTE=...`), instead of dispatching `runCli` locally it:

- ships `argv` over the wire,
- renders streamed protocol markers through the **local** `ProgressDisplay` in
  `render` mode (so the operator sees the normal TUI/FuelGauge), and
- answers interviews by driving the **local** terminal-responder with the
  questions forwarded from the server.

The execution happens remotely; the *presentation and interview* happen locally.
That's exactly the vision, and it falls out of the existing seams.

## Requirements

### Functional

1. **AuthN + AuthZ per operation.** Identify the caller; authorize the specific
   command (not just "logged in"). Deny-by-default (Standards Rule 6.4).
2. **Submit a command** as a *structured, validated* message — an `argv` array
   or a typed `{command, subcommand, args, flags}` object, **never a shell string
   handed to `exec`** — dispatched into the in-process `runCli(argv)` (the same
   dispatcher the local CLI uses). No shell, no string interpolation → no
   injection, nothing clumsy.

3. **Be interviewed.** Forward every `*.required.*` family (config / secret /
   ensure / aspect / generic `interview`) to the client; carry the client's
   answer back to a responder that calls `bus.reply`. Must support all
   `InterviewKind`s: `text` / `confirm` / `select` / `multiselect`. Aspect-consent
   (allow-aspect) is included — it's the `aspect` family listed above. **Interviews
   can arrive *mid-run*, not only up front** — see "Mid-run interviews" below.
4. **Stream status back.** Forward progress/log markers and the final
   `CommandResult` as discrete typed messages.
5. **Cancellation.** Client can abort an in-flight command (Ctrl-C semantics).

### Non-functional

6. **Typed contract** — a versioned message schema (Zod at the boundary, per
   Rule 3.7), not screen-scraping.
7. **Secrets never transit in the clear.** Secret *values* must not flow over a
   plaintext channel, and ideally never land in the events DB (today the
   responder writes them out-of-band and only replies `{acknowledged:true}`).
   A remote secret-set needs its own encrypted path — see Open Questions.
8. **Auditability** — who ran what, when, with what result.
9. **TS-to-TS friendly** — both ends are Bun/TypeScript; we can share types
   directly without a codegen toolchain unless we choose otherwise.

## Mid-run interviews are real — and mostly (not entirely) pre-flightable

**Confirmed:** interview questions can be raised *during* a deploy, discovered
inside hook execution — not only collected up front. The chain:

- `packages/capabilities/src/dns-registrar.ts` — `registerHost({fqdn})` with an
  FQDN whose domain isn't in the provider's managed `domains` throws
  `MissingProviderInputError(registrar, "managed_domain", fqdn)`.
- `apps/celilo/src/hooks/executor.ts` (~L494) catches it mid-hook and returns a
  `missingProviderInput` marker.
- `apps/celilo/src/services/module-deploy.ts` (~L159) `runHookWithEnsureRetry`
  loops: run hook → on `missingProviderInput`, run `interviewForEnsureInputs(...)`
  (a mid-deploy interview), optionally `redeploy_self` the provider, retry the
  hook; it even guards against circular ensures.

**Design decision (agreed): (A) model a deploy as a live interactive session.**
The streamed protocol carries a question arriving mid-run identically to one
asked up front — the web UI pops an inline/modal prompt and the deploy continues.
No new backend machinery. A pre-flight/plan phase (**B**) is a *later*
enhancement, not v1. A is the floor; B is an optimization on top.

### Is mid-run discovery *intrinsic*? Mostly no.

An earlier framing called these questions "intrinsically execution-only." That
was too strong. Most ensure-gaps are **pure checks against celilo's own declared
state**, decidable by a side-effect-free *plan* pass:

- **Unmanaged domain** (the motivating example) — a pure longest-suffix match of
  the FQDN against the provider's `domains`. No side effect needed to know.
- **Missing required config / secret** — a presence check.
- **Missing capability *provider*** — already checked *before* execution today
  (`executor.ts` ~L306: "Install a module that provides …").
- **Missing ensure input the provider hasn't been told yet** — a DB state check.

Genuinely **execution-only** (a plan pass can't know without doing the side
effect) is a narrow residue:

- Live responses from real external calls: "username taken", quota/rate-limit,
  "region unavailable", a provider rejecting a value only at apply time.
- Known-after-apply values (a provisioned IP/ID/token) — but these feed
  *automatic* capability wiring, **not human interviews**.
- Failures a service only exhibits once it starts — health-check territory, not
  interview territory.

A plan pass could therefore surface **most** human questions before deploying; it
can't *guarantee* zero mid-run questions.

### How hard is a plan / pre-flight pass (B)?

Medium-to-large, but architecturally clean and **not greenfield** (a
pre-execution capability-provider check and the `generate` step already run
before apply). The right shape is **not** a parallel `on_preinstall` hook (drift
risk — two authoring surfaces that fall out of sync — plus double authoring), but
a **dry-run / plan mode threaded through the *existing* hooks**: the framework-
**injected capabilities** (`registerHost`, secret access, ensure) get a plan
branch that **records** the requirement instead of performing the side effect and
interviewing. Run every hook in plan mode → collect all `MissingProviderInputError`s
→ one batched interview → then the real run. This is precisely Standards **Rule
10.4** (separate planning from execution) and the Terraform `plan`/`apply` model.

**Load-bearing constraint:** it works only to the extent hooks route side effects
**through injected capabilities** (which celilo's module rules already push — a
hook shouldn't shell out or hit the DB directly). A hook doing a raw
`child_process` side effect is the leak that makes a *perfect* preflight
impossible. So B reduces mid-run surprises a lot but can't eliminate them without
also constraining what a hook may do — which is why A is the floor regardless.

## Security model: match SSH by *using* SSH

"No inbound port" was always a half-truth — celilo-mgr already exposes a
hardened, mutually-authenticated, encrypted listener: **sshd on port 22.** The
real requirement is not "avoid a port"; it's **"have SSH's security
characteristics."** The laziest way to have SSH's security characteristics is to
keep SSH as the transport and replace only the part that's actually bad: the
*interface* (screen-scraping a human CLI over a one-shot `ssh exec`).

What SSH gives us for free, that a native server would have to re-implement:

| Property | SSH mechanism | Native-server equivalent we'd have to build |
|---|---|---|
| Client authN | pubkey (`authorized_keys`); private key never leaves client | mTLS client certs, or app-layer pubkey challenge |
| Server authN | host key, pinned like `known_hosts` (TOFU) | TLS cert, pinned/TOFU |
| Per-operation authZ | `command="…",no-pty,no-port-forwarding` forced command per key | principal→grants from client cert |
| Encryption / forward secrecy | built in | TLS |
| Key lifecycle | `authorized_keys` (add/remove a line) | cert issue / rotate / revoke infra |

**We already run this exact pattern: Forgejo `git push` over SSH** is
`authorized_keys` → `command="gitea serv key-<id>"`, which reads the requested
command from `SSH_ORIGINAL_COMMAND` and authorizes per key. We'd do the
identical thing with `command="celilo api-serve --principal=<id>"`.

An SSH channel is already a reliable **bidirectional byte stream**, so we don't
need WebSocket framing at all (WS exists to get bidirectional over HTTP). The
only new code is a **structured protocol over the SSH pipe** — and
`serverMode()` / `CLI_SERVER_MODE` is already ~70% of it (reads NDJSON requests,
writes NDJSON results today). We extend it from one-shot request/response to
**interleaved** `progress` / `interview` / `answer` / `result` messages.

### How authz binds to a key, and account-vs-key

The forced command is **not** a property of the key — it's a property of a *line
in a specific account's `authorized_keys` file*. Two consequences:

- **Existing SSH traffic is untouched.** The API uses its **own dedicated OS
  account** (the celilo service user, or a `celilo-api` user) — *not* a login
  account. `ssh you@celilo-mgr` reads `~you/.ssh/authorized_keys` (no forced
  command, normal shell); API clients connect as `celilo-api@celilo-mgr` and hit
  a *different* file where every line is locked to `api-serve`. Same box, same
  sshd, same port 22, two accounts, zero interference. (Exactly Forgejo's
  `git@host` vs `you@host`.) **No second sshd, no new port.**

- **`api-serve` never inspects the key.** The identity is bound at *enrollment*
  and enforced by *sshd* at *connection*:
  1. `celilo api grant alice --key alice.pub --can module:deploy` → celilo stores
     `principal alice → alice.pub → grants` in its DB **and** renders one line
     into the API account's `authorized_keys`:
     `command="celilo api-serve --principal=alice",no-pty,… ssh-ed25519 …alice.pub…`
  2. Alice connects with her **private** key. By asymmetric crypto, sshd matches
     *only* her line and execs *that line's* forced command — so `api-serve` boots
     with `--principal=alice` already in `process.argv`. The client cannot
     override a forced command (that's the lock); the only way to obtain
     `--principal=alice` is to hold Alice's private key.
  3. `api-serve` reads the principal **from its own args**, looks up Alice's
     grants, and allows/denies per `command:subcommand`, deny-by-default.
  (Optional hardening: `api-serve` can also read the authenticated key from
  `SSH_AUTH_INFO_0` and cross-check it against the principal's DB binding.)

- **Account, not key, is what's mandatory.** The *same* public key can live in
  both `~you/.ssh/authorized_keys` (shell) and the API account's file
  (forced-command) with no conflict — sshd only consults the target account's
  file. So Alice can **reuse her existing SSH key** for the API (default, zero
  setup); a **dedicated API key** (`celilo api key new`) is optional and only
  buys independent revocation. What you *can't* do is make one key in **one**
  account be both a shell and a forced-command API key — which is precisely why
  the API gets its own account.

## Candidate transports

The "API" is fundamentally **RPC + bidirectional streaming**, not a query graph
or a CRUD resource model. That shape drives the evaluation.

| # | Candidate | Fit | Verdict |
|---|---|---|---|
| 0 | **Structured protocol over SSH** | NDJSON tagged-union over an SSH channel; authN/authZ/encryption all inherited from sshd via a per-key forced command (`celilo api-serve`). No new port, no PKI/token infra. Reuses `serverMode()`. CLI/programmatic clients only (browsers need a gateway). | **Recommended** |
| 1 | **WSS (WebSocket-over-TLS)** | Full-duplex, browser-native, maps 1:1 to the interleaved protocol. The transport for a future browser client. Needs an inbound TLS port + a browser-compatible auth story (see below). | **Phase-2 transport** (the browser door) |
| 2 | GraphQL + WS subscriptions | GraphQL's value is flexible querying of a typed graph. We have command execution, not a query graph. Adds a schema + resolver layer for no benefit. | **Reject** — wrong shape |
| 3 | Shared message-bus (client+server) | The bus is the *internal* substrate, but it's a **single-host SQLite file polled locally** — no network transport. Sharing it cross-host means a remote SQLite (bad) or a new distributed broker (NATS/MQTT). Reinvents the wheel. | **Reject as the wire** (keep as the internal mechanism) |
| 4 | SSE + POST on a TLS port | SSE server→client; POST to submit + answer. Browser-compatible, but only half-duplex (answers are separate correlated requests). | **Browser fallback** if WSS is unavailable |
| 5 | gRPC bidi streaming | Typed bidi stream; per-method authz. Adds protobuf/codegen to an all-TS shop for little type-safety gain; gRPC-web is needed for browsers and is clunkier than WSS. | **Reject** vs #0/#1 |

### Recommendation: one protocol, two transports, phased

The reusable asset is **the message protocol + server core** (`runCli` in
protocol mode + the bus-interview bridge) — *not* the transport. Keep the
protocol **transport-neutral** (no SSH-isms like `SSH_ORIGINAL_COMMAND` semantics
leaking into the message layer) and the transport becomes a pluggable adapter.
Then SSH-now vs browser-later is **not** an either/or:

- **Phase 1 — SSH transport (candidate 0).** Ship this first. It delivers the
  operator's stated ask ("similar security characteristics as SSH") because the
  auth/transport layer *is* SSH, replacing only the genuinely bad part
  (screen-scraping). Smallest new surface: one `celilo api-serve` command + the
  interleaved protocol extending `serverMode()`. **No new port, no cert/token
  lifecycle.** The near-term client (the CLI) already has SSH keys.
- **Phase 2 — WSS transport (candidate 1) for the browser.** Add a second
  transport adapter in front of the *same* core when the web UI is built. This
  is **additive** — it doesn't replace phase 1, and it doesn't change the
  protocol. See the browser section below for the auth story.

We are **not** picking GraphQL, a distributed bus, or gRPC. SSE+POST (candidate
4) stays in reserve as a half-duplex browser fallback if WSS is ever unavailable.

## Browser as a future client

The browser is a planned client, so the design must not foreclose it. It doesn't
— the protocol is transport-neutral. Two things differ for a browser: transport
(easy) and auth (the real decision).

### Transport — easy

**WSS** is the pick: full-duplex, browser-native, maps to the interleaved
protocol with no correlation gymnastics. celilo **already automates TLS**
(caddy + ACME + the dns capability), so fronting a `wss://` mgmt endpoint with a
real cert is within existing capability — the "cert lifecycle burden" objection
that counts against a native server *in general* is much weaker for celilo
*specifically*. SSE+POST is the half-duplex fallback.

### Auth — the real decision (SSH's "free" security doesn't cross into a browser)

A browser can't speak SSH and can't hold an `authorized_keys` private key. The
options, ranked by closeness to "SSH-like security":

| Browser auth | How close to SSH-pubkey | Cost |
|---|---|---|
| **WebAuthn / passkeys** | **Closest** — browser-native *public-key* auth; private key non-extractable in hardware (Secure Enclave / TPM / YubiKey); server stores only the public key; phishing-resistant. The browser analog of `authorized_keys`. | A WebAuthn registration/login flow + credential store |
| OIDC / OAuth2 + session | Federated identity; strong but indirect | Needs an IdP or local user store + login UI |
| Bearer tokens / PATs | Weakest — a bearer secret that can leak | Cheapest; fine for scripts, not for a UI |

**The unifying principle:** *public-key client auth is the through-line across
both clients.* `authorized_keys` for CLI-over-SSH and **WebAuthn credentials for
browser-over-WSS** are the same security model (asymmetric keypair, private key
never leaves the device), feeding the **same** principal→grants authz layer.
Choosing SSH now therefore does **not** fork the security model — both doors land
on "the server holds a public key; the client proves possession of the private
key." That's the property the operator wants, expressed twice.

### What phase 2 costs that phase 1 defers

The browser door reintroduces an **inbound TLS port** — the thing the poll-CD
design avoided. That's a real decision, but it's one we can **defer until the web
UI actually exists**, and it's a different (TLS + authenticated, internal-zone,
caddy-fronted) threat surface than the internet-facing inbound that poll-CD
rejected. Doing SSH first lets us not make that call today.

## Proposed architecture (sketch)

`celilo api-serve` is the per-connection server. sshd invokes it as the
**forced command** for the connecting key (`authorized_keys`:
`command="celilo api-serve --principal=<id>",no-pty,no-port-forwarding,...`), so
it starts already-authenticated as a known principal, with the SSH channel as
its stdin/stdout. It then:

1. **Authorizes** the requested `command/subcommand` against the principal's
   grants. Deny-by-default. (AuthN already done by sshd.)
2. Runs `runCli(argv)` in-process (or a child) with `ProgressDisplay` forced to
   `protocol` mode, and **forwards each protocol marker** as a typed message.
3. Registers a **remote responder** (the reserved `kind:'daemon'` slot) on the
   bus for the duration of the run: forwards `*.required.*` events as `interview`
   messages, awaits the client's `answer`, calls `bus.reply`.
4. Sends a terminal `result` message (`CommandResult`).

```
 client (celilo --remote)       sshd ─▶ celilo api-serve (celilo-mgr)   event bus
 ──────────────────────────             ────────────────────────────    ─────────
  ssh + pubkey ─────────────────▶  forced-command, principal=alice
  command(argv) ────────────────▶  authz ✓ → runCli(argv)
                                   ProgressDisplay=protocol
        ◀──── progress/log ───────  forward markers
                                   runCli emits config.required.*   ──▶ query
        ◀──── interview(q) ───────  remote-responder bridges        ◀── (watch)
   answer(value) ───────────────▶  bus.reply(replyFor)             ──▶ reply
        ◀──── progress/log ───────
        ◀──── result(CommandResult) runCli resolves
```

The client side is the same `celilo` binary with `--remote <host>`: it opens the
SSH connection (reusing the operator's existing key + `known_hosts`), ships
`argv`, renders streamed `progress` markers through the **local**
`ProgressDisplay` in `render` mode, and answers `interview` messages by driving
the **local** terminal-responder. Execution is remote; presentation + interview
are local.

The message schema is a small tagged union (Zod), versioned:
`command` | `progress` | `log` | `interview` | `answer` | `result` | `error` |
`cancel`.

### AuthZ granularity

Permissions key off the existing command tree (`command-registry.ts` already
structures everything as `command`/`subcommand`). Grants look like
`module:deploy`, `secret:read`, `service:*`, with deny-by-default. This gives
exactly the "deploy but not read secrets" capability SSH can't.

## Reconciling with the no-inbound-port decision

The module-update design (forge → registry → poll-CD) chose to give celilo-mgr
**no new inbound port**, explicitly rejecting a signed-webhook inbound relay
(`v2/BUILD_BUS.md`). The SSH-transport recommendation **honors that decision** —
it adds **no new port**; it rides the sshd that's already there. (The build-bus
receiver's `Bun.serve` on 8123 is a separate, existing precedent if we ever do
need a native listener, but candidate 0 doesn't.) This is a point *in favor* of
SSH-as-transport, not a tension to resolve.

## Open questions (need decisions before a plan)

1. **Confirm the phased transport plan:** SSH first (candidate 0), WSS browser
   door second (candidate 1), one transport-neutral protocol behind both. The
   alternative is to build the WSS+auth door *now* — only worth it if the web UI
   is imminent. Also: do we adopt **public-key client auth as the cross-client
   through-line** (`authorized_keys` ⇄ WebAuthn), so phase 2 is purely additive?
2. **Principal + grant storage.** Where do principals and their grants live — a
   new celilo table, or piggyback on `authorized_keys` metadata? And do we want
   celilo to *manage* `authorized_keys` for us (e.g. `celilo api grant <pubkey>
   --can module:deploy`, mirroring `machine add`), or is editing `authorized_keys`
   the operator's job?
3. **AuthZ vocabulary.** Grants keyed off the `command/subcommand` tree
   (`module:deploy`, `secret:read`, `service:*`)? Any coarser/finer needs?
4. **Secret values over the wire.** SSH encrypts the channel, but do we still
   want secret *values* never to transit / never to land in the events DB? The
   existing "responder writes the value out-of-band, replies `{acknowledged}`"
   rule can be preserved end-to-end if a remote `secret set` ships an
   envelope-encrypted blob the server writes directly to the encrypted store.
5. **Scope of v1.** Whole command tree, or start narrow (deploy / status /
   module update) and grow? (Lazy: start narrow.)
6. **Client surface.** `celilo --remote <host>` on the existing binary, vs a
   separate thin client.
7. **Pre-flight (B).** Deferred by agreement, but worth a tracked issue: a
   dry-run/plan mode through the injected capabilities to batch most interviews
   up front. Not v1.

## Construction

Build as thin **vertical slices** — each independently shippable and testable,
each proving one layer before the next is added. The reusable core (wire schema +
`runCli`-in-protocol-mode + the bus bridge) is built once; transports and auth
layer on top. Ship in this order:

### Slice 1 — Protocol + core over a local pipe  *(no decisions needed — starting here)*

Prove the message protocol and the execution→stream seam with zero
auth/transport/interview.

- **Wire schema** (`apps/celilo/src/api/protocol.ts`, new): a versioned Zod
  tagged union. Slice-1 messages only — client→server `command` (structured
  `argv`, never a shell string); server→client `progress` / `log` / `result` /
  `error`. (`interview` / `answer` / `cancel` arrive in Slice 3.)
- **`api-serve` handler** (new): NDJSON over stdin/stdout. Reads a `command`,
  runs `runCli(argv)` with `ProgressDisplay` forced to `protocol` mode, forwards
  each `[progress:*]` marker as a `progress` message, emits a terminal `result`.
  A *new* handler — **not** a repurposing of `serverMode()`, so its test-infra
  contract stays intact; the two share the NDJSON-framing idea, not code (extract
  a shared framing helper later if worth it).
- **Test:** integration test pipes a `command` for a read-only command
  (`status` / `module list`), asserts the `progress` + `result` stream.
- **Ships:** working non-interactive remote-exec over a pipe + the typed protocol.

### Slice 2 — SSH transport + `celilo --remote` client + authz

Real remote execution with SSH security + per-operation authz.

- `celilo api-serve --principal=<id>` as the sshd **forced command** (reads the
  protocol on the SSH channel's stdin/stdout).
- Client: `celilo --remote <host>` opens SSH, ships `argv` as `command`, renders
  `progress` through the **local** `ProgressDisplay` (render mode), prints `result`.
- Authz: principal → grants → allow/deny per `command`/`subcommand`,
  deny-by-default.
- **Test:** authz grant/deny matrix (unit); a forced-command round-trip over a
  real sshd if feasible.
- **Gated by Decisions 1–2 below.**

### Slice 3 — Interview bridge (incl. mid-run interviews)

Full interview support, including questions discovered mid-deploy.

- Server: for the run's duration, register a remote responder (`kind:daemon`) on
  the bus; forward `*.required.*` as `interview` messages; receive `answer`;
  `bus.reply(replyFor)`. Add `cancel` (abort in-flight) + secret handling.
- Client: on `interview`, drive the local terminal-responder; send `answer`.
- **Test:** drive a deploy that raises a mid-run ensure interview (the
  `dns_registrar` unmanaged-domain case) end-to-end over the API.
- **Gated by Decision 3 below.**

### Cross-cutting

- Auditability (who / what / when / result) — folded into `api-serve` from Slice 2.
- Pre-flight/plan pass — out of scope here; tracked in Forgejo #278.

### Decisions needed (my default in **bold** — review async; Slice 1 needs none)

1. **Principal + grant storage & key enrollment.** → **A new celilo DB table**
   maps `principal → public key(s) → grants`, and **celilo *manages*
   `authorized_keys`** (writes the forced-command line for each key) via
   `celilo api grant <principal> --key <pubkey> --can module:deploy` — the
   operator never hand-edits the file.
   **Key generation** happens **on the client, never the server** — celilo only
   ever stores *public* keys, exactly like SSH. Two paths:
   - *Bring an existing public key* (default): reuse the operator's SSH pubkey or
     any `ssh-keygen`-made key — `celilo api grant alice --key ~/.ssh/id_ed25519.pub --can …`.
   - *Generate a dedicated API key*: `celilo api key new <name>` runs `ssh-keygen`
     client-side, keeps the private key local, prints/enrolls the public key —
     for per-device keys distinct from login keys.
  
2. **AuthZ vocabulary.** → Grants at **`command:subcommand` granularity**
   (`module:deploy`, `service:*`, `secret:read`), deny-by-default. Roles can wrap
   these later if needed.
3. **Secret values over the wire.** → **Keep the out-of-band rule** even though
   SSH already encrypts: an interview for a secret carries only
   `{acknowledged}`, and a remote `secret set` uploads an envelope-encrypted blob
   the server writes straight to the encrypted store — so no secret ever lands in
   the events DB (defense in depth).
4. **v1 command scope.** → **Not** "only `status`." The transport dispatches
   *any* `argv` to `runCli`, so every **non-interactive** command works over the
   wire from Slice 1 (verified with `module list`). The real limiter is commands
   that still use **direct clack prompts** (not yet migrated to the bus
   interview) — those hang/exit headlessly until Slice 3 (interview bridge) *and*
   until they're migrated. So v1 blesses the already **headless-drivable** set
   (`status`, `module list/deploy/update`, `events`, …) and widens as commands
   migrate; authz gates what each principal may actually run regardless.

If any default is wrong, say so and I'll adjust before that slice; none of them
block Slice 1.

## What this is NOT

- Not a rewrite of the command model — `runCli` stays the entry point.
- Not GraphQL, not a new distributed message broker.
- Not a reproduction of the Ink/ANSI TUI over the wire — we forward the existing
  `ProgressDisplay` protocol markers and let the *client* render.

## Critical files (reference)

- `apps/celilo/src/cli/index.ts` — `runCli(argv)`, `serverMode()` / `CLI_SERVER_MODE`.
- `packages/cli-display/src/progress-display.ts` — protocol-mode markers.
- `apps/celilo/src/services/bus-interview.ts` — interview families + payload shapes.
- `apps/celilo/src/services/responder-probe.ts` — `kind:'daemon'` reserved slot.
- `apps/celilo/src/cli/commands/events.ts` — `reply` / `respond` responder surface.
- `apps/celilo/src/services/build-bus/receiver-server.ts` — existing `Bun.serve` precedent.
- `v2/HEADLESS_CLI_INTERVIEW.md`, `design/INTERACTIVE_DEPLOYS_VIA_BUS.md` — interview rationale.
- `v2/BUILD_BUS.md` — the no-inbound-port decision this must reconcile with.
