---
"@celilo/cli": patch
---

Inbound polling now reports WHY a transport produced no replies.

`makeReceiver` swallowed every error in a bare `catch {}` and returned null, so
a transport whose read call was being refused reported the same "0 message(s)"
as a transport nobody had replied on. The live signal-cli case was exactly that
shape: the daemon refused celilo's `receive` call while every health check
passed, and eight days of five-minute polls reported nothing wrong.

`celilo alerts poll` now names transports that could not be read and the error
they returned, and lists each message that was read and discarded with its
reason (unknown sender, unknown token, wrong sender, ambiguous, unrecognised)
instead of counting them silently.
