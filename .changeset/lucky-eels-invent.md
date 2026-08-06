---
'@celilo/core': minor
'@celilo/mcp': minor
'@celilo/cli': patch
---

An unanswered interview question can no longer become a silent "no"

Driven over the MCP, `celilo module update` skipped a breaking module update and
reported it as "operator declined" — nobody had been asked. The remote client's
default renderer prompts with clack, which reads keypresses off stdin whether or
not stdin is a terminal; on the MCP's JSON-RPC stdin the next newline submitted
the prompt at its `defaultValue`, and a fabricated answer is indistinguishable
from a considered one.

- The default renderer now refuses to prompt without a TTY, and answers
  `{ error }` instead. The server fails the waiting command with that message
  rather than resolving the question to its default.
- The wire `interview` message carries the question's `scope`/`key`, and
  `module update` reports an unanswered breaking update as unanswered — exiting
  non-zero — never as declined.
- MCP tools that mutate take an `answers` input keyed `<scope>.<key>`, so an
  agent driving a rollout answers its own questions; an unstaged question aborts
  the call naming the key to supply.
