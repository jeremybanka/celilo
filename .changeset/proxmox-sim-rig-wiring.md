---
'@celilo/e2e': minor
---

Wire the Proxmox simulator into the rig.

`Dockerfile.proxmox-sim` is the only place that holds both halves — the fake,
which knows Proxmox and nothing about this rig, and the provisioner, which knows
this rig and nothing about Proxmox — and the only place that holds the host
Docker socket. That is why it is an image here rather than anything the
published package ships.

It lives on `secure-mgmt` with celilo-mgr rather than a data-plane tier: Proxmox
creates the fleet rather than being consumed by it. Its address is derived from
`zoneIp` and kept out of `SIMULATOR_IPS`, which is the internet-external set the
drift-check scans.

The service is emitted from BOTH compose generators via one shared helper, with
a test over both, because adding it to one is how you get a simulator that works
in exactly half the suites. Enabling it also brings up the `secure-mgmt` network
in either generator, since a service on an undeclared network is a compose error
at `up` rather than a missing feature at deploy.

Two of the planned tasks turned out to need no code: `cele2e doctor` enumerates
`docker/Dockerfile.*` and already sees the new image and its base, and CLAUDE.md's
build-infra trigger list already covers both `docker/` and `simulators/`.
