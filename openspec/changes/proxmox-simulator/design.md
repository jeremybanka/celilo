# Proxmox simulator — design

## Context

celilo talks to Proxmox in exactly two places, and they have very different fidelity demands.

**Terraform**, via `telmate/proxmox` pinned to `3.0.2-rc07`, declares `proxmox_lxc` (10 modules)
and `proxmox_vm_qemu` (2). The provider's request sequence is decided inside the provider, not
in this repo — see D3, the one genuine unknown here.

**celilo's own `ProxmoxClient`** — all of it in `apps/celilo/src/api-clients/proxmox.ts`, no
shelling out to `pct`/`qm` — makes plain HTTPS calls with `Authorization: PVEAPIToken=<id>=<secret>`
and `rejectUnauthorized: false`. The endpoints it needs are enumerable and small:

| purpose | endpoint |
|---|---|
| connectivity | `GET /version`, plus a raw TCP connect from `proxmox-preflight.ts` |
| verify | `GET /access/permissions` |
| nodes | `GET /nodes`, `GET /nodes/{n}/status` |
| storage | `GET /nodes/{n}/storage`, `.../storage/{s}/status`, `.../storage/{s}/content` |
| the workhorse | `GET /cluster/resources` — node capacity, guest status, vmid→node, free vmid |
| power | `POST /nodes/{n}/{lxc,qemu}/{vmid}/status/{start,shutdown}` |
| templates | `GET /nodes/{n}/aplinfo`, `POST /nodes/{n}/aplinfo`, `GET /nodes/{n}/qemu` |
| tasks | `GET /nodes/{n}/tasks/{UPID}/status` — polled to `stopped` / `exitstatus: OK` |

**The simplification that makes this tractable, verified in the code:** celilo's IPAM allocates
the vmid and container IP *before* Terraform runs, storing them as `__ipam_vmid` /
`__ipam_container_ip` and injecting them into the template as `$infra:main.vmid` /
`$infra:main.cidr`. Terraform is **told** the address; it does not discover one. So the
simulator never has to invent addressing — it accepts what it is given and must make that
address real.

There is no container-migrate call and no resize call: both are observational or
redeploy-driven. That removes a swathe of API surface from scope.

## User's Vision

From the #791 review: *"maybe we should go ahead and make a proxmox simulator at this point?"* —
in the context of accepting that `cele2e run --all` would go green on a change that breaks every
Proxmox deploy, and agreeing that a container fixture is a prerequisite for the deploy/IPAM step
rather than an afterthought.

The rig's standing doctrine applies: it is a faithful simulation, not a convenience harness. A
simulator that always says yes is explicitly listed among the prohibited cheats.

## Design Decisions

### D1 — How real is a simulated LXC? **RECOMMENDED: a real Docker container.**

- **(a) Pure HTTP mock.** Terraform succeeds, then Ansible has nothing to SSH to and the deploy
  fails at the first task. Only useful for testing celilo up to the Terraform boundary — which
  is the half that already works.
- **(b) Real Docker container** on the requested zone network, at the requested static IP,
  running `sshd` with the fleet public key. This is what `Dockerfile.target-machine` already
  provides for the machine pool, so the artefact exists. The deploy then runs for real: Ansible
  connects, roles apply, health checks answer. **Recommended.**
- **(c) Nested virtualisation / real Proxmox.** Not available in the rig.

(b) is the only option under which a green run means anything, and the machine-pool image makes
it much cheaper than it sounds.

### D2 — How does the simulator start containers? **RECOMMENDED: the Docker socket, scoped.**

Creating a container from inside a container means either mounting `/var/run/docker.sock` or
running a docker-in-docker daemon. The socket is simpler and is already how the harness itself
manipulates the rig.

It is worth naming what it costs: a simulator with the host Docker socket can do anything to the
host's Docker. That is acceptable for a test rig running on a developer machine and would not be
acceptable anywhere else. **This is flagged for explicit approval rather than assumed** — an
alternative is to have the simulator emit an intent onto a queue that the *harness* (already
privileged, outside the rig) executes, at the cost of a moving part.

### D3 — Pinning the Terraform provider's request sequence. **RECOMMENDED: spike first, then build.**

This is the honest unknown. What `telmate/proxmox@3.0.2-rc07` actually calls — the create POST,
UPID polling, the read-back of `config` and `status/current`, `/cluster/nextid`, refresh
behaviour — lives in the provider's source, not in this repo, and guessing it is how this kind
of work turns into a week of blind iteration.

- **(a) Estimate from the provider's docs and iterate against failures.** Cheap to start,
  unbounded to finish.
- **(b) Spike: run a real `terraform apply` against a recording reverse-proxy** that logs every
  request and returns canned responses, and let the captured transcript define the endpoint
  list. A day, and it converts the unknown into a specification. **Recommended.**
