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

> **All eight decided in review, 2026-08-15.** Each is marked with its outcome. One changed from
> the proposed recommendation — D6 moves to the control-plane network — and D8 was added and then
> corrected. D2 stands as proposed: the Docker socket.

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

### D2 — How does the simulator start containers? **DECIDED: mount the host Docker socket.**

Confirmed in review — the socket *was* the idea being endorsed. (I had first read the comment as
favouring the alternative and flagged that reading in this document; the flag is what surfaced
the misread, so it is worth keeping the habit.)

Creating a container from inside a container means either mounting `/var/run/docker.sock` or
running a docker-in-docker daemon. The socket is simpler, and it is already how the harness
manipulates the rig, so it introduces no new *kind* of privilege into the picture — only a new
holder of it.

**What it costs, stated plainly rather than buried.** A simulator holding the host Docker socket
can do anything to the host's Docker: any container, any volume, any network, not merely the
`celilo-e2e-*` ones. That is acceptable here because the rig runs on a developer machine, from
source the developer controls, and is torn down after a run. It would not be acceptable in CI on
shared infrastructure, and it is not a precedent for anything outside `packages/e2e/`.

Two containment measures, cheap enough to be worth taking:

- The simulator names every container it creates with the `celilo-e2e-` prefix, so
  `cele2e doctor` and the by-name cleanup already in the harness can see and remove them. A
  container the debris sweep cannot name is a container that leaks between runs.
- It refuses to touch any container *not* carrying that prefix. This does not contain a
  compromise — anything with the socket can bypass it — but it does contain the far likelier
  problem, which is a bug in the simulator removing something it should not.

The rejected alternative was to have the simulator emit an intent that the harness executes. It
avoids handing out the socket, at the cost of a moving part and an async round-trip inside the
create call, which has to complete before the simulator can report its task UPID as done.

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

### D8 — MSW and the model layer. **DECIDED: one set of MSW handlers, served two ways. AMENDED in implementation: a typed store, not `@mswjs/data`.**

Raised in review: *"I am a big fan of MSW and @msw/data — can we use this as a fake for
proxmox's REST API?"*

**An earlier revision of this document said MSW could not carry the rig's transport, because it
is an interceptor rather than a server. That was wrong**, and the correction came from the
review: *"You can run msw in node and it can be a server. I've done it."* Verified against the
registry — `@mswjs/http-middleware@0.10.3`, peer-depending on `msw >= 2.0.0`, exists precisely
for this:

- `createServer(...handlers)` — spawns an Express server from MSW handlers, `.listen(port)`.
- `createMiddleware(...handlers)` — mounts the same handlers on an existing Express app.

The claim being wrong matters beyond the correction, because it was load-bearing: it was the
reason this document proposed two separate fakes. With it removed, the design gets simpler and
stronger.

