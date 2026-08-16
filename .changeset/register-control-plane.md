---
'@celilo/e2e': minor
---

`registerControlPlane()`, and the first suite converted to the container path.

Any suite running celilo-mgr on `secure-mgmt` AND deploying a firewall needs the
control plane registered first — which is every container-service conversion,
because the Proxmox simulator lives on `secure-mgmt`. The firewall's trusted
sources are DERIVED from where celilo-mgmt is deployed, and `secure-mgmt` is
deliberately not a tier in the rule matrix: it reaches every tier by trust.

The helper also absorbs something no suite should have to know. `ensureFleetKey`
mints a new `celilo-fleet` key when none exists and the deploy points
`ssh.public_key` at it — correct in a real fleet, unsurvivable in the rig, where
every target container trusts the HARNESS key baked into authorized_keys at boot.
celilo ends up holding a key nothing accepts, and the next `machine add` fails
with "no matching private key was found in ~/.ssh/", which reads as a missing
fixture and is actually a rotated key. Since `ensureFleetKey` is idempotent, the
helper seeds the state dir with the harness pair first, so the deploy runs its
real path and arrives at the key the fleet already trusts.

`website-deploy-simple` is converted as the worked example: caddy's host is no
longer declared, IPAM allocates its address, and the simulator provisions the box
the site is served from.
