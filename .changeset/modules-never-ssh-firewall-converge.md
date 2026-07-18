---
"@celilo/capabilities": minor
"@celilo/cli": minor
---

Modules never hand-build SSH: remote-ops primitives + firewall converge & default-DROP

`@celilo/capabilities` (minor — additive): the remote-ops primitive set is the
sanctioned way module hooks touch machines (probe / serviceCtl / runAppCommand /
runAppCommandWithSecret / streamBackup / streamRestore / applyRenderedConfig /
tailLog / grepLog / waitFor), plus the port-forward registry types. New exports,
no breaking changes.

`@celilo/cli` (minor): the iptables firewall is rebuilt onto a converge model —
a shared-core `port_forwards` registry (new table + migration) rendered to a
complete ruleset and applied atomically, with a grown-up default-DROP FORWARD
posture. Plus the recurrence gate that fails if hand-built SSH returns to a
module script.

Bump levels are a proposal for release review.
