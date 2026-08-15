## Status

**Proposed, not started.** Awaiting review of the three open decisions in
[design.md](./design.md): D3 (how the Terraform provider's request sequence gets pinned), D2
(giving a rig container the Docker socket), D7 (headless `service add proxmox`).

**Capabilities touched:** `e2e-container-path`

**No estimate below task group 1, deliberately.** The provider's call sequence is not
discoverable from this repo, and an estimate that assumes it would be a guess wearing a number.
Group 1 exists to replace it with a measurement.

## 1. Spike — turn the unknown into a specification

- [ ] 1.1 Run a real `terraform apply` for a `proxmox_lxc` against a recording reverse-proxy;
      capture every request the pinned `telmate/proxmox@3.0.2-rc07` makes, in order.
- [ ] 1.2 Same for `terraform destroy` and for a no-op re-apply (refresh), since the rig
      re-runs deploys and an unhandled refresh path shows up as spurious drift.
- [ ] 1.3 Settle D7: can `celilo service add proxmox` be driven by the rig's interview
      responder as-is? If not, the fix is in celilo's interview plumbing — a test-only bypass
      is not acceptable (a test-only branch in production code is a prohibited cheat).
- [ ] 1.4 Write up the captured sequence and give the estimate for groups 2-6.

## 2. Simulator core (no containers yet)

- [ ] 2.1 HTTPS service, self-signed cert, `PVEAPIToken=<id>=<secret>` auth, 401 otherwise.
- [ ] 2.2 `/version`, `/nodes`, `/nodes/{n}/status`, `/nodes/{n}/storage*`.
- [ ] 2.3 `/access/permissions` returning a realistic NON-privilege-separated set — 40-50
      permissions, not just the 11 required. Fewer than 20 makes `service verify` report
      privilege separation and fail (D5).
- [ ] 2.4 `/cluster/resources` with node rows carrying `maxmem/mem/maxcpu/cpu/maxdisk/disk/uptime/status`,
      and guest rows appearing as they are created.
- [ ] 2.5 Task UPIDs: every mutating call returns one, `/nodes/{n}/tasks/{UPID}/status` polls to
      `stopped` + `exitstatus: OK`.
- [ ] 2.6 Unit tests beside the simulator, per the `namecheap-ddns` pattern.

## 3. Containers that are actually real

- [ ] 3.1 LXC create starts a Docker container from the `target-machine` image on the requested
      zone network at the requested static IP (D1, D2).
- [ ] 3.2 The fleet SSH public key from `ssh_public_keys` lands in root's `authorized_keys`, and
      `sshd` is up before the create task reports OK — otherwise Ansible races it.
- [ ] 3.3 Read-back returns `network[0].ip` as the CIDR it was given: `proxmox-state-recovery.ts`
      parses that exact field out of tfstate to recover `target_ip` (D4).
- [ ] 3.4 Destroy removes the container. A leaked container between suites is the class of
      debris `cele2e doctor` exists to catch.
- [ ] 3.5 Honour the given vmid; `/cluster/nextid` answers plausibly but is not the primary path.

## 4. Rig wiring

- [ ] 4.1 `Dockerfile.proxmox-sim`; sources tracked (`dockerfile-copy-sources-tracked.test.ts`).
- [ ] 4.2 An entry in `simulator-ips.ts` on a zone network, NOT `internet-external` (D6) — so it
      needs no `public-sim-entrypoint.sh` routing shim, and `public-sim-routes.test.ts` does not
      apply to it.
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
