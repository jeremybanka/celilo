## Why

**The rig cannot deploy a container.** Every one of the 38 e2e suites places modules on the
machine pool via `machine add`; not one uses a `container_service`. The deploy output says so
itself on every run:

```
(auto-managed, not applicable this deploy: vmid, target_node, lxc_template,
 target_ip, gateway, vlan, dns_ingress_ip)
```

Those seven variables are the entire Proxmox path — IPAM allocation, the deployed-system
recording that makes a host addressable, the infrastructure-variable resolver, the DNS-ingress
reservation — and none of them is exercised by anything. `cele2e run --all` returns green
without having touched the code path that provisions most of a real fleet.

This is not a hypothetical gap. It is the same shape as the defect that produced the
2026-08-14 DNS outage: a gate structurally unable to observe the failing case, reporting
success with complete confidence.

**It is now blocking.** `derived-value-recomputation` task 2.2 was decided as a sequenced
migration (see that change's `decision-brief-2.2.md`), and its step 2.2.2 rewrites exactly this
path: `infrastructure-variable-resolver` (which throws `IPAM allocation not found` if its rows
vanish), `deployed-systems`, `deploy-planner`, `proxmox-state-recovery`, and the
`dns_ingress_ip` allocation guard. Without a container path in the rig that step is verifiable
by code review alone, and a green suite would be affirmative evidence of nothing.

## What Changes

- A **Proxmox API fake** ships as `@celilo/terraform-fake`, an open-source published workspace
  package: an HTTPS service speaking enough `/api2/json` for the pinned `telmate/proxmox`
  Terraform provider and for celilo's own `ProxmoxClient`. Publishing forces it to stay pure —
  no Docker, no celilo imports — with provisioning supplied by the caller as a callback (D9).
- Creating an LXC SHALL create a **real Docker container** on the requested zone network at the
  address celilo allocated, running `sshd` with the fleet key — so Ansible then configures a
  genuinely reachable host. A mock that returns success without a host would let the deploy
  "pass" while proving nothing, which is the placebo the house rules forbid.
- `cele2e` gains a container-path fixture: `celilo service add proxmox` pointed at the
  simulator, and at least one module deployed onto it rather than onto the machine pool.
- The existing machine-pool suites are untouched. This adds a path; it removes none.

## Capabilities

### New Capabilities
- `e2e-container-path`: the rig can provision through a container service, so the Proxmox
  deploy path is gated rather than assumed.

## Impact

- `packages/terraform-fake/` — new published package: the pure fake.
- `packages/e2e/docker/Dockerfile.proxmox-sim` — new image wrapping it, supplying the
  container-provisioning callback; this is the container that holds the Docker socket (D2, D9).
- `packages/e2e/src/simulator-ips.ts`, `packages/e2e/src/docker-compose-generator.ts` — wiring,
  in **both** compose blocks (shared infra and per-test).
- `e2e/tests/` — a new container-path suite.
- **No `apps/celilo` production code changes are expected.** If the simulator cannot be made to
  work without changing celilo, that is a finding about celilo's testability and should be
  raised rather than absorbed.

## Open questions for review

Three decisions in `design.md` are genuinely open and are the reason this is a proposal rather
than a branch: **D3** (how the unknown Terraform-provider request sequence gets pinned down),
**D2** (giving a rig container the Docker socket), and **D7** (whether `service add proxmox`
can be driven headlessly today). D3 in particular has an honest unknown in it — the provider's
call sequence is not discoverable from this repo — and the plan front-loads a spike to measure
it rather than estimating around it.
