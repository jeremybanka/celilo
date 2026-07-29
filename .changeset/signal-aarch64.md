---
'@celilo/cli': patch
---

fix(alerting): the notification transport now deploys on aarch64

signal-cli depends on libsignal-client, whose published JAR bundles natives for
linux-x86_64, macOS and Windows — but not linux-aarch64. On an ARM host the
daemon died at startup with "Missing required native library dependency", so
the alerting transport had nowhere to run in an all-ARM fleet.

We now build that native ourselves. The recipe lives with the module
(`modules/signal/build/`), runs during `cele2e build-infra` and produces a
`libsignal-jni` .deb served from our own apt repo; the role installs it on
aarch64 hosts only, since x86_64 uses the JAR's own native. Upstream's build
script already supported the target — they simply do not publish the artifact.

Alongside it, three fixes the e2e surfaced:

- hooks read the daemon address from `systems[]`, not `config.target_ip` —
  the latter is silently `undefined` in a hook, so every check dialled
  "http://undefined:8080" and reported the transport unreachable;
- a never-linked device is DEGRADED, not unhealthy — it is the expected state
  of a fresh install awaiting the QR scan, and failing it made every first
  deploy look broken. A REVOKED link stays a failure, which is the case worth
  paging for;
- an interview question whose delivery fails no longer leaves a record
  claiming it was asked. That record suppressed every retry, so a deploy would
  wait forever on a question nobody received, and nothing was reported.
