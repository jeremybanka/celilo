---
'@celilo/e2e': minor
---

The rig can turn a fake Proxmox LXC into a real, SSH-able container.

`createDockerProvisioner` is the callback `@celilo/terraform-fake` invokes on
create and destroy. It runs the SAME `target-machine` image and honours the SAME
boot contract the machine pool already uses, so a container-service deploy and a
machine-pool deploy differ only in how the host came to exist — rather than
being two separately-maintained notions of "a host".

That reuse is most of the work not done here: `target-setup.service` inside the
image already installs the fleet key from the mounted `ssh-keys` volume, sets the
default route from `GATEWAY` and points DNS at the resolver, and readiness is the
same `systemctl is-active target-setup` the harness already waits on. Zone is
resolved from the gateway Terraform was given via `ZONE_GATEWAYS`, so it cannot
drift from the rig's addressing the way a second tag-to-zone table would.

Every container carries the `celilo-e2e-` prefix and the provisioner refuses to
act on one that lacks it. Both halves matter: the prefix is what the debris sweep
finds, and the refusal is the containment that made mounting the host Docker
socket acceptable in the first place.

`@celilo/terraform-fake` becomes a dependency, which puts it in the published
install closure — so `build-infra` now packs it and the registry sim serves it.
