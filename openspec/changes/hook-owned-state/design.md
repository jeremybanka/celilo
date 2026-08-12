## Context

### The three kinds of row

`module_configs` and `secrets` hold three different things that look identical
once written:

| kind | example | recomputable? | persist? | who owns it |
|---|---|---|---|---|
| **Operator intent** | `caddy.acme_email` | no | yes | the operator |
| **Derived** | `knot-unbound-internal.dmz_subnet` ← `$system:network.dmz.subnet` | yes, from a source of truth | **no** — recompute | the framework |
| **Hook-discovered** | `caddy.public_ip`, `lunacycle.smoketest_bot_token` | **no** — learned from the world | **yes** | the hook |

The middle row is `openspec/changes/derived-value-recomputation` and is out of
scope here. This change is the third row: state a hook learns at runtime that
nothing can recompute, so it *must* be stored — and which today has no home of
its own, only the secrets channel.

**Sensitivity is a property within that category, not what defines it.**
`smoketest_bot_token` (sensitive) and `public_ip` (not) have identical
lifecycles: discovered during a hook, persisted, read back by later hooks and by
the capability loader. They differ only in whether the bytes need encrypting.
Framing the write surface as "secrets" is what forced caddy to encrypt a
non-secret.

### What exists today

A hook's return value is a side channel into the `secrets` table. Three code
paths implement it, verbatim:

| site | hook | writes onto |
|---|---|---|
| `module-deploy.ts:613` | `validate_config` | the deploying module |
| `module-deploy.ts:1067` | `container_created` | the **provider** module (`capRecord.moduleId`) |
| `module-deploy.ts:1273` | `on_install` | the deploying module |
| `module-deploy.ts:673` | `on_install` (config-only path) | **nothing — the block was never added here** |

Each copy: iterate `hookResult.outputs`, keep entries where
`typeof value === 'string'`, encrypt, then select-then-update-or-insert on
`(moduleId, name)` because there is no unique constraint. The contract type is
`SecretCapturingHookOutput = Record<string, unknown> | void`
(`packages/capabilities/src/contracts.ts:86`) — "return anything," and the
runtime decides what it meant.

Consequences:

1. **No manifest cross-check, and both real users exploit that.**
   - `caddy`: `secrets: declares: []` (`modules/caddy/manifest.yml:91`), yet
     `on_install` returns `{ public_ip }` (`setup-network.ts:396`), read back at
     `capability-loader.ts:344`.
   - `lunacycle`: declares only `smoketest_bot_password`
     (`~/hobby/lunacycle/manifest.yml:159-176`), yet `on_install` returns
     `{ smoketest_bot_token }` (`celilo/scripts/setup-web.ts:209-228`). Its
     manifest documents the mechanism at `:167-169`.

   Writing an *undeclared* name is not an accident in either module. It is the
   channel's only mode.
2. **Systemless modules silently lose writes.** The config-only branch runs
   `on_install` (`:673`) and discards its outputs. Nothing warns.
3. **Only strings survive.** Objects, numbers, booleans are dropped without a
   diagnostic; a `string-map` must be returned pre-`JSON.stringify`'d.
4. **No delete.** Clearing a map means writing `'{}'`.

### How this bit us

`generic-cpanel-hosting-provider` takes an SSH password once, installs celilo's
key, and must then **discard** it. The only write path on a systemless deploy is
`validate_config`'s outputs — so a hook named "validate config" performs a
mutating SSH operation against a third-party host and returns a pruned password
map. It works, it is tested, and it reads as a lie.

### Known consumers of the channel (audited)

| module | hook | key | declared? | breaks on removal |
|---|---|---|---|---|
| `caddy` | `on_install` | `public_ip` | no | `capability-loader.ts:341-345` loses caddy's WAN IP → public A records unwireable |
| `lunacycle` (out-of-repo, **deployed**) | `on_install` | `smoketest_bot_token` | no | `health-check.ts:127` degrades to a skip; `smoke-handler.ts:49-54` **throws hard** |
| `generic-cpanel-hosting-provider` | `validate_config` | `bootstrap_passwords` | yes | password never cleared |

