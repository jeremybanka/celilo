---
"@celilo/cli": minor
---

The capability-loader now tells a firewall which LAN it egresses through (`lanSubnet`, from `network.internal.subnet`).

A downstream firewall's egress interface is its LAN leg, so the rule that translates a network toward the internet is the same rule that translates it toward a host on the LAN. Every network behind the firewall therefore needs translation — the segmented tiers, celilo's control plane, and registered trusted sources like an admin VPN — and the LAN itself must be excluded, or LAN-to-LAN traffic crossing the firewall would be rewritten for nothing.

The iptables module reads this to build its translation set. Without it the module still renders (the field is optional) but cannot exclude the LAN, which costs at most one no-op rule.
