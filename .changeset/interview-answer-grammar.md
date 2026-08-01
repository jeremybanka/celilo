---
'@celilo/cli': patch
---

Answering a deploy question over a notification transport works again. The
alert grammar was applied to every inbound reply before the token was resolved,
so `<TOKEN> <value>` — the exact shape the page instructs — was read as a
sentence and refused as `unrecognised`, and `parseInterviewAnswer` was never
reachable. A deploy blocked on a phoned-out question could not be unblocked
from the phone.

The token is now resolved first and the grammar chosen from the delivery's
kind, so an alert keeps its strict reading (`<token> resolve` still refuses)
while a question takes everything after the token as the answer, verbatim. A
question named with no value is reported as `needs_value` rather than
`unrecognised`, and leaves its token usable.
