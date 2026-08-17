---
'@celilo/capabilities': minor
'@celilo/cli': minor
---

A capability factory is now told which module is calling it.

`CapabilityFactoryContext` gains `consumerModuleId`, and the loader passes it.
`createPublicWeb` has always received this; a `defineCapabilityFunction` factory
did not, so a module-provided capability was structurally unable to scope state
to its caller or offer an `unregisterRoutes()`-style method at all.