- **(c) Swap the provider for a local stub provider.** Removes the real provider from the test
  path, so it stops testing what production runs. Rejected.

The plan below front-loads (b) as task group 1 and treats its output as the input to everything
after — **including the estimate**, which cannot honestly be given before it.

### D4 — Addressing authority. **DECIDED by the code: the simulator accepts, never invents.**

celilo's IPAM owns vmid and IP. `/cluster/nextid` should answer plausibly for completeness, but
the create path must honour the vmid and CIDR it is handed, and the read-back must return
`network[0].ip` as that CIDR — because `proxmox-state-recovery.ts` parses exactly that field out
of `terraform.tfstate` to recover `target_ip`.

### D5 — The verify surface has a trap worth pre-empting.

`service verify` calls `GET /access/permissions` and computes
`privilegeSeparation = grantedPermissions.size < 20`. A simulator returning only the 11
permissions in `REQUIRED_PERMISSIONS` is diagnosed as a privilege-separated token and **fails
verification while being technically sufficient**. It must return a realistic full set (40-50,
as a real non-separated token does).

### D6 — Where it sits on the network. **RECOMMENDED: a zone network, not `internet-external`.**

A Proxmox host is fleet-side infrastructure, so it belongs on a zone network (`internal`) and
needs none of the `public-sim-entrypoint.sh` routing shim that public simulators carry. The
containers it creates attach to whichever zone network the module asked for — a Docker
operation, so zone isolation is unaffected and no zone-crossing route is introduced.

### D7 — Driving `service add proxmox` headlessly. **OPEN — must be resolved in the spike.**

The command is bus-interview-driven (`withInterviewSession`, `askText`/`askSelect`), and
credentials come from `--api-token-id`/`--api-token-secret` flags or `PROXMOX_API_TOKEN_ID` /
`PROXMOX_API_TOKEN_SECRET` env. The rig has an interview responder, so this *should* work the
way every other interview does — but it has never been exercised, and a headless gap here would
surface as an unanswerable prompt mid-suite, which reads as a plumbing bug rather than a missing
fixture. Verify before writing the suite. If a gap exists, the fix belongs in celilo's interview
plumbing, not in a test-only bypass.

## Implementation Plan

1. **Spike (D3).** Record a real `terraform apply` for `proxmox_lxc` against a logging proxy.
   Output: the exact request sequence, and an estimate for everything below. Also settle D7.
2. **Simulator core.** `/version`, `/access/permissions` (D5), `/nodes*`, `/storage*`,
   `/cluster/resources`, task UPIDs. In-memory state; no persistence needed across a run.
3. **Container creation (D1/D2).** LXC create → Docker container on the zone network at the
   given IP, fleet key installed, `sshd` up. Read-back returns the CIDR (D4).
4. **Rig wiring.** `simulator-ips.ts`, both blocks of `docker-compose-generator.ts`, Dockerfile,
   `doctor` awareness.
5. **The fixture.** `service add proxmox` against the simulator; deploy one module onto it.
6. **`proxmox_vm_qemu`.** Only `forgejo-builder` and `vm-smoke` use it. Deliberately last, and
   droppable if the LXC path is what 2.2.2 needs.

## Testing Strategy

- Unit tests beside the simulator for request/response shapes, as `namecheap-ddns` does.
- The gate that matters: a new e2e suite deploying a module through the container service, then
  asserting on what the machine-pool path cannot reach — a `module_systems` row with the IPAM
  address, `target_ip` in the generated host_vars, and a reserved `dns_ingress_ip` that does
  **not** move across a second `module generate`. That last one is the idempotence guard whose
  loss re-allocates the resolver's DNAT ingress on every generate; it currently has no test at
  all.
- Prove the gate fails (Rule 7.6): break the read-back deliberately and confirm the suite goes
  red. A container-path suite that cannot fail is worth nothing here.

## Critical Files

- `apps/celilo/src/api-clients/proxmox.ts` — the client whose expectations define the surface.
- `apps/celilo/src/services/proxmox-preflight.ts` — the raw TCP probe before every Terraform run.
- `apps/celilo/src/services/proxmox-state-recovery.ts` — parses `network[0].ip` from tfstate (D4).
- `apps/celilo/src/services/infrastructure-variable-resolver.ts` — throws when vmid/target_ip absent.
- `apps/celilo/src/templates/generator.ts` — `injectProxmoxDns()`, IPAM injection.
- `modules/homebridge/terraform/main.tf.tpl` — representative LXC template.
- `packages/e2e/src/docker-compose-generator.ts` — wiring, **two** blocks.
- `packages/e2e/docker/Dockerfile.target-machine` — the SSH-able container image to reuse.
