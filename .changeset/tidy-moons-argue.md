---
'@celilo/wellspring': patch
---

Make `esc` actually stop a probe that is already running.

`Deadline.expire()` only moved the clock. Probes that had not started yet
clamped to a zero timeout and returned at once, but a probe already in flight
had been handed its timeout when it spawned and its kill-timer was armed with
that value — so it ran to completion regardless. Pressing `esc` on the wedged
8-second probe you pressed it for did nothing to that probe.

`Deadline` now carries an `AbortSignal` that `expire()` raises, and `run` kills
its child when it fires. The signal is bound once in `runReport`, where `run`
and the deadline first meet, rather than threaded through all twenty probe call
sites — a probe that forgot to pass it would be exactly the one `esc` could not
interrupt.
