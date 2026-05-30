# E2E Network Randomization

## Status

**Draft — captured 2026-05-29, deferred.** Spun out of
[NETWORK_CONFIG_TO_FIREWALL.md](./NETWORK_CONFIG_TO_FIREWALL.md) review.
Not blocking that work; intended as a focused follow-up once the
honest-harness change has landed and the regression is green.

## Context

[NETWORK_CONFIG_TO_FIREWALL.md](./NETWORK_CONFIG_TO_FIREWALL.md) removed
celilo's hard-coded network defaults: the `internal` zone is now
*discovered* from the management box's primary interface, and
`dmz`/`app`/`secure` are *provided* by a firewall module. That fixes the
**product**: celilo no longer assumes `192.168.0.0/24` anywhere.

The operator's stronger goal:

> "it would actually be nice if the harness sets internal to be ANY
> RANDOM RFC1918 address that is /24 in size. that way we are certain
> that a specific address range is never hard-coded into celilo."

A randomized internal subnet per e2e run would catch *any* residual
assumption of a specific range — not just in product code, but anywhere
in the integration path (module hooks, Ansible templates, capability
wiring, the harness itself).

## Why this is bigger than changing one config value

celilo's `network.internal.subnet` is not free-floating — it must match
two real things:

1. **The docker internal network's CIDR.** Containers get IPs from the
   docker network; if celilo's idea of `internal` differs, allocations
   and reachability break.
2. **The internal machine IPs.** `celilo machine add 192.168.0.254`
   infers the machine's zone by matching its IP against
   `network.internal.subnet` (`inferZoneFromIP` /
   `zone-detector.ts`). A mismatch means internal machines get no zone
   and deploys fail.

So randomizing `internal` means randomizing the **docker internal
network** too, deriving **every** internal IP from the random base, and
giving tests a way to reference internal hosts without literals.

## Footprint (assessed 2026-05-29)

~97 hard-coded `192.168.0.x` references across ~15 e2e test files, plus
the generator, `types.ts`, and `fixtures.ts`. The literals are not just
the subnet — they include:

- `fw-main` internal interface (`192.168.0.254`, `.1` in some
  topologies)
- `dns-int` (`192.168.0.10`, `192.168.0.53`)
- zone gateways / DHCP-range markers (`192.168.0.250`)
- the management box, and per-test machine IPs (`machine add
  192.168.0.x`)

Key sources:
- `packages/e2e/src/docker-compose-generator.ts` — internal network def
  + every internal `ipv4_address`.
- `packages/e2e/src/types.ts` — `ZONE_GATEWAYS.internal`,
  internal subnet constant.
- `packages/e2e/src/container-manager.ts` — the `system init` internal
  seed.
- `packages/e2e/src/fixtures.ts` — `dns-int` fixtures.
- ~15 `*/e2e/*.test.ts` files referencing internal IPs as literals.

## Design sketch

1. **Per-run random internal /24.** At network build, pick a random
   RFC1918 /24 (e.g. from `10.0.0.0/8` or `172.16.0.0/12`, avoiding the
   public-sim ranges `100.100.0.0/16` and the dmz/app/secure
   `10.0.{10,20,30}.0/24`). Seed/log it so a failing run is
   reproducible (pass the chosen base in via `args`-style injection,
   not `Math.random()` at an un-loggable point).
2. **Derive all internal IPs by last octet.** `fw-main` →
   `<base>.254`, `dns-int` → `<base>.10`, gateway → `<base>.1`, etc.
   The generator computes these from the random base instead of
   literals.
3. **celilo config from the same base.** The harness sets
   `network.internal.subnet=<base>/24` (and gateway) — the honest value
   for that run.
4. **Test IP-helper API.** Replace literal internal IPs in tests with a
   helper, e.g. `net.internalIp('fw-main')` / `net.hosts.fwMain`, so
   tests never embed `192.168.0.x`. This is the bulk of the work.
5. **(Optional) extend to dmz/app/secure.** The operator asked for
   `internal` specifically, but the same hard-coding exists for the
   other zones (`10.0.{10,20,30}.0/24`). Randomizing those too is a
   natural extension once the internal pattern is proven — they'd be
   driven by the firewall module's provided-networks config rather than
   the harness.

## Relationship to the cheaper product-level guarantee

The product-level certainty ("celilo never assumes a range") is covered
much more cheaply by a unit test on celilo-mgmt's discovery parser
(`parseInternalNetwork`) fed a *random* RFC1918 /24 `ip route` fixture,
asserting celilo uses exactly that. That test ships with
NETWORK_CONFIG_TO_FIREWALL Phase 1 and is the 80/20. This doc's
e2e-level randomization is the additional integration-level guarantee.

## Scope / phasing

- **Phase A — generator + types parameterization.** Random internal
  base; derive internal IPs; `types.ts` + `container-manager.ts` use it.
- **Phase B — test IP-helper API + de-literalize tests.** The ~97
  references. Mechanical but broad.
- **Phase C — (optional) randomize dmz/app/secure** via the firewall
  module's provided-networks.

Do this only on a green, honest-harness baseline — randomizing while the
honest-harness change is in flight would make regression failures
ambiguous (was it the topology change or the randomization?).

## Critical files

- `packages/e2e/src/docker-compose-generator.ts`
- `packages/e2e/src/types.ts`
- `packages/e2e/src/container-manager.ts`
- `packages/e2e/src/fixtures.ts`
- `packages/e2e/src/network-builder.ts` (test API surface for the
  IP-helper)
- ~15 `*/e2e/*.test.ts` files

## Related

- [[v2/NETWORK_CONFIG_TO_FIREWALL.md]] — removed the product-level
  hard-coding; this is the stronger e2e guarantee on top.
- [[v2/E2E_STATIC_CHECK.md]] — sibling e2e-harness-integrity doc.