Lunacycle has no `validate_config` and no `container_created` (grepped whole
repo). Its return shape is pinned by `celilo/scripts/setup-web.test.ts:360`.

### What makes the fix cheap

Hooks are **in-process**: `hooks/executor.ts:197` does `await import(scriptPath)`
and awaits the default export. The executor already holds `db` and the module id.
Injecting a live, typed accessor is a normal function call, not IPC.

## Goals / Non-Goals

**Goals:**
- Hook-discovered state has a declared home, sensitive or not, and the manifest
  says which.
- A hook writes and clears that state **explicitly**, visible at the call site.
- Writes are validated against the manifest — a typo is a loud error, never a
  phantom row.
- Behavior is **identical on every deploy path**; no per-path capture blocks, no
  path that silently drops writes.
- `caddy.public_ip` stops being encrypted.
- `external_web`'s bootstrap moves to a correctly-named hook.

**Non-Goals:**
- Changing secret storage or encryption. Only the code path that writes moves.
- Letting a hook write *another module's* state (see D3).
- A general-purpose module KV store — every written name is declared.
- **Fixing derived values.** `dmz_subnet` / `app_gateway` and friends belong to
  `derived-value-recomputation`. The only overlap is the `source` column (D7).

## Options

### Option A — Extract the helper, add the missing fourth site

`persistHookOutputsAsSecrets(db, moduleId, outputs)` called from all four sites.

- **For:** smallest diff (~40 lines deleted, one call added). Fixes the
  dropped-writes bug for every systemless module. Zero module changes, zero
  contract change. Satisfies Rule 2.5.
- **Against:** makes an implicit channel *consistently* implicit. The return
  value still silently means "write to the database"; `{ debug: 'x' }` still
  creates a secret; still no delete; `public_ip` still gets encrypted. And once
  the helper exists and all four sites are correct, pressure to fix the real
  thing drops to zero.
- **Verdict:** correct as a *bug fix*, wrong as *the* fix. Subsumed by C, which
  deletes all four sites rather than unifying them.

### Option B — A new dedicated hook

Add `bootstrap_credentials` / `on_configure` to `V1_HOOKS`
(`manifest/contracts/v1.ts:60`) whose outputs are persisted.

- **For:** honest naming for the one case that prompted this.
- **Against:** treats a naming symptom. The channel and all its defects survive;
  we simply gain a fifth site. Adds an eighth lifecycle stage every author must
  learn and every deploy path must call, to serve one module. The complaint about
  `validate_config` was never "we lack a stage."
- **Verdict:** rejected.

### Option C — A typed accessor for hook-owned state, injected into the context

Both stores get the same shape; the manifest decides which one a name lives in:

```typescript
interface HookStore {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): void;
  transaction(fn: (s: HookStore) => void): Promise<void>;
}
// context.secrets — names from manifest.secrets.declares (encrypted)
// context.config  — names from variables.owns where source: hook (plaintext)
```

`set`/`delete` validate against the manifest and throw otherwise. The executor
constructs both from `(db, moduleId, manifest, masterKey)`; all four capture
sites are deleted.

- **For:**
  - The write is **explicit and local**.
  - **Validated** — an undeclared name fails loudly, naming the module and the
    declared set.
  - **Path-independent** — the write happens inside the invocation, so there is
    exactly one implementation and no way to add a deploy path that forgets it.
    The four-site problem *stops existing*.
  - **Delete is expressible.**
  - **Sensitivity becomes a declaration**, so `public_ip` stops being encrypted.
  - Cheap, because hooks are in-process.
