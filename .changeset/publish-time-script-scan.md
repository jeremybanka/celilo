---
'@celilo/cli': minor
---

Packaging a module now refuses hand-built SSH and unjustified raw-exec calls.

`buildModule` runs the module-script policy scan over the module's `scripts/`
before staging, and fails the build naming the file, line and rule. Previously
the only check at package time was that the directory existed and held a
`manifest.yml`, so a module carrying `ssh root@…` packaged and published
cleanly.

The rules live in one place (`apps/celilo/src/policy/module-script-scan.ts`) and
are shared with the existing `bun test` gate, which now also enforces the half
that had never been enforced anywhere: every `runAppCommand*` call site must
carry an `// escape-hatch:` comment saying why no capability, HTTP or converge
path exists.
