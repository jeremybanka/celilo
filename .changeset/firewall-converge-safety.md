---
"@celilo/capabilities": minor
---

`applyRenderedConfig` retains the file it replaced as `<path>.celilo-prev` instead of deleting the backup on success.

A caller that renders a COMPLETE config — the firewall's whole iptables table — cannot otherwise tell a removal that follows from a registry change from one it never authored. Keeping the replaced file makes that exact set algebra rather than a heuristic, and costs one `mv` on a path that already wrote the backup.

Consumers see no API change. Modules must be republished to pick it up: a module runs the capability code it bundles (ISS-0104), so shipping only the `iptables` module leaves its pre-apply diff with no baseline.
