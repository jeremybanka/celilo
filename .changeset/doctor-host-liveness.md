---
'@celilo/cli': patch
---

`celilo system doctor` now checks whether the hosts its modules run on are alive
(celilo#728).

Doctor reported "OK with warnings" while a Proxmox node was OFFLINE with
`celilo-apt-repo` and `lunacycle` deployed on it. Every existing `Fleet runtime`
check is a control-plane concern — the dispatcher, bus subscribers,
capability-derived config, internal DNS — and none asked the most basic
data-plane question. The node's status was already in `proxmox node list`;
doctor simply never consulted it, and the condition surfaced only because a
release run got an HTTP 502 from the apt repo that happened to live there.

A down host is now a doctor FAILURE naming both the host and every module it
takes down with it. It covers machine-pool hosts as well as container-service
nodes. A host that could not be verified — no Proxmox service configured, an
unreachable cluster — is named on an `ok` finding rather than becoming a
standing warning, because a permanent warning is what trains an operator to skim
the report.
