---
---

test(e2e): make celilo-apt-deploy host-arch detection portable + give aspect-fanout deploy headroom

Empty changeset — test-only, no package release. Two fixes surfaced by a full
`cele2e run --ci-safe` regression (ce-x4o):

- `modules/celilo-apt-repo/e2e/celilo-apt-deploy.test.ts`: derive the host arch
  from `process.arch` instead of shelling out to `dpkg --print-architecture`,
  which doesn't exist on a macOS host (the Linux CI runner has it, so the
  nightly stayed green while local runs failed all 7 stages).
- `modules/knot-unbound-internal/e2e/aspect-fanout.test.ts`: raise the
  knot-deploy sub-timeout 180s→240s (and the test wrapper 240s→300s, still under
  the 300s cap). It's the heaviest deploy in the suite (knot + fan-out to 5
  targets in one command); 180s is a thin margin that once timed out at the
  first apt-cache task under full-run host contention, though the isolated
  deploy finishes in ~140s.

Touches only `modules/*/e2e/*.test.ts`; no workspace package source.
