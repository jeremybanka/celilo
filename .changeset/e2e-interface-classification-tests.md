---
'@celilo/e2e': patch
---

e2e: a real undeclared network segment, for interface-classification tests

`attachAlienSegment` / `detachAlienSegment` create an actual docker network
celilo has no subnet for and plug real containers into it. Classification is
about what celilo finds on the box, so a dummy link or a stubbed interface table
would test the fixture rather than the feature — and a live peer on the far side
is what lets an isolation test assert by reachability instead of by grepping
`iptables-save`.

Both verify state rather than exit codes: `docker network connect` exits nonzero
on a container that already has a default route ("failed to set gateway") while
attaching the interface perfectly well, and `docker network inspect` lists no
containers either way. A half-completed attach really does leave an address
behind with no working wire — the exact state that would make a classification
test pass for the wrong reason — so the address is checked on the box, and a
lingering one is removed on detach.

`deployFirewall` also gains `check: false`, mirroring `celilo()`, so a test can
assert on what a refusal SAID rather than merely that it threw.
