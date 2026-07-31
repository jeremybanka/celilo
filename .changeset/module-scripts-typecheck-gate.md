---
'@celilo/cli': patch
'@celilo/registry-server': patch
---

Typecheck and test `modules/*/scripts/` in CI (#455).

Module hook TypeScript was never typechecked and module tests never ran in CI,
so three deploy-time crashes shipped as plain undefined identifiers — including
signal's missing `rpcEndpoint` import, which the capability loader reported as
"Module signal does not provide the notification capability" (#450).

- `scripts/check-modules.sh` (`bun run check:modules`) installs each module's
  `scripts/` package, runs `tsc --noEmit` and `bun test`, and keeps going after
  a failure so one break can't mask the rest. Wired into `ci.yml` as a PR gate.
- Each `modules/*/scripts/` gets a `tsconfig.json` extending
  `modules/tsconfig.scripts.base.json`. No `paths` mapping for
  `@celilo/capabilities`: it resolves from the module's own `package.json`, the
  same published copy the module bundles and runs on the fleet.
- `checkTypeScriptBuild` looked for `tsconfig.json` and `node_modules` at the
  module root, where they have never lived, so `celilo module validate` only
  ever warned "add a tsconfig". It now reads `scripts/`.
- `tsconfig.json` is excluded from packaged modules, alongside `*.test.ts`, in
  both packagers — it is a dev artifact and nothing on a target runs `tsc`.
