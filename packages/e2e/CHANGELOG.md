# @celilo/e2e

## 0.11.0

### Minor Changes

- 553ded2: Move the simulated network off the real fleet's address space (#539).

  Every simulated PRIVATE zone now lives inside `SIM_PRIVATE_SUPERNET`
  (`10.226.0.0/16`), declared once in `src/types.ts` and derived from there by the
  compose generator, the zone classifier and the harness's `system init`:

  | zone        | was            | now             |
  | ----------- | -------------- | --------------- |
  | internal    | 192.168.0.0/24 | 10.226.1.0/24   |
  | dmz         | 10.0.10.0/24   | 10.226.10.0/24  |
  | app         | 10.0.20.0/24   | 10.226.20.0/24  |
  | secure      | 10.0.30.0/24   | 10.226.30.0/24  |
  | secure-mgmt | 10.0.120.0/24  | 10.226.120.0/24 |

  Host octets are unchanged, so `caddy` is still `…10.10`. The public side
  (`isp-external`, `internet-external`) is untouched.

  **Breaking for consumers**: any test that places a machine at a literal old
  address (`.dmz({ caddy: '10.0.10.10' })`) must be renumbered — prefer
  `zoneIp('dmz', 10)`, newly exported alongside `SIM_PRIVATE_SUPERNET`.

  Why: the sim's zones used to be byte-identical to a production celilo fleet's,
  so a leaked stack on celilo's own forgejo-builder (which lives in the real dmz)
  claimed the builder's own /24 and blackholed every containerized CI job's route
  to the forge. Teardown cannot prevent that — a SIGKILL runs no handler — so the
  addresses moved instead. The better reason: nothing may be magic about the octets
  production happens to use.

  Also fixes a real bug the renumber exposed: fw-main's "don't NAT between
  segmented zones" rule was written as `-s 10.0.0.0/8 -d 10.0.0.0/8`, which only
  meant "protected↔protected" because `internal` happened to be numbered out of
  192.168/16. It now takes the zone list explicitly (`PROTECTED_SUBNETS`).

  `src/address-plan.test.ts` is the recurrence gate.

### Patch Changes

- 9803d80: Take the real internet off the e2e target-machine readiness path. `target-setup`
  no longer pre-warms the apt cache at boot — the indexes are baked into the target
  images instead — so a machine reports ready in ~100ms regardless of whether an
  external package host is reachable. Previously the pre-warm's `apt-get update`
  blackholed against `dl.cloudsmith.io` whenever it ran before the sim's firewall
  installed its NAT, eating 64s of a 60s budget and surfacing as
  "Timeout waiting for &lt;machine&gt; target-setup" (#560).

## 0.10.4

### Patch Changes

- 8b15983: cele2e teardown now removes its volumes, not just containers and networks.

  Nothing removed them by name; the only thing that would have was
  `docker compose down --volumes`, the same best-effort call that silently does
  nothing without a resolvable compose file. 58 leaked `celilo-e2e-<ts>_ssh-keys`
  volumes were found on the builder, the oldest months old. The start-of-run
  crash-recovery sweep now reuses the same by-name teardown so the two paths
  cannot drift apart, and sweeps volumes by prefix as well — a volume can outlive
  every container and network of its project, which is how the pile formed.

- Updated dependencies [c8142dc]
  - @celilo/event-bus@0.1.10

## 0.10.3

### Patch Changes

- fd88901: Make failure-path teardown actually remove the per-test project.

  The previous fix wired teardown to `exit` so it fires when a run fails, which
  was necessary but not sufficient: the command it ran was `docker compose -p
<project> down` with no `-f` and no cwd. Compose resolves the project from a
  compose file in the current directory, an exit handler has no reliable cwd, so
  it exited "no configuration file provided", the surrounding `catch {}` swallowed
  it, and nothing was removed. The handler fired and tore down nothing.

  Teardown now removes containers and networks by project name, which needs no
  compose file and no working directory. Compose is still attempted first (it
  also drops volumes and orphans) but is treated as best-effort. Per-test projects
  are `celilo-e2e-<timestamp>` and the shared project is `celilo-e2e-shared`, so a
  name filter for one can never match the other.

- 3f40608: The signal-cli simulator rejected the linked account as an unregistered
  recipient. Note-to-self is a first-class Signal feature and the default
  single-operator setup — the route points at the very number the transport is a
  secondary device of — so no real daemon refuses it. The fake did, which made
  the note-to-self acknowledgement path untestable end to end: the page could not
  be sent, so no token ever existed to reply with.
