# Cross-Module Config Interview

## Context

Today, when a module hook calls a capability and the *provider* module is
missing config the consumer needs, the user sees a hard failure with a
recipe of CLI commands they have to run by hand. Concrete example
(observed during `celilo module deploy celilo-website`, 2026-04-25):

```
✗ public_web.publishStaticSite: Domain "celilo.computer" is not managed by
  the dns_registrar.

  Add it to your dns_registrar module (e.g. namecheap):
    celilo module config set namecheap additional_domains '["celilo.computer"]'
    celilo module secret set namecheap additional_ddns_passwords \
      '{"celilo.computer": "<password>"}'
  Then redeploy:
    celilo module deploy namecheap
```

The consumer (`celilo-website`) has perfectly valid config. The *gap* is
in another module (`namecheap`): the array variable `additional_domains`
needs `"celilo.computer"` appended, and the JSON-object secret
`additional_ddns_passwords` needs a `"celilo.computer"` entry whose value
is a password the user has to fetch from Namecheap's web UI.

Celilo already has good machinery for "module is missing config from its
own manifest" — `interviewForMissingConfig` /
`interviewForMissingSecrets` in `services/config-interview.ts`, invoked
by `module-deploy.ts` during pre-flight. The same pattern doesn't extend
to "module A's deploy needs module B to gain a config value", because
the trigger isn't a missing key in B's manifest — B has been configured
exactly as its manifest required, just not for the *specific value* A
needs.

## User's Vision

When module A's hook discovers that module B doesn't yet provide some
value A needs, the user should see the same conversational interview
experience they already see on first-time module config — not a wall of
shell commands.

In the celilo-website / namecheap case, that means a flow like:

```
■  on_install: registering route for celilo.computer

  namecheap doesn't yet manage "celilo.computer". Add it now? (Y/n) y

  Namecheap DDNS password for celilo.computer
  (Advanced DNS → Dynamic DNS panel): ********

  ✓ namecheap.additional_domains += "celilo.computer"
  ✓ namecheap.additional_ddns_passwords["celilo.computer"] set
  ✓ Redeployed namecheap
■  on_install: route registered for celilo.computer
```

In `--no-interactive` mode, the same plumbing emits the exact CLI
recipe so CI scripts have a fix.

## Design Decisions

### 1. New manifest concept: ensurable inputs

A providing module declares, in its manifest, how to "ensure" that some
identity (e.g. a domain name) is covered by its config. This is what
turns the cross-module ask from a per-capability special case into a
generic framework feature.

Proposed shape, on the **provider** side (namecheap's manifest):

```yaml
provides:
  capabilities:
    - name: dns_registrar
      version: 3.0.0
      data:
        ...
      ensures:
        - id: managed_domain          # symbolic name consumers reference
          inputs:
            - kind: append_to_array
              target: config.additional_domains
            - kind: set_in_object
              target: secret.additional_ddns_passwords
              key: "{{value}}"
              prompt: "Namecheap DDNS password for {{value}}"
              hint: "Advanced DNS → Dynamic DNS panel"
          post: redeploy_self          # what to do after config changes
```

The `target:` prefix (`config.*` vs `secret.*`) is what tells the
framework whether to treat the input as configuration or as a secret —
matching the existing manifest convention where secrets are declared
under `secrets:` and configs under `variables:`. No extra `sensitive`
flag is needed on the input; secret targets are handled with the same
masking and storage path as the existing per-secret flow.

Reading this aloud: "If a consumer asks me to ensure a `managed_domain`
exists for some value V, the framework should append V to my
`additional_domains` config array and set V as a key in my
`additional_ddns_passwords` secret object, prompting for the value with
this prompt, and then redeploy me."

Two `inputs` kinds cover today's known shapes; we'll add more (e.g.
`set_scalar`, `add_to_set`) when a real module needs them.

### 2. Structured capability errors

Capability implementations stop throwing prose errors for cross-module
gaps. They throw a structured value the framework recognises:

```ts
class MissingProviderInputError extends Error {
  readonly providerModuleId: string;   // 'namecheap'
  readonly ensureId: string;           // 'managed_domain'
  readonly value: string;              // 'celilo.computer'
  readonly humanContext?: string;      // 'register_route customDomain'
}
```

`createPublicWeb`'s `register_route` change (today's failing path):

