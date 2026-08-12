# @celilo/e2e

## 0.12.0

### Minor Changes

- f5e52ea: An off-fleet vantage point in the e2e rig: a second public resolver and an IP
  echo service.

  The topology could not express the question celilo's `public_dns` check asks.
  `system init` points celilo at comcast-resolver, and celilo refuses to accept a
  resolver it already uses as evidence about the public internet — correctly,
  since a check that used the fleet's own resolver would pass whatever the
  internet sees. So there was no off-fleet resolver to check _from_, and nothing
  to supply the expectation.

  - `public-resolver` (`SIMULATOR_IPS.PUBLIC_RESOLVER`) — the rig's 1.1.1.1, a
    peer of comcast-resolver rather than a replacement. Same image, different
    startup: it sits on `internet-external` with the authoritative servers.
  - `ip-echo` (`SIMULATOR_IPS.IP_ECHO`) — the rig's api.ipify.org. Reports the
    source address a request appears to come from, which for the customer fleet
    is the firewall's external address after SNAT.

  Both are ordinary `internet-external` simulators and are covered by the
  existing `public-sim-routes` recurrence gate — which caught them shipping
  without the ISP-edge return route, the failure that made the new e2e stage pass
  for the wrong reason before it was fixed.

- bed9192: Let the `fw-isp` router simulator impersonate either supported ISP router.

  The simulator now reads a `ROUTER_VENDOR_PREFIX` env var and emits/accepts the
  matching TR-181 vendor extension parameters, so one simulator covers both the
  GreenWave C4000XG (`X_GWS_Via` + the chipset-named `X_LANTIQ_COM_INTERFACE`) and
  the Axon Networks Q1000K (`X_AXON_Via` + `X_AXON_INTERFACE`). Select it from a
  test with the new `NetworkBuilder.axonRouter()`; the default is unchanged, so
  existing suites see the GreenWave spelling exactly as before.

### Patch Changes

- Updated dependencies [f25be78]
  - @celilo/event-bus@0.4.0

## 0.11.3

### Patch Changes

- Updated dependencies [778528e]
  - @celilo/event-bus@0.3.0

## 0.11.2

### Patch Changes

- 11033fe: Add `scripts/consumer-paths-changed.ts`: decides whether a push touches the npm-consumer-smoke consumer path, reading the push payload's `commits[].added/modified/removed`. This replaces `npm-consumer-smoke.yml`'s `on.push.paths` trigger filter, which made a required status check that often posted no status at all. Every uncertainty (truncated commit list, unrecognised payload, non-push event) resolves to "run it".

## 0.11.1

### Patch Changes

- 1347990: Report the FIRST failing test as a suite's failure, not a downstream cascade. In a staged suite every later stage fails on purpose via `requireStage`, so picking the failure by content rather than by order named a skipped stage's symptom as the cause — a stage-0 timeout was reported as "Module 'namecheap' not found" from stage 1.
- 5cf6821: Lint and typecheck every directory that ships code, not just the two apps
  (celilo#582).

  CI's biome and tsc gates named `apps/celilo` and `apps/wellspring` by hand, so
  `packages/*` — the code that runs on the fleet — was never inspected by either.
  This clears the ~290 lint violations and 17 type errors that accumulated there
  and adds a whole-repo gate so the next one fails its own PR.

  Behaviour changes worth naming:

  - `@celilo/capabilities` test files were never typechecked at all (`tsconfig`
    lacked `bun-types`, so every `bun:test` import was an unresolved module). They
    are now.
  - `@celilo/capabilities` `caddyfile.test.ts` matched on `[^]*?` — a negated
    _empty_ character class, which matches anything — now `[\s\S]*?`.
  - `@celilo/event-bus` `subscribe()` throws if the row it just wrote cannot be
    read back, instead of returning a non-null-asserted value.
  - `@celilo/cli`'s module-types generator emits `Record<string, never>` for a
    module with no config surface (`= {}` means "any non-nullish value", the
    opposite), and no longer emits trailing whitespace that made a formatter run
    turn `celilo module types check` red.

  Everything else is formatting and lint-rule compliance.

- Updated dependencies [5cf6821]
- Updated dependencies [f7177a3]
  - @celilo/cli-display@0.1.10
  - @celilo/event-bus@0.2.0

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
