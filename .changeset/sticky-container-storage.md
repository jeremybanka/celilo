---
'@celilo/cli': patch
---

Storage is sticky on redeploy: a container keeps the storage it was created on

Regenerating an existing container's terraform used the SERVICE-level default
storage rather than the storage the container actually lives on. When an
operator changed the service default afterwards, a routine `module deploy`
planned `~ storage = "local-lvm" -> "datacenter" # forces replacement` —
destroy-and-recreate of a running container, refused by the create-only safety
guard (correctly, but the plan should never have proposed it).

`module generate` now reads the deployed storage from terraform state and keeps
it, the same way ISS-0090 made node placement sticky. The service default still
governs a FIRST create. Moving storage is a deliberate migration, never a side
effect of a default drifting.
