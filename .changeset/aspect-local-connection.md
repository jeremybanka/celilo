---
'@celilo/cli': patch
---

Aspect fan-out reaches the management box over Ansible's local connection.

celilo registers itself in the machine pool as `root@127.0.0.1` with no SSH key,
because Ansible reaches it locally. The aspect fan-out built its inventory
without the `local` flag the module-deploy path sets, so it tried to SSH to
itself with a 0-byte key file and the host went UNREACHABLE. writeTemporarySshKey
now refuses to write an empty key instead of deferring the failure to ssh.