- **Against:**
  - Transactionality inverts (D4).
  - Breaking for modules that return secrets today — confirmed to include
    lunacycle.
  - Needs the `source: hook` enum value and a `source` column (D7).
- **Verdict:** chosen.

### Option D — Keep the return channel, but declare what it writes

`hooks.on_install.writes_secrets: [public_ip]` in the manifest; only listed keys
persist.

- **For:** kills the `{ debug: 'x' }` footgun and makes the channel legible from
  the manifest with no new runtime API. Keeps the all-or-nothing
  transactionality C gives up. Smaller blast radius.
- **Against:** the write is still invisible at the call site — you must read the
  manifest to know a return value hits the database. Still no delete. Still four
  capture sites to keep in sync, so the config-only gap needs a separate fix.
  Cannot express "this one isn't sensitive" without inventing a second list. Adds
  manifest surface to describe a mechanism we would rather not have.
- **Verdict:** best *incremental* option, and a genuine contender. Rejected: it
  entrenches the channel, and it cannot solve the sensitivity split that forced
  caddy to encrypt `public_ip`. **Retained as the fallback** if D4 proves decisive
  in review.

## Decisions

### D1 — Choose C

The defect is that persisting what a hook learned is not an *operation* — it is a
side effect of returning. Every other option manages that side effect
(A centralizes, B relocates, D annotates). C makes it an operation.

The duplication argument reinforces it: A yields one helper called from four
places; C yields zero places, because the write moves inside the invocation all
four paths already share. A defect class whose only fix is "remember to call the
helper at every new site" is exactly the kind that recurs — the config-only gap
is proof it already did.

### D2 — `public_ip` is not a secret; add `source: hook` rather than declare it as one

*(Supersedes the earlier "declare it in `secrets.declares`" resolution — review
established `public_ip` is not sensitive, so declaring it a secret would have
entrenched the misclassification.)*

Caddy's `public_ip` is its firewall's external IP, published from
`firewall.exposeService` and read at `capability-loader.ts:341-345`. It is not
sensitive. It is encrypted today for exactly one reason: the secrets channel was
the only door.

So the variable `source` enum (`user | capability | system | terraform |
infrastructure`) gains **`hook`**:

```yaml
variables:
  owns:
    - name: public_ip
      type: string
      required: false
      source: hook
      description: Firewall external IP, discovered by on_install via firewall.exposeService.
```

A `source: hook` variable is:
- **never prompted for** by the config interview — it is not operator input;
- **rejected by `celilo module config set`**, the way `source: infrastructure`
  already is (`module-config.ts:82`) — a hand-written value would be overwritten
  and is meaningless;
- **written only by `context.config.set`** from the owning module's hooks;
- **legible in the manifest**, which is the whole point.

Sensitive hook-discovered state keeps living in `secrets.declares` and is written
through `context.secrets.set`. One category, two stores, sensitivity declared.

### D3 — Cross-module writes stay framework-mediated

`container_created` persists onto the **provider** module
(`module-deploy.ts:1067`, keyed by `capRecord.moduleId`), not the deploying one.
A per-module accessor cannot express that, and should not: "any hook may write
any module's state" is a privilege we do not want.

That site stays framework code, but becomes an explicit, single-purpose
`recordProviderSecret(db, providerModuleId, name, value)` invoked by the deploy —
one narrow named path instead of a generic return-value sweep.

### D4 — Transactionality: the honest cost of C

*(Reviewed and agreed.)*

**Return channel:** outputs persist only after the hook resolves. Write three
values then throw → nothing persists. Failure is atomic.

**Injected accessor:** each `set` lands when called. Write, then throw → the
write stays. Failure is partial.

For most hooks that is an improvement — partial progress is what you want from a
bootstrap onboarding several accounts, and it is what makes `delete` meaningful.
But it silently changes semantics for any hook that assumed all-or-nothing.

Resolution: **make the choice explicit rather than pick a default.** `set` writes
immediately (the useful default for incremental setup); hooks needing atomicity
opt in:

