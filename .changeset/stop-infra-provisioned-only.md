---
'@celilo/cli': patch
---

`module pause --stop-infra` now acts only on infrastructure celilo provisioned for the module.

A machine-pool system is reported as **not applicable** rather than attempted. The reason is ownership, not capability: a machine is operator-pre-provisioned, may predate celilo, and may run work celilo has never been told about, so stopping it or its services reaches outside what celilo owns — the same principle as a module not owning its host's size. celilo-provisioned containers are still stopped, and a systemless driver module still reports nothing to stop. None of the three fails the pause.
