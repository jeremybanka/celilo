# Spike findings — what `telmate/proxmox@3.0.2-rc07` actually calls

**Task group 1, complete. 2026-08-15.** The unknown is now a specification.

Method: a Bun HTTPS server serving MSW handlers on `:8006`, logging every request before
handling it and returning `501` for anything unimplemented, so a missing endpoint announced
itself instead of hiding. Real `terraform` (1.7.1) with the real pinned provider, against a
config mirroring `modules/homebridge/terraform/main.tf.tpl` post-resolution. Six rounds.

**Result: the full lifecycle passes.**

| phase | outcome |
|---|---|
| create | `Apply complete! Resources: 1 added` |
| re-apply | `No changes. Your infrastructure matches the configuration.` — 0 added, 0 changed, 0 destroyed |
| destroy | `Destroy complete! Resources: 1 destroyed` |

The clean no-op matters as much as the create: spurious drift would have surfaced in the rig as
a module that redeploys itself on every run, which reads as a product bug.

## The request sequence

### Create

```
GET    /access/users?full=1                     <- FIRST call, before /version
GET    /access/permissions?userid=<user>&path=/
GET    /access/users?full=1                     (repeated: plan, then apply)
GET    /access/permissions?userid=<user>&path=/
POST   /nodes/{node}/lxc                        <- form-encoded, body below
GET    /nodes/{node}/tasks/{UPID}/status        <- UPID RAW, not URL-encoded
GET    /nodes/{node}/lxc/{vmid}/config
GET    /cluster/ha/resources/{vmid}             x3 (retries a 500; harmless)
GET    /pools
```

### Re-apply (no-op) and destroy

```
GET    /access/users?full=1
GET    /access/permissions?userid=<user>&path=/
GET    /cluster/resources?type=vm               <- the drift check
GET    /nodes/{node}/lxc/{vmid}/config
GET    /cluster/ha/resources/{vmid}  x3
GET    /pools
                                                 (destroy continues:)
GET    /version                                 <- the ONLY /version call in the lifecycle
DELETE /nodes/{node}/lxc/{vmid}
GET    /nodes/{node}/tasks/{UPID}/status
```

### The create body, verbatim

```
arch=amd64  cmode=tty  console=1  cores=2  cpulimit=0  cpuunits=1024
hostname=spike-host  memory=1024  onboot=1  protection=0  start=1  swap=0
tty=2  unprivileged=1  vmid=203  storage=local
net0=name=eth0,bridge=vmbr0,gw=10.226.20.1,ip=10.226.20.13/24,tag=20
ostemplate=local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst
rootfs=local-lvm:8
ssh-public-keys=<key>
```

Note `net0` and `rootfs` arrive as Proxmox's own comma-packed strings, not as the HCL blocks —
the provider flattens them. `net0` key order is **not stable between runs**, so anything
matching on it must parse rather than string-compare.

## Three findings that would each have cost a day

### 1. The config read-back must be re-typed, and one field is a trap

A create arrives form-encoded, so every value is a string. Echoing that back verbatim **panics
the provider** — it type-asserts without the comma-ok form, so a mismatch is a crash, not an
error:

```
panic: interface conversion: interface {} is string, not float64
  proxmox/config__lxc.go:111  NewConfigLxcFromApi
```

Coercing everything numeric-looking then panics the *other* way at line 119. The authoritative
map, extracted from `NewConfigLxcFromApi` (`proxmox-api-go@898857dc25c5`):

- **`.(float64)`** — `console`, `cores`, `cpuunits`, `memory`, `onboot`, `protection`, `swap`,
  `template`, `tty`, `unprivileged`
- **`.(string)`** — `arch`, `cmode`, **`cpulimit`**, `description`, `hookscript`, `hostname`,
  `lock`, `nameserver`, `ostype`, `searchdomain`, `startup`, `tags`

**`cpulimit` is the trap**: semantically a number, parsed as a string and then `Atoi`'d. Any
"coerce what looks numeric" rule dies on exactly that field.

### 2. `/cluster/resources` MUST honour `?type=`

```
panic: interface conversion: interface {} is nil, not float64
  proxmox/config__guest.go:288  GuestID.exists_Unsafe
```

The source is unambiguous — `guest["vmid"].(float64)` on **every** row returned, no comma-ok. A
node row has no `vmid`, so returning nodes alongside guests crashes it.

