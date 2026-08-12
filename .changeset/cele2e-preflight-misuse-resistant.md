---
'@celilo/e2e': minor
---

Make cele2e misuse-resistant: preflight the environment instead of failing later and elsewhere (celilo#704)

Every foot-gun addressed here shared one shape — the mistake was silent, and the
failure surfaced later and somewhere unrelated, so each was first diagnosed as a
product bug. All are mechanically detectable before a run starts.

- **`cele2e doctor`** — one answer to "is my environment sane?": lock state and
  heartbeat age, the baked management images (present *and* still running
  `/startup.sh`), base images the next build would have to fetch, `celilo-e2e-*`
  debris, and reclaimable disk. `run` calls it as an implicit preflight and
  refuses before starting a run that cannot succeed.
- **`cele2e last [--json]`** — `{runId, resultsDir, total, passed, failed,
  skipped}`, and every run prints its results directory at start and end.
  Inferring it from `ls -t results | head -1` returns the previous run's numbers
  when a run refuses to start, which reads as a clean pass.
- **Own-session `kept` locks auto-release.** `run` after `run --keep` from the
  same branch+worktree proceeds with a notice; another session's kept lock still
  exits 3.
- **Stale-heartbeat holders are flagged `SUSPECT`.** A wedged build keeps a live
  PID, so PID-liveness cannot see it; `status` and `doctor` now print heartbeat
  age and call it out. Surfaced, never auto-reclaimed.
- **`build-infra` bounds each image build** (15 min) instead of hanging
  indefinitely, and a build failure naming an image reference is explained as a
  missing local image with the `docker pull` remedy rather than as a network
  error.
- **Staged-suite summaries separate real failures from cascade-skips**
  (`1 failed, 8 skipped (blocked by an earlier stage)`), so one bad fixture line
  no longer reports as N defects.
