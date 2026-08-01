---
"@celilo/cli": minor
---

Add a `transport_reads` audit check that pages when celilo stops being able to
read replies off a notification transport.

Every other signal proves the wrong half: `send` succeeding proves outbound, a
daemon answering its API proves a socket. Neither can see the return leg fail,
and for a week none of them did. This asserts the contract from first-hand
evidence — the recorded outcome of the reads the poller already performs —
rather than probing, because a probe would drain the queue and eat the
acknowledgement it exists to protect.

Also fixes a silent gap: `ALL_CATEGORIES` is a plain array, so a new audit
category compiled fine and never appeared in the TUI. A test now asserts it
matches the exhaustive `CATEGORY_LABELS` record.
