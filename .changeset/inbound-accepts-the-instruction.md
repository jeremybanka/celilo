---
'@celilo/cli': patch
---

An alert reply that follows the page's own instruction is accepted (celilo#500).

Every page ends with the literal line `reply <TOKEN>`, and `parseInbound`
rejected exactly that: `reply` was neither an ack synonym nor a recognised
leading word, so the message parsed as a two-word sentence and was discarded as
`unrecognised` while the alert kept firing. Two consecutive real operator
replies were lost this way.

A leading `reply` is now dropped as instruction-echo, and trailing punctuation
is stripped before the token is shape-tested — iOS inserts a full stop on a
double space by default, and a one-word reply is exactly where that fires.

The guard that matters is unchanged and now has its own cases: `<token> resolve`
and `<token> silence 2h` are still refused rather than silently acknowledged,
including when a `reply` precedes them.
