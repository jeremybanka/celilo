---
'@celilo/e2e': patch
'@celilo/cli': patch
---

e2e: derive the firewall's zone legs from the topology, not a hand-passed list

`deployFirewall({ zones })` let a test declare which zones the firewall serves
independently of the legs the topology actually gives it. Every caller passed a
subset, so `provided_networks` — which is what writes `network.<zone>.subnet` —
covered fewer zones than the firewall had interfaces on. Two legs therefore had
no declared subnet, and interface classification correctly refused to converge
over interfaces celilo could not attribute.

Both the declared zones and the provided networks now come from
`firewallZoneLegs(topology)`, so they cannot disagree. `opts.zones` is deleted
rather than defaulted (Rule 3.9).

Also adds a gate asserting that a module hook writing its own config through
`celilo module config set` writes a key its manifest declares.
