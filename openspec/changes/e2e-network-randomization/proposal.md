## Why

celilo's product code no longer assumes a specific network range — the `internal` placement
zone is discovered from the management box's primary interface, and `dmz`/`app`/`secure` are
provided by a firewall module (that work shipped). The operator's stronger goal is a harness
that proves *no residual assumption of a specific range* survives anywhere in the integration
path — module hooks, Ansible templates, capability wiring, or the harness itself:

> "it would actually be nice if the harness sets internal to be ANY RANDOM RFC1918 address
> that is /24 in size. that way we are certain that a specific address range is never
> hard-coded into celilo."

This change is fully unshipped. Today ~97 hard-coded `192.168.0.x` literals span ~15 e2e
test files plus the generator, `types.ts`, and `fixtures.ts`. Randomizing the `internal`
/24 per run means randomizing the docker internal network to match, deriving every internal
IP from the random base, and giving tests a literal-free way to reference internal hosts.

(The cheaper *product-level* guarantee — a unit test on celilo-mgmt's `parseInternalNetwork`
fed a random RFC1918 /24 — ships with the firewall work and is out of scope here. This
change is the additional integration-level guarantee on top.)

## What Changes

- At network build the harness SHALL pick a **random RFC1918 /24** for `internal`, avoiding
  the public-sim ranges and the `dmz`/`app`/`secure` ranges, and SHALL seed/log the chosen
  base so a failing run is reproducible.
- The docker internal network CIDR SHALL be set from the same random base (it must match
  celilo's idea of `internal`, or allocations and reachability break).
- **Every** internal IP SHALL be derived from the random base by last octet (`fw-main` →
  `<base>.254`, `dns-int` → `<base>.10`, gateway → `<base>.1`, …) instead of literals.
- The harness SHALL set celilo's `network.internal.subnet` (and gateway) from the same base
  — the honest value for that run.
- Tests SHALL reference internal hosts through an **IP-helper API** (e.g.
  `net.internalIp('fw-main')`) rather than embedding `192.168.0.x` literals.
- (Optional) the same randomization MAY extend to `dmz`/`app`/`secure`, driven by the
  firewall module's provided-networks config.

## Capabilities

### New Capabilities

- `e2e-network-randomization`: the e2e harness randomizes the `internal` /24 per run,
  derives all internal IPs from it, configures celilo and docker from the same base, and
  exposes a literal-free IP-helper to tests.

### Modified Capabilities

<!-- none: no existing OpenSpec capability contract changes; harness-internal work. -->

## Impact

- `packages/e2e/src/docker-compose-generator.ts` — internal network def + every internal
  `ipv4_address` derived from the random base.
- `packages/e2e/src/types.ts` — `ZONE_GATEWAYS.internal` / internal subnet constant become
  derived, not literal.
- `packages/e2e/src/container-manager.ts` — the `system init` internal seed uses the base.
- `packages/e2e/src/fixtures.ts` — `dns-int` fixtures.
- `packages/e2e/src/network-builder.ts` — the IP-helper test API surface.
- ~15 `*/e2e/*.test.ts` files — de-literalized to the helper (the bulk of the work).
- **Sequencing:** do this only on a green, honest-harness baseline so regression failures
  are not ambiguous.
