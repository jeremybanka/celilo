---
'@celilo/cli': minor
'@celilo/core': minor
'@celilo/event-bus': minor
'@celilo/mcp': minor
---

Park an unanswerable interview instead of consuming it (#609).

A command blocked on a question its client cannot decide no longer has that
question answered out from under it. The `{error}` bus reply from #607 is gone:
the query stays unanswered, the command parks, and anyone who *can* decide —
`celilo events reply <id>` from another shell, an automated policy — can still
answer it.

- `api-serve` keeps a parked child alive past its ssh session in a session
  registry, buffering output produced while no client is attached.
- New protocol messages `blocked` and `attach`, plus `cancel` (deliberate
  abandon) finished from its deferred stub.
- MCP tool calls return `{blocked, sessionId, eventId, question}` rather than
  hanging; `celilo_session_attach` collects the outcome.
- `celilo events list-unanswered` makes a parked question observable — nothing
  could see one before, since `events list-pending` reads subscriber
  deliveries, not interview queries.
- Parked-forever is bounded: sessions carry a TTL and an owning principal. On
  expiry the reaper answers `abandoned` — distinct from *declined* and from
  *unanswered* — releases the child and any module-operation lock, and retains
  the record.
