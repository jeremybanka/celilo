---
'@celilo/cli': minor
---

Generalize the DNS-ingress IP allocation into an ingress-IP allocation any module can ask for (celilo#879).

`ensureDnsIngressIp` matched one literal variable name, `dns_ingress_ip`, so the
only module that could get a firewall-DNAT'd `internal`-subnet address was the
internal resolver. It is now `ensureIngressIps` and opts in ANY infrastructure
variable whose name ends in `ingress_ip`, which is what lets a dmz-resident
private web ingress be reached from the LAN without opening a public port.
