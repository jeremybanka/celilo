---
"@celilo/capabilities": minor
"@celilo/cli": minor
---

Health-check failure artifacts now reach the operator.

`HookContext.screenshotDir` already existed and the executor already
collected from it, but the scheduled health path — the one that runs
unattended every fifteen minutes, and the one nobody is watching — dropped
`HookResult`'s artifacts on the floor. The on-demand paths (`module
run-hook`, deploy) surfaced them; that one did not, so artifacts were
discarded exactly when re-running the check by hand was least possible.

Three changes:

- The executor collects EVERY file a hook wrote to its per-run directory,
  not just the newest `.png`. A screenshot without the page content and the
  observed requests is the least useful third of a post-mortem. `HookResult`
  carries `artifactPaths: string[]`; `screenshotPath` is deleted rather than
  deprecated, so the compiler enumerated its three call sites, which now
  share one renderer instead of three copies of the same concatenation.
- `HealthCheckResult` carries them, including on the hook-failed branch,
  where they matter most: the hook died, so there are no named checks to
  explain why. They are appended to each failing item's `details`, which is
  the field that actually reaches an alert — collecting them and stopping
  short of that would have accomplished nothing.
- Retention by AGE (24 hours) plus a per-module size ceiling, pruned on
  write. NOT by run count: for a persistent failure the first artifact set
  carries the original cause and later ones repeat it, so a count rule keeps
  the least informative sets and discards the useful one — at a 15-minute
  cadence, within about an hour of the incident starting.

Also fixes a directory leak introduced with per-run artifact directories:
the directory was created before the capability pre-flight's early return,
which is not inside the `try/finally` that reclaims it, so every such run
left an empty directory behind forever. It is now created once all early
returns are behind it.
