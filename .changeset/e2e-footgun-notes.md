---
'@celilo/cli': patch
---

Document the cele2e foot-guns that present as code bugs, and how to get a new e2e fixture right in one run.

Adds to CLAUDE.md: `cele2e down` deletes the ssh-keys volume so `build-infra` must follow it; never `docker image prune` (it removes cached base images and forces a full rebuild plus a Docker Hub re-pull); a `--keep`'d stack blocks the next run with exit 3 and reading the latest results dir then returns the *previous* run's numbers; hand-probing a kept stack mutates it. Plus fixture guidance — copy the whole known-good config from the module's existing e2e test, `--accept-aspects` for aspect-declaring modules, earmark every machine because placement is first-fit by zone, and parse clack-prefixed CLI output rather than matching on raw prefixes.
