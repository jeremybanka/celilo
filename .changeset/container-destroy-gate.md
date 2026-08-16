---
'@celilo/e2e': patch
---

Cover `terraform destroy` — the container must actually stop existing.

`module remove` on the machine pool tears down no infrastructure, because the
deploy never created any, so the destroy path had no coverage anywhere. The
container-service suite now removes the module it deployed and asserts the
container is gone, asking the simulator (which holds the Docker socket, and
created it in the first place) rather than the host.

Proven to fail: with `destroyGuest` neutered so destroy reports success and
leaks the container, the suite goes red naming the surviving container.
