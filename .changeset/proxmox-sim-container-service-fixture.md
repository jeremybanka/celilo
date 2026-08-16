---
'@celilo/e2e': minor
---

A test can now drive `service add` headlessly, and ask for the Proxmox simulator.

Two small things that were missing rather than broken:

`ResponderValues` gained `interview`. The programmatic responder has answered
`interview.required.<scope>.<key>` since ISS-0127, but the rig's type never
exposed it, so no test could use the capability that already existed. That is
what makes `celilo service add proxmox` — which is entirely bus-interview driven
— drivable without a TTY, settling an open question (D7) without any change to
celilo's interview plumbing and without a test-only bypass, which would have
been a prohibited cheat.

`network().withProxmoxSim()` turns on the only path in the suite that deploys
through a `container_service` rather than the machine pool.
