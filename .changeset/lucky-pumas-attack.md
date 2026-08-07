---
'@celilo/cli': patch
---

doctor: stop reporting celilo's own bus subscribers as fleet drift (#624)

`checkSubscribers` judged every row in the bus `subscribers` table against the
deployed modules' manifests, so the subscribers celilo core registers itself —
the alerting, backup and operations sweeps — were stale by construction on
every install, and the warning could never clear. It now only judges
module-owned rows, told apart by the `registered_by` provenance the bus already
stores rather than by an allowlist of names.

The finding is also no longer advertised as auto-fixable when the only drift is
a stale row: `celilo events resync-subscriptions` upserts from manifests and
never deletes, so `system doctor --fix` was running a guaranteed no-op and
calling it a fix. A stale row now points at `celilo subscribers remove`.
