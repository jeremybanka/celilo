---
'@celilo/cli': minor
'@celilo/core': minor
---

Add `celilo firewall interface list [<hostname>]` — how celilo classifies each
interface on a firewall (zone, external, or unaccounted for), and what the next
converge will do about anything it cannot attribute. Read-only: it classifies
from recorded state and never touches the box, so it is safe to run against a
firewall whose converge is refusing.