```typescript
await context.secrets.transaction((s) => { s.set(a); s.set(b); });
```

which buffers and commits on success. `db.transaction` already exists and is used
for IPAM allocation (`variables/context.ts:395-407`). The audit flags which
existing hooks need it.

### D5 — Migration: remove the channel, do not deprecate it

Rule 3.9: a refactor is not done until the old name is deleted, and an
accept-both shim blinds the type-checker to stale call sites.

1. Delete `SecretCapturingHookOutput` from the contract types **first**, then let
   `tsc` enumerate every hook that returns state. That compile-error list *is*
   the checklist.
2. Migrate each in the same change.
3. Delete all four capture sites.

No dual-write window, no `outputs ?? context.secrets` fallback.

**Lunacycle is confirmed breaking** — deployed on the live fleet and using the
channel (`setup-web.ts:209-228`). Its migration is part of this rollout, not an
afterthought: declare `smoketest_bot_token`, switch the write to
`context.secrets.set`, update the two map-style reads and the pinned test. Since
a live out-of-repo consumer is affected, this warrants a `celilo_contract` major
bump rather than a v1 clarification.

### D6 — Reads become strictly `get(name)`

*(Review decision: "strict is the correct option.")*

The map-like surface (`secrets.foo`) goes away. One read idiom, per Rule 3.9;
keeping both would leave two ways to read and only one to write.

Cost is small and known: lunacycle reads at `setup-web.ts:176` and
`health-check.ts:127`, plus two `Record<string, string>` type declarations
(`setup-web.ts:42`, `health-check.ts:34`) and the test doubles. Nothing
enumerates or spreads the bag — no `Object.keys`, no destructuring off `secrets`
— so it is a mechanical swap.

While widening `module-config.ts`'s guard for `source: hook`, also widen it to
`capability` and `system`: today only `infrastructure` is rejected, so
`celilo module config set authentik auth_url …` **reports success** and is then
silently reverted on the next deploy. Same class of bug celilo#138 (operator-set infra config is silently overridden
at deploy) fixed for
`infrastructure`; it stopped one source short.

### D7 — The `source` column is shared with `derived-value-recomputation`

Both changes need to know who owns a `module_configs` row.

- This change needs it to enforce "only a hook writes `source: hook`" and to keep
  the interview and `module config set` away from it.
- `derived-value-recomputation` needs it to tell an operator row from a
  derived-seeded one, so it can stop persisting derived values without freezing
  the existing rows (its tasks 1.1/1.2, not built).

One column, both problems. Whichever change lands first adds it; the other
depends on it. Recorded in both proposals so it is not added twice with two
different shapes.

Audit finding relevant to sequencing: on the live install (celilo-mgr, 16
modules) **zero derived values have drifted** — all nine `source: system` rows on
`technitium` match current system config exactly. The derived migration is
therefore tiny *today*, and gets riskier the longer it waits.

## Risks / Trade-offs

- **Partial writes on failure** (D4). → Explicit `transaction()`; audit flags who
  needs it. `set` is an overwrite, so retries converge.
- **Lunacycle breaks.** Deployed, out-of-repo, uses the channel. → Its migration
  is a task in this change, not a follow-up; `smoke-handler.ts:49-54` throws hard
  if the token is missing, so verify end to end.
- **`caddy.public_ip` reclassification touches the DNS path.** →
  `capability-loader.ts:341-345` reads it from `providerSecrets`; that read moves
  to config. Covered by an e2e that registers a route on a new hostname.
- **Two stores, one concept** — an author must decide secret vs config. → The
  test is sensitivity alone, stated in the guide; the manifest makes the answer
  visible in review.
- **Scope creep into derived values.** → Out of scope; only the `source` column
  is shared (D7).

## Open Questions

*(None outstanding — the lunacycle audit and the `public_ip` classification are
resolved above.)*
