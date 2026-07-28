---
'@celilo/cli': minor
---

feat(zones): recognize celilo's control-plane network (`secure-mgmt`)

`trustedSubnets` — what lets celilo reach every segmented tier through a
default-DROP FORWARD chain — was hardcoded to `network.internal.subnet`, assuming
the management server lives on the internal LAN. When it doesn't, celilo's own
control plane is trusted by nothing and its network is absent from the internal
resolver's split-horizon views, so internal names resolve publicly and can't be
hairpinned.

Adds `secure-mgmt` to the zone taxonomy (a placement zone and the control-plane
tier, outside the dmz→app→secure data-plane chain) and derives trusted sources
from where `celilo-mgmt` is actually deployed. Absent information falls back to
today's behaviour, so existing installs are unchanged.
