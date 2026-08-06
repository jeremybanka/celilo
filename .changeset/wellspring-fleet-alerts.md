---
'@celilo/wellspring': patch
---

The fleet rung names the alerts instead of counting them.

`Every local rung passes and celilo is reporting 2 alert(s) — the problem is the
fleet, not this machine` told an operator to stop looking here and gave them
nowhere to look instead. The alerts were already fetched, counted, and thrown
away, so answering "which two?" meant opening another tool for data wellspring
was holding. celilo writes its `message` to be read — `signal: no successful
backup recorded (schedule: daily)` — and the whole fix is to stop discarding it:

```
! [fleet] Every local rung passes and celilo is reporting 1 alert(s) — …
    Nothing on this machine is failing, and celilo's own monitors are firing.
      [critical] signal: no successful backup recorded (schedule: daily)
    Stop looking here — these are on the fleet.
```

They are listed under `fix-lower-rung-first` too, so an operator who clears the
local fault does not have to re-run to find out what was waiting behind it.

Two things found while doing it:

- **The count and the verdict described different sets.** The title counted
  every alert including the ones celilo had already explained by another, while
  the verdict counted only the unexplained — so "3 alert(s)" could sit above one
  real problem. Both now read the same filtered list, and the suppressed ones
  are accounted for in a clause rather than silently dropped.
- **`FleetAlert.target` was a phantom field.** celilo has never sent it and
  nothing read it; it could only mislead the next person writing against the
  type. Removed.