**Amendment, 2026-08-16 (implemented in celilo#795, confirmed by the operator).** MSW itself is
used exactly as proposed, and carried further than this document first claimed — the same
handlers serve the rig over HTTPS *and* back the client's unit tests, so the two cannot come to
believe different things.

`@mswjs/data` is **not** used. Two things make it the wrong fit here, both found by trying it:

- Its `ModelValueType` is string / number / boolean / Date, so a guest's `config` — the arbitrary
  bag of create parameters — cannot be a model field at all. It would have to be a JSON string,
  serialised on write and parsed on every read. That is the single most important thing this fake
  stores faithfully: `config` carries `net0`, and therefore the address Terraform was given.
- `getAll()` returns loosely-typed entities, so every field read needs a cast, trading away the
  type safety that was the reason to reach for a model layer in the first place.

What it offered in exchange was a query API this fake never needs — the only queries are
find-by-vmid and list-all — and primary-key uniqueness, which IS genuinely useful and did catch a
real duplicate-vmid bug. That one is kept as an explicit check in `addGuest`. The replacement is a
~90-line typed store with no dependency.

**The decision.** One set of MSW handlers, over one state model, served through two
transports:

| consumer | transport |
|---|---|
| the Terraform provider (Go, another container) and celilo's `ProxmoxClient` in the rig | `createMiddleware(...handlers)` on an Express app under `https.createServer({key, cert}, app)`, listening on 8006 |
| `api-clients/proxmox.ts` unit tests, in-process | `setupServer(...handlers)` |

HTTPS is the ordinary Express-over-TLS arrangement — `createServer` alone gives plain HTTP,
which is not enough here, since celilo builds `https://<ip>:8006/api2/json` and the Terraform
provider sets `pm_tls_insecure`. Both accept a self-signed cert.

**Why one handler set is the real prize.** The fake celilo's unit tests believe and the fake its
e2e believes are now *the same object*, not two things kept in step by discipline. Given that
this whole change exists because a gate could not see the case that broke, a second fake free to
drift from the first would be the same mistake in miniature.

`@mswjs/data` still earns its place underneath: typed entities (node, storage, guest, task) with
relations and a query API, which is what `/cluster/resources` needs — it projects heterogeneous
rows over nodes *and* guests, and that is a query, not a `Map` lookup.

**And the unit tests are worth having on their own.** `api-clients/proxmox.ts` hand-rolls
`node:https` across 1,169 lines, and its existing 240-line test file mocks no HTTP at all — so
whether it sends `PVEAPIToken=<id>=<secret>`, form-encodes POST bodies, unwraps `{data}`, and
treats 401 distinctly is entirely unasserted today.

**To verify in the spike**, since none of it is currently a dependency here:

1. `msw`, `@mswjs/http-middleware` (Express 4) and `@mswjs/data` under **Bun**.
2. Path matching for `/nodes/{node}/tasks/{UPID}/status` — the UPID is URL-encoded and contains
   colons, so confirm the handler pattern matches it rather than 404ing quietly.
3. That the Go Terraform provider is happy with the Express-served TLS.

### D9 — It ships as `@celilo/terraform-fake`, and that changes its shape for the better

Decided in review: the simulator becomes an open-source published workspace package rather than
rig-internal code.

**The naming is broader than Proxmox, and I am taking that as intentional**: the useful thing to
the world is "a fake backend you can point a real Terraform provider at", of which Proxmox is
the first. The package is therefore structured so a second provider *could* be added — one
directory, one exported factory — without building any plugin machinery for a second provider
that does not exist yet. If the intent was Proxmox-specific, `@celilo/proxmox-fake` is a rename
and nothing else.

**Publishing forces a separation the design wanted anyway.** An open-source fake cannot know
about celilo zones, `Dockerfile.target-machine`, or the `celilo-e2e-` naming convention — all of
which D1/D2 put inside the simulator. So the split:

| | |
|---|---|
| **`@celilo/terraform-fake`** | The pure fake: `@mswjs/data` state, MSW handlers, the config type map, a `createProxmoxFake()` returning an HTTPS server. **No Docker, no celilo imports.** Provisioning is a callback the caller supplies. |
| **the rig** | Supplies that callback, which creates the real `celilo-e2e-*` container on the zone network via the Docker socket (D2), and knows every celilo-specific thing. |

This is strictly better than what D1/D2 described. It keeps the published artefact honest, and
it makes the fake unit-testable without Docker at all — which is what lets its handlers be
exercised in ordinary CI rather than only inside the rig.

It also means D2's Docker socket is mounted by the **rig's** container, not by the published
package's, which narrows the blast radius of that decision to code that never leaves this repo.

**Consequences for the plan:** the simulator lives at `packages/terraform-fake/`, not
`packages/e2e/simulators/proxmox/`; it takes a changeset like any other workspace package; and
it needs a README written for someone who has never heard of celilo.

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

### D10 — The sim image bundles the fake; it does not install it. **DECIDED in implementation (celilo#795).**

Found by CI going red: `Dockerfile.proxmox-sim` ran `bun install`, which resolved
`@celilo/terraform-fake@*` against registry.npmjs.org and got a 404 — the package had never been
released, and that PR was what would release it.

Publishing it first would have made the error disappear and left the actual defect in place. The
image would then install whatever npm last published, so a PR that changes the fake would be
tested against code it does not touch — the "modules run their bundled copy" trap (celilo#173) in
a new place, and one that fails silently rather than with a 404.

So the fake is bundled from the checkout, reusing the mechanism `registry-server` already had, and
placed AT `node_modules/@celilo/terraform-fake` in the image so the import specifier is the same
one that resolves against the workspace at typecheck time. A relative path into the bundle works at
runtime and drags a dependency-less copy of the fake into `tsc`, which then cannot resolve `msw`.
