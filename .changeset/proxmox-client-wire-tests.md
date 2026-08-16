---
'@celilo/cli': patch
---

Test the Proxmox client over the wire, against the same handlers the rig serves.

`proxmox.ts` hand-rolls `node:https` across 1,169 lines and its existing
240-line test covers only the pure helpers — not one assertion reached the wire.
The auth header, the `{data}` envelope, the 401 path, every non-2xx branch and
the form-encoded POST body were all unasserted, in the file that talks to the
hypervisor.

Fourteen tests now cover them, driven against `@celilo/terraform-fake` — the same
handler set `Dockerfile.proxmox-sim` serves to Terraform, so the unit tests and
the e2e cannot come to believe different things about what Proxmox returns.

Proven to fail rather than assumed: breaking the auth header and the POST
content-type reddens exactly the two tests that assert them.
