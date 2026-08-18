## Why

**A base-module aspect reaches the systems that existed when the providing module
deployed, and nothing afterwards.** `planAspectFanOut` (`services/aspect-runner.ts`)
enumerates the fleet at the moment of fan-out; the only caller is
`maybeRunAspectForTrigger` with `trigger: 'on_install'`, wired into the two success
paths of `deployModuleImpl`. A system provisioned later is never enumerated, never
asked to run the role, and never reported as missing it. It is a silent, permanent
misconfiguration of a host celilo believes it configured.

For `knot-unbound-internal`'s `dns-client-config` aspect that means every module
deployed after the internal resolver keeps its boot-time `/etc/resolv.conf` and
**cannot resolve any fleet-internal name**. The internal FQDN resolves through public
DNS to the firewall's external address and the connection is refused for want of
hairpin NAT.

Measured on celilo#902, one cele2e run, all five systems provisioned through the
proxmox simulator:

| system | address | `nameserver` | |
|---|---|---|---|
| caddy | `10.226.10.10` | `10.226.10.11` (knot) | OK |
| authentik | `10.226.20.10` | `10.226.10.11` (knot) | OK |
| knot-unbound-internal | `10.226.10.11` | `10.226.10.11` | OK |
| caddy-internal | `10.226.10.12` | `203.0.113.1` (public) | **WRONG** |
| wireguard-manager | `10.226.20.11` | `203.0.113.1` (public) | **WRONG** |

caddy and authentik existed when knot deployed. caddy-internal and wireguard-manager
were created after it. The split is exactly "existed at fan-out time" vs "created
later"; nothing else correlates. celilo's `dns.primary` config, the Ansible role, the
split-horizon answers, and app→dmz routing were each verified correct. `technitium`
carries the same `base_module_aspect` shape, so the live fleet is affected identically.

The spec already requires the fixed behaviour. `openspec/specs/base-module-aspects/spec.md`,
under *Fan-out triggers are module-declared and fire all relevant aspects*, carries the
scenario **"A new system joins a target zone → every approved aspect whose
`applicable_zones` includes that zone SHALL run on the new system in a single
fleet-deployment pass."** `on_new_system_in_zone` exists in the manifest trigger enum
(`manifest/schema.ts:806`). Nothing anywhere fires it. This change is implementation of
a written requirement, not a change of intent.

## What Changes

- **Aspects converge when a system is created, not only when a provider deploys.** A new
  `reconcileAspectsForSystems()` walks every installed module with an approved aspect
  whose `applicable_zones` covers the new system's zone, and runs each one scoped to
  that system alone.
- **The reconcile runs inside the deploy, before the new system's own Ansible**, so a
  module's playbook and its `on_install` hook already see a correctly configured host.
- **`machine add` reconciles too** — a pool machine joining a zone is a new system by the
  same definition.
- **Zone coverage is what gates an inbound reconcile, not the aspect's `triggers` list**
  (design D2). `triggers` stays a provider-side vocabulary.
- **`celilo module pause <provider>` is the escape hatch** for a wedged aspect — it
  already exists, and the reconcile skips paused providers.
- **New `celilo system doctor --deep`** verifies aspect coverage by evaluating each
  approved aspect against its entitled systems in Ansible check mode, classifying each host
  applied / missing / **not measurable**; `--fix` converges the missing. **No new table and
  no migration**: the entitled set is derived from the rows that already decide fan-out, and
  coverage is measured on the host rather than read from a stored claim.
- **The spec gains an explicit requirement** for convergence on system creation, its
  ordering guarantee, and its failure semantics.

## Impact

- `apps/celilo/src/services/aspect-runner.ts` — target scoping, the new reconcile entry point
- `apps/celilo/src/services/module-deploy.ts` — call site before Ansible
- `apps/celilo/src/cli/commands/machine-add.ts` — call site after `addMachine`
- `apps/celilo/src/services/deploy-ansible.ts` — `--check` support
- `apps/celilo/src/services/fleet-checks.ts` + `cli/commands/system-doctor.ts` — the gate
- `openspec/specs/base-module-aspects/spec.md`
- No module manifest changes, no schema change, no migration. No re-approval interview (see D2).
