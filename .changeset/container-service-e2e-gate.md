---
'@celilo/e2e': minor
---

The rig can deploy a module through a container service.

All 44 e2e suites placed modules on the machine pool, so the entire Proxmox path
— IPAM allocation, the deployed-system record, the infrastructure-variable
resolver, the DNS-ingress reservation — had never been executed by a test. It is
now, end to end: a module deploys onto a container the simulator provisions, at
the address IPAM allocated, and Ansible configures a genuinely reachable host.

Two harness changes were required, both because the machine-pool path never
needs them: the management image now carries terraform plus an OFFLINE provider
mirror (a real `terraform init` would reach registry.terraform.io, which does
not resolve inside a simulated internet), and its celilo data dir is mounted
`exec` (compose's default tmpfs options are noexec, and terraform executes the
provider plugin it unpacks there).
