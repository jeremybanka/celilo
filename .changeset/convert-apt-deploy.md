---
'@celilo/e2e': patch
---

Convert `celilo-apt-deploy` to the container path — in two zones.

The container path was proven in `app` only, single-host, so zone-specific
breakage in gateways, VLAN tags or IPAM ranges was invisible. This suite
provisions in dmz AND app in one run: caddy at vmid 200 in dmz, celilo-apt-repo
at vmid 201 in app, each addressed by IPAM.

Six `exec('<compose-service>', …)` calls become `execOnModuleHost('<module>', …)`,
which is what makes a suite indifferent to how its hosts came to exist. No
literal address remains.
