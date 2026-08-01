# @celilo/mcp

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
