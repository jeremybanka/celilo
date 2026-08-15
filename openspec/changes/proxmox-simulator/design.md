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

> **All eight decided in review, 2026-08-15.** Each is marked with its outcome. Two changed from
> the proposed recommendation: D2 takes the alternative rather than the Docker socket, and D6
> moves to the control-plane network.

### D1 — How real is a simulated LXC? **DECIDED: (b), a real Docker container.**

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

### D2 — How does the simulator start containers? **DECIDED: the harness executes, the simulator only asks.**

The socket was the proposed recommendation; the review took the alternative
(*"this is a great idea. I love it."*), so the simulator does **not** get
`/var/run/docker.sock`.

Instead: the simulator emits an *intent* — "create a container, this image, this zone network,
this address, this SSH key" — and the **harness** consumes it and performs the Docker
operations. The harness already runs outside the rig with the privilege to manipulate it, so
this hands nothing new to anything.

Why it is worth the extra moving part: a container holding the host Docker socket can do
anything to the host's Docker, and a test rig is the last place that should quietly become
true. It also keeps the simulator a pure request/response service, which is what makes its
handlers unit-testable (see D8).

The intent channel is an implementation detail to settle in the spike — a file/queue the
harness polls, or an endpoint the harness exposes to the sim's network. The requirement is only
that **the simulator cannot itself reach Docker**.

> **Flagging my reading, so it is cheap to correct.** The comment was anchored on the paragraph
> containing both "flagged for explicit approval" and the alternative. I read it as endorsing
> the *alternative*, which is also the safer design. If it meant "flagging it was a good idea,
> take the socket", that is a strictly smaller change and nothing before task group 3 depends
> on which way it goes.

### D3 — Pinning the Terraform provider's request sequence. **DECIDED: (b), spike first, then build.**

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

### D4 — Addressing authority. **DECIDED (confirmed in review): the simulator accepts, never invents.**

celilo's IPAM owns vmid and IP. `/cluster/nextid` should answer plausibly for completeness, but
the create path must honour the vmid and CIDR it is handed, and the read-back must return
`network[0].ip` as that CIDR — because `proxmox-state-recovery.ts` parses exactly that field out
of `terraform.tfstate` to recover `target_ip`.

### D5 — The verify surface has a trap worth pre-empting. **DECIDED: return a full permission set.**

`service verify` calls `GET /access/permissions` and computes
`privilegeSeparation = grantedPermissions.size < 20`. A simulator returning only the 11
permissions in `REQUIRED_PERMISSIONS` is diagnosed as a privilege-separated token and **fails
verification while being technically sufficient**. It must return a realistic full set (40-50,
as a real non-separated token does).

### D6 — Where it sits on the network. **DECIDED: `secure-mgmt`, with celilo-mgr.**

The proposal said `internal`. The review corrected it, and the correction is right:

> *"this is control-plane stuff so it should probably live on the same network as celilo-mgr,
> which is a defect of my current production network. if that is too difficult, `internal` is an
> acceptable choice."*

A Proxmox host is not a service the fleet consumes; it is the thing that *creates* the fleet.
That makes it control-plane, and celilo's control plane is `secure-mgmt` — the zone that sits
outside the data-plane tier chain and reaches every tier by trust.

**It is not too difficult, so the fallback is not needed.** `secure-mgmt` is already a
first-class zone in the rig — `10.226.120.0/24` in `ZONE_PREFIXES`, with a gateway in
`ZONE_GATEWAYS` — and `docker-compose-generator.ts` already has a `managementZone ===
'secure-mgmt'` path that puts the management box on its own control-plane network. The
simulator joins that network; no new topology is required.

Either way it is fleet-side, so it needs none of the `public-sim-entrypoint.sh` routing shim
that public simulators carry, and `public-sim-routes.test.ts` does not apply to it. The
containers it creates attach to whichever zone network the module asked for — a Docker
operation, so zone isolation is unaffected and no zone-crossing route is introduced.

**The production defect named in that comment is real and outside this change's scope**, so it
is filed separately rather than carried here: on the live fleet Proxmox is reachable from
`internal` rather than living on the control-plane network. Filed as celilo#794.

### D7 — Driving `service add proxmox` headlessly. **DECIDED (confirmed in review): resolve in the spike; if there is a gap, fix the interview plumbing, never a test-only bypass.**

The command is bus-interview-driven (`withInterviewSession`, `askText`/`askSelect`), and
credentials come from `--api-token-id`/`--api-token-secret` flags or `PROXMOX_API_TOKEN_ID` /
`PROXMOX_API_TOKEN_SECRET` env. The rig has an interview responder, so this *should* work the
way every other interview does — but it has never been exercised, and a headless gap here would
surface as an unanswerable prompt mid-suite, which reads as a plumbing bug rather than a missing
fixture. Verify before writing the suite. If a gap exists, the fix belongs in celilo's interview
plumbing, not in a test-only bypass.

### D8 — MSW and `@mswjs/data`. **DECIDED: `@mswjs/data` for the model; MSW for the client's unit tests; NOT MSW for the rig's transport.**

Raised in review: *"I am a big fan of MSW and @msw/data — can we use this as a fake for
proxmox's REST API?"* Half of it fits well, half of it cannot, and the split is worth stating
precisely because it is not obvious.

**Where MSW cannot help: the rig's transport.** MSW is an *interceptor*, not a server — it
patches `http`/`https`/`fetch` inside the process that installs it. The rig's principal Proxmox
client is the **Terraform provider**: a separate Go binary, in a different container. Nothing
in a Bun process can intercept its traffic. The simulator has to be a real HTTPS socket that
another container, in another language, connects to. So the transport stays a plain Bun HTTPS
server.

**Where `@mswjs/data` fits exactly: the model.** It is separable from the interceptor — a typed
in-memory data layer with entities, relations, CRUD and a query API, no MSW required. That is
precisely the simulator's state: nodes, storages, guests, tasks. Declaring those as a model
beats hand-rolled `Map`s, and gives `/cluster/resources` (which projects heterogeneous rows over
nodes *and* guests) something coherent to query.

**Where full MSW is genuinely the right tool: `api-clients/proxmox.ts`.** That client hand-rolls
`node:https`, and its 240-line test file mocks no HTTP at all — so every request-building and
response-parsing path in a 1,169-line file is untested. Whether it sends
`PVEAPIToken=<id>=<secret>`, form-encodes POST bodies, unwraps `{data}`, and treats 401
distinctly are all currently unasserted. MSW is in-process, Node-side, and ideal for exactly
that.

**And the two compose.** One `@mswjs/data` model can back both — MSW handlers over it for the
client's unit tests, an HTTPS server over it for the rig — so the fake celilo's unit tests
believe and the fake its e2e believes cannot drift apart. That is a better outcome than either
alone, and it is the reason to take the suggestion rather than decline it.

**To verify in the spike:** that `@mswjs/data` and MSW v2 behave under Bun. Neither is currently
a dependency anywhere in this repo, so this is new ground and not something to assume.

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
