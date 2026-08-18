---
"@celilo/cli": minor
---

Base-module aspects now reach systems created after their provider deployed (celilo#902)

A base-module aspect fanned out to every applicable system that existed at the moment the
providing module deployed, and to nothing afterwards. A system provisioned later was never
enumerated, never asked to run the role, and never reported as missing it. For
`knot-unbound-internal`'s `dns-client-config` that meant every module deployed after the
internal resolver kept its boot-time `/etc/resolv.conf` and could not resolve any
fleet-internal name — silently, with a green deploy on top. `technitium` carried the same
shape.

- `reconcileAspectsForSystems` applies every approved aspect covering a new system's zone,
  called from the deploy between the SSH wait and Ansible (so a module's playbook and
  `on_install` see a correctly configured host) and from `machine add`.
- Eligibility is `applicable_zones` plus operator approval. An aspect's `triggers` list is
  deliberately not consulted, so no manifest changes and no re-approval are needed, and
  correct convergence is not opt-in per module.
- An inbound aspect failure fails the deploy that created the system — deliberately the
  opposite of a provider-side fan-out, which still converges forward. Nothing is rolled
  back; re-running the deploy converges on the same system.
- `celilo module pause <provider>` skips its aspect, the escape hatch for a wedged one.
- New `celilo system doctor --deep [--fix]` verifies aspect coverage by evaluating each
  role against its entitled hosts in Ansible check mode, reporting applied / missing / not
  measurable. No new tables and no migration: the entitled set is derived from the code
  that performs the fan-out, and coverage is measured on the host rather than read from a
  stored claim.