This is sharper than "support a filter", because **the two callers disagree and both are
right**: the provider calls `?type=vm` and requires guests only, while celilo's own
`ProxmoxClient` calls it *unfiltered* and relies on node rows and guest rows arriving together
(`nodeCapacities`, `findNodeForVmid`). The simulator has to serve both.

### 3. State must persist for the process lifetime

Restarting the simulator between applies emptied its guests, so `?type=vm` returned nothing, the
provider concluded the container was gone, and it **recreated it**. Correct provider behaviour;
a wrong test. In the rig the simulator lives for the whole suite, so in-memory is fine — but it
must not be restarted mid-suite, and this is why the no-op case has to be asserted explicitly
rather than assumed.

## D4 confirmed end to end

`terraform output` gave `container_ip = "10.226.20.13"` — the address celilo's IPAM chose and
handed in. The state carries exactly what `proxmox-state-recovery.ts` parses:

```
attributes.vmid          -> 203  (number)
attributes.network[0].ip -> "10.226.20.13/24"  -> strips to 10.226.20.13
```

## D8 confirmed under Bun

`msw@2.15.0`, `@mswjs/http-middleware@0.10.3`, `@mswjs/data@0.16.2` and `express@5.2.1` install
and run under Bun 1.3.3. `createMiddleware(...handlers)` mounted on
`https.createServer({key, cert}, app)` serves the Go provider correctly over self-signed TLS.

Handler matching copes with `/nodes/:node/tasks/:upid/status` — and the worry was misplaced in
an instructive way: **the provider sends the UPID raw, colons and all, not URL-encoded.** The
pattern matches either form.

Note `express@5` resolved here while `@mswjs/http-middleware` declares `^4.18.2`; it worked, but
the real implementation should pin deliberately rather than inherit whatever hoists.

## D7 answered: yes, headlessly, with no celilo change

`service-add-proxmox.ts` uses `askText`/`askSelect`/`askConfirm` from `services/bus-interview.ts`
— bus interviews keyed by `scope` + `key`, not stdin prompts. The rig already runs
`celilo events respond --values <path>` inside the management container (`respondWith` in
`container-manager.ts`), which is exactly the responder these are answerable by.

Keys the fixture must supply:

| kind | key |
|---|---|
| text | `name`, `ip_address`, `port`, `default_target_node`, `storage` |
| select | `vm_template` |
| confirm | `vm_template_build`, `download_template` |
| text (conditional) | `vm_template_manual` |

Credentials stay flag/env — `--api-token-id` / `--api-token-secret`, or `PROXMOX_API_TOKEN_ID` /
`PROXMOX_API_TOKEN_SECRET` — by design, never interview questions.

## Estimate for groups 2-6

Now that the protocol is measured rather than guessed:

| group | estimate | confidence |
|---|---|---|
| 2. Simulator core | **~1 day** | high — the endpoint list is closed and a working draft exists |
| 3. Real containers | **~1-2 days** | medium — reuses `Dockerfile.target-machine`; the risk is address/network attach timing and having sshd up before the create task reports OK |
| 4. Rig wiring | **~0.5 day** | high — follows the existing simulator pattern; two compose blocks |
| 5. The fixture | **~1-2 days** | medium — the interview keys are known; the unknown is what a full container-path deploy trips over, which is the point of building it |
| 6. `proxmox_vm_qemu` | **~1 day** | low — not yet probed; `qemu` has its own config parser with its own type map. Separable and droppable |

**Groups 2-5 are roughly 3-5 days**, which is what task 2.2.2 actually needs. Group 6 is
separable.

The largest remaining unknown is group 5, and deliberately so: it is where a real deploy meets
the container path for the first time, and finding out what breaks there **is** the deliverable.

## What was NOT probed

- `proxmox_vm_qemu` — `forgejo-builder` and `vm-smoke` only. Its parser will have its own type
  map with its own `cpulimit`-shaped surprise; extract it the same way rather than assuming.
- Storage, template-download and `aplinfo` endpoints — celilo's client calls them
  (`service add`, template selection) but the *provider* never did in this lifecycle. Their
  shapes come from `api-clients/proxmox.ts`, which is enumerable, not from the provider.
- Failure paths. Everything here is the happy path; the rig will also need a create that fails
  to prove the gate can go red (task 5.5).

The working recorder is in the session scratchpad (`pmspike/`) and ports directly into
`packages/e2e/simulators/proxmox/` as the group-2 starting point.
