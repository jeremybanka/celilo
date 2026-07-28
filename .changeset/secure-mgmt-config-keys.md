---
'@celilo/cli': patch
---

Add `network.secure-mgmt.{subnet,gateway,vlan}` to the system config schema. The
zone was added everywhere except the one place its subnet could be recorded, so
`celilo system config set network.secure-mgmt.subnet` was rejected as an invalid
key — blocking the control-plane network from being registered at all.
