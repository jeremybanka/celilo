---
'@celilo/wellspring': minor
---

Report the `/etc/resolver` per-domain overrides, and whether they are in effect.

`/etc/resolver/<domain>` is the canonical macOS facility (`man 5 resolver`) for
split-horizon resolution, and the cheap alternative to a tunnel's `DNS =` line:
a file named after a domain, naming the resolver for it, with no monitor and
nothing re-applied on a timer.

It is reported because it is easy to forget. Files in `/etc` quietly shaping
every lookup, written months ago, are exactly the configuration nobody
remembers. `scutil --dns` does show the resulting resolvers, but shows them
indistinguishably from a VPN's supplemental ones — it answers "what is scoped"
without ever answering "and which of these did I write".

The second half is the part worth having: a file existing is not evidence macOS
is using it. Each declared domain is checked against `scutil --dns` and three
distinct faults are separated, because they have three different fixes —
`override-empty` (the file declares no nameserver), `override-inert` (macOS
reports no resolver for that domain at all, so the file is malformed), and
`override-displaced` (the file loaded and lost a precedence contest, usually to
a tunnel, so the tunnel is what to change). An unreadable file is judged not at
all, since "could not look" is not "looked and found broken".

Also collapses `readSystemState`'s five injected seams into a `StateSeams`
options object. It was at the Rule 10.2 limit and the production call site had
degenerated to `readSystemState(run, deadline, undefined, undefined, undefined,
!quick)`.
