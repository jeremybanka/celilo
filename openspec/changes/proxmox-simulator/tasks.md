## Status

**Reviewed and approved 2026-08-15. ALL SIX GROUPS ARE BUILT AND MERGED** — groups 1-4 in
celilo#795, group 5 in celilo#814, group 6 in celilo#817, with 5.4 landing separately as a unit
test in celilo#806. One item is knowingly incomplete and named at group 6. All eight decisions in
[design.md](./design.md) are settled. One moved from what was proposed (D6), one was corrected
by implementation (D8), and D7 was answered by building it:

- **D2** — stands as proposed: the simulator mounts the host Docker socket. Accepted knowingly
  (dev-machine rig, torn down after a run), with two containment measures: everything it creates
  carries the `celilo-e2e-` prefix so the existing debris sweep can see it, and it refuses to
  touch anything without that prefix.
- **D6** — it lives on `secure-mgmt` with celilo-mgr, not `internal`. Proxmox creates the fleet
  rather than being consumed by it, so it is control-plane. `secure-mgmt` is already a
  first-class rig zone (`10.226.120.0/24`), so the proposed `internal` fallback is not needed.
  The matching production defect is celilo#794.
- **D8** (new) — ONE set of MSW handlers, served two ways: `@mswjs/http-middleware` on an HTTPS
  server for the rig, and `setupServer` in-process for the client's unit tests. (An earlier
  revision claimed MSW could not serve the rig's transport; that was wrong —
  `@mswjs/http-middleware` exists for exactly this, and the correction is what collapsed two
  fakes into one.) **Amended in implementation, confirmed by the operator 2026-08-16: the model
  layer is a small typed store, NOT `@mswjs/data`.** Its `ModelValueType` is
  string/number/boolean/Date, so a guest's `config` — the arbitrary bag of create parameters,
  and the single most important thing the fake stores faithfully, since it carries `net0` and
  therefore the address Terraform was given — cannot be modelled without round-tripping JSON on
  every access; and `getAll()` returns loosely-typed entities, so every field read needs a cast.
  Primary-key uniqueness, the one thing the library genuinely offered (it caught a real
  duplicate-vmid bug), is kept as an explicit check.
- **D7** — ANSWERED by building it: `celilo service add proxmox` drives headlessly as-is. The
  command is entirely bus-interview driven and its API token is deliberately flag/env-only. No
  change to celilo's interview plumbing, and no test-only bypass. The only gap was that
  `ResponderValues` in the rig never listed the `interview` family the responder has supported
  since ISS-0127 — the capability existed and was unreachable from a test.
