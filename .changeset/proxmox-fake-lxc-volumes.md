---
"@celilo/terraform-fake": patch
---

The Proxmox fake reads an LXC's disks back as VOLUME REFERENCES, the way real
Proxmox does, instead of echoing the allocation request.

A create sends `mp0=local-lvm:10` meaning "give me 10GB"; a read returns
`local-lvm:vm-201-disk-1,size=10G`. Echoing the request handed the Terraform
provider a volume whose file component was the size, and it does not report that
as a bad value — it fails a type assertion:

    Error: mountpoint.0.file: '' expected type 'string', got unconvertible
           type 'int', value: '10'

raised at PLAN time, after the guest has been created. So the container is
running and `terraform state list` shows the resource while the deploy reports
failure with no error text attached to the apply, which reads as an
infrastructure timeout and is not one.

Nothing had exercised it: `rootfs` alone happens to survive the echo, and
authentik is the first module in the tree to declare a `mountpoint`. Any
module with one was undeployable through a container service.

`rootfs` now materializes too (as `disk-0`), matching production.