```ts
if (request.customDomain && !managedDomains.includes(request.customDomain)) {
  throw new MissingProviderInputError({
    providerModuleId: providerOf('dns_registrar'),
    ensureId: 'managed_domain',
    value: request.customDomain,
    humanContext: `register_route customDomain="${request.customDomain}"`,
  });
}
```

The capability doesn't know — and shouldn't know — *which* module
provides `dns_registrar`; the framework injects that when constructing
the credentials, the same way `managedDomains` is injected today.

### 3. Hook executor catches and resolves

The framework already runs hook scripts inside a managed executor. That
executor catches `MissingProviderInputError`, looks up the provider
module's `ensures` block, and runs a small interview against *that
module's* config/secrets:

1. Confirm: "namecheap doesn't yet manage 'celilo.computer'. Add it
   now? (Y/n)" — interactive only; in `--no-interactive` mode this
   becomes the failure path with the CLI recipe.
2. For each `inputs` entry, apply it:
   - `append_to_array`: read current value, append `value`, write back
     via the same `moduleConfigs` path the existing interview uses.
   - `set_in_object`: prompt for the per-key value (using `prompt` /
     `hint`), then update the secret JSON object.
3. Run `post` (e.g. `redeploy_self` → `module deploy <provider>`).
4. Re-invoke the *original* hook from the start. Hooks must already be
   idempotent (they re-run on retry today), so a clean retry is the
   simplest contract.

We deliberately do **not** patch state and continue mid-hook — too much
in-flight invariant to reason about.

### 4. Reuse existing interview UI

The two new `inputs` kinds slot into `services/config-interview.ts`
alongside the current `MissingVariable` flow. We add a sibling type
`EnsureInput` and a function `interviewForEnsureInputs(moduleId,
ensureId, value, db)` that produces the same UX (banners, prompts,
secrets handling, log output) the user already knows.

`promptText` / `promptPassword` stay where they are; the interview
function just iterates `inputs` and dispatches.

### 5. Non-interactive mode (CI) keeps printing the recipe

When `process.stdout.isTTY === false` or `--no-interactive` is set, the
executor prints the same recipe shape as today — but generated from the
declarative `ensures` block, so it stays correct as the manifest
evolves:

```
✗ namecheap doesn't manage "celilo.computer". Resolve before re-running:

    celilo module config set namecheap additional_domains \
      '<append-value>celilo.computer</append-value>'
    celilo module secret set namecheap additional_ddns_passwords \
      '<set-key>celilo.computer=<password></set-key>'
    celilo module deploy namecheap
```

(Or, equivalently, a single composite command — see "Open Questions".)

### 6. Discovery of consumer needs

