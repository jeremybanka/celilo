# @celilo/mcp

## 0.2.1

### Patch Changes

- 5cf6821: Lint and typecheck every directory that ships code, not just the two apps
  (celilo#582).

  CI's biome and tsc gates named `apps/celilo` and `apps/wellspring` by hand, so
  `packages/*` — the code that runs on the fleet — was never inspected by either.
  This clears the ~290 lint violations and 17 type errors that accumulated there
  and adds a whole-repo gate so the next one fails its own PR.

  Behaviour changes worth naming:

  - `@celilo/capabilities` test files were never typechecked at all (`tsconfig`
    lacked `bun-types`, so every `bun:test` import was an unresolved module). They
    are now.
  - `@celilo/capabilities` `caddyfile.test.ts` matched on `[^]*?` — a negated
    _empty_ character class, which matches anything — now `[\s\S]*?`.
  - `@celilo/event-bus` `subscribe()` throws if the row it just wrote cannot be
    read back, instead of returning a non-null-asserted value.
  - `@celilo/cli`'s module-types generator emits `Record<string, never>` for a
    module with no config surface (`= {}` means "any non-nullish value", the
    opposite), and no longer emits trailing whitespace that made a formatter run
    turn `celilo module types check` red.

  Everything else is formatting and lint-rule compliance.

## 0.2.0

### Minor Changes

- f48c3bf: Add `celilo module journal <id>` — a read-only diagnostic that tails any deployed
  module's runtime daemon journal on its host, with no SSH.

  The decisive evidence in #501 was a `Received sync sent message` line in
  `journalctl -u signal-cli`, proving the transport had a message celilo never saw.
  It was reachable only by shelling into the box, so the contradiction between "the
  daemon got it" and "celilo has nothing" could not be established through celilo at
  all. Every module can hide that same class of evidence, so the surface is general
  rather than signal-specific.

  Read-only is structural, not a promise: the only remote command it can emit is a
  `journalctl` read, so it cannot reconfigure a transport, send a message, or consume
  inbound messages the collection path is waiting for. It is classified a read verb,
  so it routes on the MCP read-only principal and is usable non-interactively.

  A host celilo cannot read reports as UNREADABLE rather than as an empty journal —
  the same distinction the inbound poller now makes.
