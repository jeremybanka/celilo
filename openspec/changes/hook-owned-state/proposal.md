## Why

A hook has no way to persist anything it learns. It can only **return a record
and hope**: after the hook resolves, the framework walks the returned object and
stores every string-valued key as one of the module's *secrets*. That is the
whole write surface — implicit at the call site, unvalidated against the
manifest, encrypted whether or not the value is sensitive, and implemented four
separate times (three verbatim copies plus one place it was forgotten).

The deeper problem is that **hook-discovered state has no home.** Three kinds of
row live in `module_configs` / `secrets` today, wearing one coat:

1. **Operator intent** — what someone typed. Must never be overwritten.
2. **Derived** — computable from a source of truth (`$system:network.dmz.subnet`).
   Should not be persisted at all; that is
   `openspec/changes/derived-value-recomputation`.
3. **Hook-discovered** — learned from the world at runtime and *not*
   recomputable: caddy's WAN IP from `firewall.exposeService`, lunacycle's minted
   service token, `external_web`'s cleared bootstrap password. This **must** be
   persisted, and it is the category with no home.

Category 3 is this change. Sensitivity is a property *within* it, not what
defines it: `smoketest_bot_token` and `public_ip` have identical lifecycles and
differ only in whether they need encrypting. Because the only available door is
the secrets channel, **caddy currently encrypts a non-secret** (`public_ip`)
purely to have somewhere to put it.

Concretely, today:

- **Every string key is persisted, as a secret.** `manifest.secrets.declares` is
  never consulted (`module-deploy.ts:613`, `:1067`, `:1273`). Both known users
  write **undeclared** names: caddy's `public_ip`
  (`modules/caddy/manifest.yml:91` declares nothing; `setup-network.ts:396`
  returns it) and lunacycle's `smoketest_bot_token`
  (`~/hobby/lunacycle/celilo/scripts/setup-web.ts:209-228`; only
  `smoketest_bot_password` is declared). Undeclared is not an accident in either
  module — it is the channel's only mode.
- **One deploy path was missed.** The config-only `on_install` branch
  (`module-deploy.ts:673`) never got the block, so a **systemless module's
  `on_install` silently drops its writes**. Every namecheap-shaped module is
  affected.
- **The write is invisible.** Nothing at the return site says "this is a database
  write."
- **A hook cannot delete**, only overwrite, and only with a string — so clearing
  a `string-map` means returning `'{}'`.

This surfaced building the `external_web` provider
(`openspec/changes/wordpress-static-publish`), whose bootstrap must *discard* a
one-time password. The only write path on a systemless deploy forced it into
`validate_config` — a hook whose name promises validation now performs a
mutating SSH operation against a third-party host. The module works; the shape
is the framework's fault.

Hooks are invoked **in-process** (`hooks/executor.ts:197` dynamically `import()`s
the module), so an injected, typed writer needs no cross-process plumbing.

## What Changes

- **A new variable source, `source: hook`.** Non-sensitive hook-discovered state
  becomes a declared `variables.owns` entry: never prompted for by the config
  interview, rejected by `celilo module config set` exactly as
  `source: infrastructure` already is (`module-config.ts:82`), and legible in the
  manifest. Sensitive hook-discovered state stays in `secrets.declares`.
- **A typed writer on the hook context** covering both stores. `context.secrets`
  and `context.config` gain `get` / `set` / `delete`, validated against the
  manifest so an undeclared name is a loud error rather than a phantom row. The
  manifest decides which store and whether to encrypt.
- **Reads become strictly `get(name)`.** The map-like `secrets.foo` surface goes
  away — one read idiom, per Rule 3.9.
- **Writes become explicit and path-independent.** Because the write happens
  *inside* the hook invocation rather than in per-deploy-path post-processing,
  the four duplicated capture sites stop existing rather than being DRY'd, and
  the config-only gap closes by construction.
- **The return-value channel is retired**, not extended (see `design.md` D5).
- **`caddy.public_ip` is reclassified** from an encrypted secret to
  `source: hook` config — it is not sensitive, and it should never have been one.
- **`external_web`'s bootstrap moves to `on_install`**, where a mutating setup
  step belongs.

## Capabilities

### Modified Capabilities

- `module-lifecycle`: adds the `hook` variable source and an explicit
  hook-owned-state write surface; removes "hook outputs become secrets" from the
  lifecycle's persistence rules.

## Impact

- **Framework code**:
  - `apps/celilo/src/hooks/types.ts` — `HookContext.secrets` / `.config` become
    read/write accessors.
  - `apps/celilo/src/hooks/executor.ts` — construct and inject them.
  - `apps/celilo/src/services/module-deploy.ts` — delete three capture blocks
    (`:613`, `:1067`, `:1273`).
  - `apps/celilo/src/manifest/schema.ts` + `schemas/module-manifest.schema.json`
    — add `hook` to the variable `source` enum.
  - `apps/celilo/src/cli/commands/module-config.ts` — reject `set` for
    `source: hook`, and widen the existing `infrastructure`-only guard (D6).
  - `packages/capabilities/src/types.ts` / `contracts.ts` — the module-facing
    `HookContext` and the removal of `SecretCapturingHookOutput`.
- **Modules**: `caddy` (`public_ip` → `source: hook`),
  `generic-cpanel-hosting-provider` (bootstrap → `on_install`), and **lunacycle**
  (out-of-repo, deployed — `smoketest_bot_token` declared + two read sites +
  `smoke-handler.ts`).
- **DB**: a `source` column on `module_configs`, **shared with**
  `openspec/changes/derived-value-recomputation` — see `design.md` D7.
- **Contract**: breaking for any module returning secrets. lunacycle does, so
  this is confirmed breaking for a live out-of-repo consumer.
