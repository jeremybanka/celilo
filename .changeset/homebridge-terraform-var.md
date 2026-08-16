---
'@celilo/e2e': patch
---

Static gate: every Terraform variable a module references must be declared.

Terraform fails the entire plan on an undeclared input, and only when it
actually runs — which, until the Proxmox simulator existed, nothing did.
`homebridge` shipped referencing `var.proxmox_api_url` without declaring it, and
no gate anywhere could see it. This one needs no rig and runs in milliseconds.
