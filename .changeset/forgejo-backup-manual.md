---
---

Take forgejo's automatic backup offline (`schedule: manual`, forgejo 0.3.7) until celilo#685
is fixed. Every attempt is OOM-killed after the hook hands off ~1.9 GB on a 3784 MB
management server, and because due-ness is computed from the last successful backup a
permanently failing daily schedule was retried hourly. Temporary — must return to `daily`
when #685 lands. Module-only change, no package release.
