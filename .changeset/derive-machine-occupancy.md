---
'@celilo/cli': patch
---

Machine occupancy is derived at the point of use instead of read from a
write-only snapshot (celilo#773).

`machines.assigned_module_ids` was a denormalised copy of a fact already in
`module_infrastructure` and `module_systems`. It had one writer, which only ever
appended; no reader that reconciled it; and no removal path at all — yet
placement refuses any machine whose list is non-empty and does not name the
module being placed.

It had already diverged in both directions on the live fleet. Under-recorded:
`briq` hosted a VERIFIED `iptables` and reported `None (available)`, so a second
module could be placed onto an occupied box and `machine remove` would have
removed it out from under a running module. Over-recorded and permanent:
removing a module stranded its id forever, so placement rejected an empty
machine citing a module that no longer existed and no command could clear it.

Occupancy now comes from the two tables that own the fact, both of which cascade
on module removal — so a machine frees itself with no bookkeeping step to
forget. `assignModuleToMachine` / `unassignModuleFromMachine` (exported, zero
callers) and `updateMachineAssignment` (the append-only writer) are deleted.

`getModuleResourcesOnMachine` is deleted too: it returned hard-coded zeros
behind a TODO, so the "capacity" check was really "is this machine big enough at
all". That comparison survives, stated plainly; the accounting that never
accounted for anything does not.
