---
'@celilo/e2e': patch
---

Take the real internet off the e2e target-machine readiness path. `target-setup`
no longer pre-warms the apt cache at boot — the indexes are baked into the target
images instead — so a machine reports ready in ~100ms regardless of whether an
external package host is reachable. Previously the pre-warm's `apt-get update`
blackholed against `dl.cloudsmith.io` whenever it ran before the sim's firewall
installed its NAT, eating 64s of a 60s budget and surfacing as
"Timeout waiting for &lt;machine&gt; target-setup" (#560).
