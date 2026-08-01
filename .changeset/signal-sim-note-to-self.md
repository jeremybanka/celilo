---
'@celilo/e2e': patch
---

The signal-cli simulator rejected the linked account as an unregistered
recipient. Note-to-self is a first-class Signal feature and the default
single-operator setup — the route points at the very number the transport is a
secondary device of — so no real daemon refuses it. The fake did, which made
the note-to-self acknowledgement path untestable end to end: the page could not
be sent, so no token ever existed to reply with.
