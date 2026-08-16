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

Three outcomes, each distinct:

- A host that is **down** is a FAILURE, naming the host and every module it
  takes down with it.
- A host celilo **tried and could not verify** is a WARNING, with the reason
  named per host. A cluster that will not answer its own API is not evidence of
  health, and the failure to answer may be the outage itself.
- Everything verified is silent.

Covers machine-pool hosts and container-service nodes alike. A machine-only
fleet produces no unverified hosts at all — every placement resolves through the
SSH probe.