The capability call site is the only place that knows what `value` it
needs (`celilo.computer` came from the consumer's `config.domain`). We
do not try to statically extract this from hook source code — that
proved brittle in earlier attempts at preflight analysis. Cross-module
gaps are caught at the moment of the capability call.

### 7. Loop protection

If a `post: redeploy_self` itself triggers another
`MissingProviderInputError` for the same `ensureId` + `value` combo,
abort with "circular ensure" error. This catches misconfigured
manifests where `redeploy_self` doesn't actually pick up the change.

## Implementation Plan

### Phase 1 — Manifest schema + structured error

Files:

- `packages/capabilities/src/errors.ts` (new) — export
  `MissingProviderInputError` so capability implementations can throw it
  and the executor can catch it across the package boundary.
- `apps/celilo/src/manifest/schema.ts` — add `ensures` to the
  `provides.capabilities[]` schema (zod). Validate at module import.
- `apps/celilo/schemas/module-manifest.schema.json` — JSON Schema
  mirror so editors lint authors' manifests.
- `modules/namecheap/manifest.yml` — add the `ensures` block above.

Acceptance: existing modules keep importing; namecheap's `ensures`
parses without error; a manifest with a malformed `ensures` block fails
import with a clear message.

### Phase 2 — Capability error path

- `packages/capabilities/src/public-web.ts:559` — replace the prose
  `throw new Error(...)` with `MissingProviderInputError`. Provider
  module ID is added to `PublicWebCredentials` (next to
  `managedDomains`) and injected in the executor at hook-construction
  time.
- Update the capability tests in
  `packages/capabilities/src/public-web.test.ts` (and any module-side
  unit tests that pattern-match on the old string) to assert the new
  error class.

Acceptance: `register_route` with an unmanaged customDomain throws a
`MissingProviderInputError`; existing happy-path tests still pass.

### Phase 3 — Executor catches + resolves

- `apps/celilo/src/services/config-interview.ts` — new
  `interviewForEnsureInputs()`; share the prompt helpers used by the
  existing config / secrets interview.
- `apps/celilo/src/services/module-deploy.ts` — wrap hook execution in
  a try/catch for `MissingProviderInputError`. On catch:
  1. Load provider's manifest, find matching `ensures` block.
  2. Run `interviewForEnsureInputs(...)`.
  3. Apply `post` (initially `redeploy_self` only).
  4. Re-invoke the original hook.
- Loop guard: track `(providerId, ensureId, value)` per deploy; abort
  on second occurrence.

Acceptance: `celilo module deploy celilo-website` against a fresh
namecheap install (no `additional_domains`) prompts for the password,
updates namecheap, redeploys it, and completes the website deploy in
one CLI session. `--no-interactive` prints the composite recipe and
exits non-zero.

### Phase 4 — Migrate other capabilities (follow-up)

- Audit other cross-module checks for `Error` strings that suggest CLI
  recipes; convert each to `MissingProviderInputError` + an `ensures`
  block on the relevant provider.
- Today's known sites: `dns_registrar.managed_domains` (this design).
  Possible future: `idp.client_callbacks`, `dns_internal.zones`.

## Testing Strategy

### Unit

- `services/config-interview.test.ts` — new tests for
  `interviewForEnsureInputs`: array append, object set, secret
  prompting, idempotency (running twice for the same value is a
  no-op).
- `manifest/schema.test.ts` — `ensures` validation: required fields,
  unknown `kind` rejected.
- `packages/capabilities/src/public-web.test.ts` — assert
  `MissingProviderInputError` is thrown with correct fields.

### Integration

- `apps/celilo/test-integration/` — new test:
  1. Import namecheap (no `additional_domains`).
  2. Import celilo-website (`config.domain = "example.com"`).
  3. Drive `module deploy celilo-website` with a stub `promptPassword`
     that returns a fixed value.
  4. Assert: namecheap config now contains `"example.com"`;
     namecheap secret JSON contains `{"example.com": "<stub-pw>"}`;
     celilo-website deploy completes.

### E2E (optional, ask first per project policy)

`packages/e2e/tests/cross-module-interview.test.ts` — full flow with
a real Namecheap-shaped DDNS simulator. Skip on first ship; revisit if
we hit regressions.

### Regression

- `--no-interactive` deploy still prints the recipe and exits 1.
- Hook re-invocation after a successful interview doesn't double-apply
  side effects (caddy route registration, etc.). Confirm by
  asserting routes table is unchanged in count when the same hook
  runs twice.

## Critical Files

**New:**
- `apps/celilo/designs/CROSS_MODULE_CONFIG_INTERVIEW.md` (this doc)
- `packages/capabilities/src/errors.ts`

**Modified:**
- `apps/celilo/src/manifest/schema.ts`
- `apps/celilo/schemas/module-manifest.schema.json`
- `apps/celilo/src/services/config-interview.ts`
- `apps/celilo/src/services/module-deploy.ts`
- `packages/capabilities/src/public-web.ts`
- `modules/namecheap/manifest.yml`

**Reference (read but don't change):**
- `apps/celilo/src/services/deploy-validation.ts` — existing variable
  resolution pattern this design mirrors.
- `apps/celilo/src/services/module-deploy.ts:23–25` — call site for
  the existing `interviewForMissingConfig` /
  `interviewForMissingSecrets`.

## Open Questions

1. **Composite CLI command for non-interactive mode.** The current
   `module config set` doesn't have an "append to array" or
   "merge into object" mode — users have to read+modify+write JSON by
   hand. Should we add `module config append <id> <key> <value>` and
   `module secret merge <id> <key> '{"k":"v"}'` so the recipe is one
   command per input, or keep the recipe as multi-step JSON edits?
   Worth doing regardless; not strictly blocking.
2. **`post` actions.** Phase 3 only handles `redeploy_self`. Future
   modules might want `restart_service`, `run_hook`, etc. Add when
   needed; don't over-design now.
3. **Multi-value ensure.** A consumer could in theory need an entire
   array's worth of values (e.g. "ensure these 5 subdomains"). Today's
   one-value-per-error contract handles that by surfacing them one at
   a time. If that's awkward in practice we'll batch later.
4. **Confirm prompt wording.** Default to opt-in ("Add it now? (Y/n)")
   or opt-out? Opt-in feels right for changes that touch other
   modules' state, but worth pinning down before implementation.
