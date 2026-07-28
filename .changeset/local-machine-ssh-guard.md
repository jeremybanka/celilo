---
'@celilo/cli': patch
---

Skip SSH-key materialization for the local management box in module-deploy, so
celilo-mgmt can complete a self-deploy. Adds a shared `LOCAL_MACHINE_IP` constant
used by all three call sites that decide local-vs-remote.
