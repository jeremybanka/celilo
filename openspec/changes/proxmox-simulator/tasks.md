## Status

**Reviewed and approved 2026-08-15; not started.** All eight decisions in
[design.md](./design.md) are settled. One moved from what was proposed (D6), and D8 was added
and then corrected:

- **D2** — stands as proposed: the simulator mounts the host Docker socket. Accepted knowingly
  (dev-machine rig, torn down after a run), with two containment measures: everything it creates
  carries the `celilo-e2e-` prefix so the existing debris sweep can see it, and it refuses to
  touch anything without that prefix.
- **D6** — it lives on `secure-mgmt` with celilo-mgr, not `internal`. Proxmox creates the fleet
  rather than being consumed by it, so it is control-plane. `secure-mgmt` is already a
  first-class rig zone (`10.226.120.0/24`), so the proposed `internal` fallback is not needed.
  The matching production defect is celilo#794.
- **D8** (new) — ONE set of MSW handlers over an `@mswjs/data` model, served two ways:
  `@mswjs/http-middleware` on an HTTPS server for the rig, and `setupServer` in-process for the
  client's unit tests. (An earlier revision claimed MSW could not serve the rig's transport;
  that was wrong — `@mswjs/http-middleware` exists for exactly this, and the correction is what
  collapsed two fakes into one.)

**Capabilities touched:** `e2e-container-path`

**Group 1 is done and the estimate is now measured, not guessed:** groups 2-5 are ~3-5 days,
group 6 separable. See [spike-findings.md](./spike-findings.md).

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

## 2. The published fake — `@celilo/terraform-fake` (no containers yet)

Lives at `packages/terraform-fake/`, not inside `packages/e2e/` (D9). Pure: `@mswjs/data` state,
MSW handlers, an HTTPS server factory, and a provisioning **callback** the caller supplies. No
Docker and no celilo imports, so it is unit-testable without the rig and honest as a published
artefact.

- [ ] 2.-1 Package scaffolding matching the house shape (`main`/`exports` at `./src/index.ts`,
      `files`, MIT, `test` script), plus a README written for someone who has never heard of
      celilo, and a changeset for its first release.

- [ ] 2.0 State model in `@mswjs/data` — node, storage, guest, task (D8).
- [ ] 2.1 ONE set of MSW handlers over that model. Served to the rig via
      `createMiddleware(...handlers)` on an Express app under `https.createServer({key, cert})`
      on 8006 — `createServer` alone is plain HTTP, which is not enough. Self-signed cert;
      `PVEAPIToken=<id>=<secret>` auth, 401 otherwise.
- [ ] 2.2 `/version`, `/nodes`, `/nodes/{n}/status`, `/nodes/{n}/storage*`.
- [ ] 2.3 `/access/permissions` returning a realistic NON-privilege-separated set — 40-50
      permissions, not just the 11 required. Fewer than 20 makes `service verify` report
      privilege separation and fail (D5).
- [ ] 2.4 `/cluster/resources` with node rows carrying `maxmem/mem/maxcpu/cpu/maxdisk/disk/uptime/status`,
      and guest rows appearing as they are created.
- [ ] 2.5 Task UPIDs: every mutating call returns one, `/nodes/{n}/tasks/{UPID}/status` polls to
      `stopped` + `exitstatus: OK`.
- [ ] 2.6 Unit tests beside the simulator, per the `namecheap-ddns` pattern.
- [ ] 2.7 Unit tests for `apps/celilo/src/api-clients/proxmox.ts` driving the SAME handlers
      through `setupServer` (D8). That file hand-rolls `node:https` across 1,169 lines and its
      existing 240-line test mocks no HTTP at all, so the auth header, the form-encoded POST
      bodies, the `{data}` unwrapping and the 401 handling are all currently unasserted.
      Independently worth having — and because it is the same handler set the rig serves, the
      unit tests and the e2e cannot come to believe different things.

## 3. Containers that are actually real

- [ ] 3.1 LXC create starts a Docker container from the `target-machine` image on the requested
      zone network at the requested static IP, via the mounted Docker socket (D1, D2).
- [ ] 3.1b Every created container carries the `celilo-e2e-` name prefix, and the simulator
      refuses to act on any container lacking it. The prefix is what `cele2e doctor` and the
      by-name cleanup use to find debris; an unnamed container leaks silently between runs.
- [ ] 3.2 The fleet SSH public key from `ssh_public_keys` lands in root's `authorized_keys`, and
      `sshd` is up before the create task reports OK — otherwise Ansible races it.
- [ ] 3.3 Read-back returns `network[0].ip` as the CIDR it was given: `proxmox-state-recovery.ts`
      parses that exact field out of tfstate to recover `target_ip` (D4).
- [ ] 3.4 Destroy removes the container. A leaked container between suites is the class of
      debris `cele2e doctor` exists to catch.
- [ ] 3.5 Honour the given vmid; `/cluster/nextid` answers plausibly but is not the primary path.

## 4. Rig wiring

- [ ] 4.1 `Dockerfile.proxmox-sim` wrapping `@celilo/terraform-fake` and supplying the
      container-provisioning callback (D9). This image — not the published package — is what
      holds the Docker socket. Sources tracked (`dockerfile-copy-sources-tracked.test.ts`).
- [ ] 4.2 An entry in `simulator-ips.ts` on **`secure-mgmt`** (D6), reusing the
      `managementZone === 'secure-mgmt'` path `docker-compose-generator.ts` already has. Not
      `internet-external`, so no `public-sim-entrypoint.sh` shim and `public-sim-routes.test.ts`
      does not apply.
- [ ] 4.3 Wire into **both** blocks of `docker-compose-generator.ts` (shared-infra and
      per-test). Adding it to one is the standard way to get a sim that works in exactly half
      the suites.
- [ ] 4.4 `cele2e doctor` knows about the image, so a missing one refuses before a run rather
      than 30 seconds into it.
- [ ] 4.5 Note in CLAUDE.md's build-infra trigger list — a new simulator directory means
      `cele2e build-infra` is required.

## 5. The fixture that makes it a gate

- [ ] 5.1 `celilo service add proxmox` against the simulator, headlessly (per 1.3).
- [ ] 5.2 A suite deploying one module through the container service end to end.
- [ ] 5.3 Assert what the machine-pool path structurally cannot: a `module_systems` row carrying
      the IPAM address, `target_ip` present in the generated host_vars, and Ansible reaching the
      container.
- [ ] 5.4 Assert `dns_ingress_ip` is **stable across two `module generate` runs**. This is the
      allocate-and-reserve idempotence guard that task 2.2.2 rewrites; losing it moves the
      resolver's DNAT ingress on every generate, and it has no test today.
- [ ] 5.5 **Prove the gate fails** (Rule 7.6): break the read-back on purpose, confirm the suite
      goes red, restore. A container-path suite that cannot fail is worth nothing here.

## 6. `proxmox_vm_qemu` — last, and droppable

Only `forgejo-builder` and `vm-smoke` declare it. The LXC path is what
`derived-value-recomputation` task 2.2.2 needs, so this is separable and should not hold up that
work.

- [ ] 6.1 `POST /nodes/{n}/qemu`, clone-from-template, `ipconfig0` parsing.
- [ ] 6.2 Template listing (`GET /nodes/{n}/qemu` with `template === 1`).