- **D10** (new, found in implementation) — the sim image BUNDLES the fake from the checkout
  rather than installing `@celilo/terraform-fake` from npm. Installing it means the simulator
  runs whatever was last released, so a PR that changes the fake is tested against code it does
  not touch — the "modules run their bundled copy" trap (celilo#173) in a new place, and silent.
  Before the first release it cannot work at all (`bun install` 404s). Reuses the mechanism
  `registry-server` already had.

**Capabilities touched:** `e2e-container-path`

**Estimate, measured rather than guessed, and now settled by outcome:** groups 2-5 were put at
~3-5 days; groups 2, 3 and 4 plus 5.1/5.4 landed in one day. See
[spike-findings.md](./spike-findings.md).

**What remains:** nothing in this change, with one honest exception recorded at group 6 (the VM
no-op re-apply is not yet at LXC parity). Follow-on work is tracked separately: celilo#815 moves
four e2e suites onto the container path, and celilo#799 covers the process gap this change
exposed — an approved proposal that never merges while its implementation ships.

## 1. Spike — turn the unknown into a specification — **DONE**

Findings: [spike-findings.md](./spike-findings.md). The full lifecycle passes against a draft
simulator: create, a clean `No changes` re-apply, and destroy. Groups 2-5 estimated at **3-5
days** on measured ground; group 6 (`proxmox_vm_qemu`) is separable and unprobed.

- [x] 1.1 Run a real `terraform apply` for a `proxmox_lxc` against a recording reverse-proxy;
      capture every request the pinned `telmate/proxmox@3.0.2-rc07` makes, in order.
- [x] 1.2 Same for `terraform destroy` and for a no-op re-apply (refresh), since the rig
      re-runs deploys and an unhandled refresh path shows up as spurious drift.
- [x] 1.3 Settle D7: can `celilo service add proxmox` be driven by the rig's interview
      responder as-is? If not, the fix is in celilo's interview plumbing — a test-only bypass
      is not acceptable (a test-only branch in production code is a prohibited cheat).
- [x] 1.4 Verify `msw`, `@mswjs/http-middleware` (Express 4) and `@mswjs/data` under Bun — none
      is a dependency here today. Also confirm the handler pattern matches
      `/nodes/{node}/tasks/{UPID}/status`, whose UPID is URL-encoded and contains colons, and
      that the Go Terraform provider accepts the Express-served TLS (D8).
- [x] 1.6 Write up the captured sequence and give the estimate for groups 2-6.

## 2. The published fake — `@celilo/terraform-fake` (no containers yet) — **DONE** (celilo#795)

Lives at `packages/terraform-fake/`, not inside `packages/e2e/` (D9). Pure: `@mswjs/data` state,
MSW handlers, an HTTPS server factory, and a provisioning **callback** the caller supplies. No
Docker and no celilo imports, so it is unit-testable without the rig and honest as a published
artefact.

- [x] 2.-1 Package scaffolding matching the house shape (`main`/`exports` at `./src/index.ts`,
      `files`, MIT, `test` script), plus a README written for someone who has never heard of
      celilo, and a changeset for its first release.

- [x] 2.0 State model — node, storage, guest, task. A typed store rather than `@mswjs/data`; see
      the amended D8 above.
- [x] 2.1 ONE set of MSW handlers over that model. Served to the rig via
      `createMiddleware(...handlers)` on an Express app under `https.createServer({key, cert})`
      on 8006 — `createServer` alone is plain HTTP, which is not enough. Self-signed cert;
      `PVEAPIToken=<id>=<secret>` auth, 401 otherwise.
- [x] 2.2 `/version`, `/nodes`, `/nodes/{n}/status`, `/nodes/{n}/storage*`.
- [x] 2.3 `/access/permissions` returning a realistic NON-privilege-separated set — 40-50
      permissions, not just the 11 required. Fewer than 20 makes `service verify` report
      privilege separation and fail (D5).
- [x] 2.4 `/cluster/resources` with node rows carrying `maxmem/mem/maxcpu/cpu/maxdisk/disk/uptime/status`,
      and guest rows appearing as they are created.
- [x] 2.5 Task UPIDs: every mutating call returns one, `/nodes/{n}/tasks/{UPID}/status` polls to
      `stopped` + `exitstatus: OK`.
- [x] 2.6 Unit tests beside the simulator, per the `namecheap-ddns` pattern.
- [x] 2.7 **(celilo#808)** Unit tests for `apps/celilo/src/api-clients/proxmox.ts` driving the SAME handlers
      through `setupServer` (D8). That file hand-rolls `node:https` across 1,169 lines and its
      existing 240-line test mocks no HTTP at all, so the auth header, the form-encoded POST
      bodies, the `{data}` unwrapping and the 401 handling are all currently unasserted.
      Independently worth having — and because it is the same handler set the rig serves, the
      unit tests and the e2e cannot come to believe different things.

      **D8's transport did not survive contact.** It specified MSW's in-process `setupServer`;
      under Bun that intercepts global `fetch` but NOT `node:https.request`, which goes straight
      past it and dies with `ECONNREFUSED` from bun's own `node:_http_client` — measured with a
      two-test probe, not inferred. `proxmox.ts` uses `node:https` directly. Task 1.4 verified MSW
      under Bun for the SERVING side, which is why this surfaced only here. The tests run against
      the fake's real HTTPS server instead; D8's actual goal — ONE handler set behind both the
      client's unit tests and the rig's simulator — holds either way.

## 3. Containers that are actually real — **DONE** (celilo#795)

- [x] 3.1 LXC create starts a Docker container from the `target-machine` image on the requested
      zone network at the requested static IP, via the mounted Docker socket (D1, D2).
- [x] 3.1b Every created container carries the `celilo-e2e-` name prefix, and the simulator
      refuses to act on any container lacking it. The prefix is what `cele2e doctor` and the
      by-name cleanup use to find debris; an unnamed container leaks silently between runs.
- [x] 3.2 The fleet SSH public key from `ssh_public_keys` lands in root's `authorized_keys`, and
      `sshd` is up before the create task reports OK — otherwise Ansible races it.
- [x] 3.3 Read-back returns `network[0].ip` as the CIDR it was given: `proxmox-state-recovery.ts`
      parses that exact field out of tfstate to recover `target_ip` (D4).
- [x] 3.4 Destroy removes the container. A leaked container between suites is the class of
      debris `cele2e doctor` exists to catch.
- [x] 3.5 Honour the given vmid; `/cluster/nextid` answers plausibly but is not the primary path.

## 4. Rig wiring — **DONE** (celilo#795)

- [x] 4.1 `Dockerfile.proxmox-sim` wrapping `@celilo/terraform-fake` and supplying the
      container-provisioning callback (D9). This image — not the published package — is what
      holds the Docker socket. Sources tracked (`dockerfile-copy-sources-tracked.test.ts`).
- [x] 4.2 An entry in `simulator-ips.ts` on **`secure-mgmt`** (D6), reusing the
      `managementZone === 'secure-mgmt'` path `docker-compose-generator.ts` already has. Not
      `internet-external`, so no `public-sim-entrypoint.sh` shim and `public-sim-routes.test.ts`
      does not apply.
- [x] 4.3 Wire into **both** blocks of `docker-compose-generator.ts` (shared-infra and
      per-test). Adding it to one is the standard way to get a sim that works in exactly half
      the suites.
- [x] 4.4 `cele2e doctor` knows about the image. **Needed no code:** `readDockerfileBases`
      enumerates `docker/Dockerfile.*`, so it already sees `celilo-e2e/proxmox-sim` and its
      `oven/bun:1` base. Verified rather than assumed.
- [x] 4.5 **Needed no code:** CLAUDE.md's build-infra trigger list already covers *any* file under
      `packages/e2e/docker/` and `packages/e2e/simulators/`, which is both new paths.

## 5. The fixture that makes it a gate — **DONE** (celilo#814; 5.4 as a unit test in celilo#806)

- [x] 5.1 `celilo service add proxmox` against the simulator, headlessly (per 1.3).
- [x] 5.2 A suite deploying one module through the container service end to end.
- [x] 5.3 Assert what the machine-pool path structurally cannot: a `module_systems` row carrying
      the IPAM address, `target_ip` present in the generated host_vars, and Ansible reaching the
      container.
- [x] 5.4 Assert `dns_ingress_ip` is **stable across two `module generate` runs**. Landed as a
      UNIT test, not an e2e: the invariant is a property of a call, which is where it can
      actually be asserted. Required extracting `ensureDnsIngressIp` from `generateTemplates` —
      an invariant nothing can call is an invariant nothing can test. Proven to fail (Rule 7.6):
      removing the guard reddens exactly the two stability tests. This is the
      allocate-and-reserve idempotence guard that task 2.2.2 rewrites; losing it moves the
      resolver's DNAT ingress on every generate, and it has no test today.
- [x] 5.5 **Prove the gate fails** (Rule 7.6): break the read-back on purpose, confirm the suite
      goes red, restore. A container-path suite that cannot fail is worth nothing here.

## 6. `proxmox_vm_qemu` — **DONE, with one item knowingly incomplete** (celilo#817)

Measured the same way as group 1 rather than guessed: a recording wrapper logged every request
the provider made, in order, and each route was implemented from what it actually asked for.

It had its own type map AND its own `cpulimit`, exactly as predicted — `agent` reads as a STRING
though its value is `1`, because Proxmox packs options into it, so the fix for the CPU panic
(`config__qemu__cpu.go`) causes the guest-agent panic (`config__qemu__guestagent.go`). Two
VM-only behaviours have no LXC equivalent: a VM's address is DISCOVERED via the guest agent
rather than read from `net0`, and Proxmox reads disks back in a different form than they are
written (`local-lvm:20` in, `local-lvm:vm-9200-disk-0,size=20G` out).

**Not finished, and not quietly:** create and destroy are clean, but a re-apply still reports
`1 changed` for two residual diffs (`disk.format` and a synthesized `startup_shutdown` block),
which look like provider-schema artifacts at create time rather than read-back errors. Four diffs
became two and then stopped. The VM no-op is NOT at LXC parity, where a clean `No changes` was the
bar.

Only `forgejo-builder` and `vm-smoke` declare it. The LXC path is what
`derived-value-recomputation` task 2.2.2 needs, so this is separable and should not hold up that
work.

- [x] 6.1 Clone-from-template, `ipconfig0` parsing. (`POST /nodes/{n}/qemu` is NOT the create
      path — celilo's VM modules only ever clone, and the provider finds the source by NAME via
      `/cluster/resources?type=vm` before posting to `/qemu/{source}/clone`.)
- [x] 6.2 Template listing (`GET /nodes/{n}/qemu` with `template === 1`).
- [x] 6.3 (found in implementation) `/pending`, the guest-agent interface list, `/resize`, and a
      QEMU-specific type map — none of which the LXC path needs.
