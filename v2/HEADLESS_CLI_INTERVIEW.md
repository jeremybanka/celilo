# Headless CLI Interview — every operator command drivable without a TTY (ISS-0127)

## Status

**Approved + implemented. 2026-06-19.** Owns the headless-drivability dimension
of ISS-0127 (severity high). Author: Claude (Opus) at psbanka's request after a
`service reconfigure` on celilo-mgr could not be driven over non-TTY SSH (it
hung on a clack prompt). D2 (Option C) approved by the operator; implemented in
the same PR (the `interview.*` primitive + responder wiring + the full
interactive-command sweep + the recurrence gate).

## Context

celilo already has a proven headless-interview mechanism — `module deploy`
routes every question through the **event bus**: it emits a `*.required.*` event
and blocks (forever, `timeoutMs: 0`) until a *responder* emits a correlated
reply (`reply_for = <query id>`). Three responders exist:

- **terminal-responder** — auto-started on a TTY; renders the question with clack
  and replies with the operator's answer.
- **programmatic-responder** — `celilo events respond --values <file>`; answers
  from a JSON map, for CI / unattended runs.
- **one-shot** — `celilo events reply <id> <value>`; a human or a Claude session
  watching `celilo events tail` answers a single pending question.

So the operator (or a Claude session over non-TTY SSH) *can* drive a deploy with
zero keyboard interaction. **But several operator commands never touch the bus —
they call clack helpers (`promptText`, `promptPassword`, `p.select`,
`p.multiselect`, `p.confirm`) as their *only* input path** and therefore block on
a TTY. That is the defect class ISS-0127 tracks. The operator's stance: *"I
object to any aspect of the CLI that can't be driven through the event-bus."*

## User's vision

> "Stop messing about and handle ISS-0127. There shouldn't be any stdin-based
> interactivity with celilo — celilo should use the event-bus for all
> interactivity."

Every operator operation runs without a human at a keyboard. The interactive
prompt is a *convenience rendering* of a bus question, never the sole input
mechanism. One pattern for all commands, enforced so the next interactive-only
command can't ship.

## Inventory — who takes input today

(Acceptance #1. From a read of `apps/celilo/src/cli/commands/` + `prompts.ts`.)

| Command | Input path | Headless? |
|---|---|---|
| `module deploy` | **event-bus** (`config-interview.ts` → `busInterviewGuarded`) | ✅ reference |
| `module generate` | `promptForMissingConfig` (display-aware) | ⚠️ partial — verify |
| `module config set/get` | CLI args only | ✅ (no interview) |
| `service add proxmox` | bus interview (name, zones, ip/port, node, storage, VM-template, LXC-template, download); creds via flag/env | ✅ drivable (token via `--api-token-id`/`--api-token-secret` or `$PROXMOX_API_TOKEN_ID`/`$PROXMOX_API_TOKEN_SECRET`) |
| `service reconfigure` | bus interview (node, storage, LXC-template, download, VM-template) | ✅ drivable |
| `service add digitalocean` | bus interview (name, zones, region, size, image); token via flag/env | ✅ drivable (token via `--api-token` or `$DIGITALOCEAN_API_TOKEN`) |
| `system init` | bus interview (SSH-key confirm/select/paste) | ✅ drivable |
| `machine add` | bus interview (ip, ssh-user); SSH auth via `--ssh-key-file` | ✅ drivable |
| `module import` | bus interview (aspect approval) + `--accept-aspects` | ✅ drivable |
| `storage add local` | bus interview (name, path, make-default) | ✅ drivable |
| `storage add s3` | bus interview (name, bucket, region, endpoint, access-key-id, make-default); secret via flag/env | ✅ drivable (secret via `--secret-access-key` or `$S3_SECRET_ACCESS_KEY`) |
| `backup restore` / `backup delete` / `backup import` | `askConfirm` (+ `--yes`/`--force`) | ✅ drivable |
| `service remove` / `service verify` / `machine remove` / `storage remove` | `askConfirm` (+ `--force` where present) | ✅ drivable |
| `module remove` / `module upgrade` | `askConfirm` (+ `--force` on remove) | ✅ drivable |

All migrated commands route non-secret prompts through `askInterview`
(`services/bus-interview.ts`) wrapped in `withInterviewSession`, which starts a
terminal-responder only when stdin is a TTY. Service-credential secrets
(proxmox/DO tokens, S3 secret key) resolve via the shared
`cli/service-credential.ts` helper (flag → env → TTY clack password →
fail-fast), never over the bus (D7). The recurrence gate
(`test-integration/cli/headless-drivable.test.ts`) fails any future
`commands/*.ts` that imports clack or a `prompts.ts` input helper.

The clack helpers in `apps/celilo/src/cli/prompts.ts` (`promptText`,
`promptPassword`, `promptConfirm`, `showNote`) have **no** non-TTY fallback — by
design, because the deploy path bypasses them. That bypass is the seam: today
only deploy uses the bus; everything else uses the bypassed clack helpers.

## Design decisions

### D1. Canonical mechanism: the event-bus interview. (settled)

Per the operator's stance and the proven deploy path, the **one** input
mechanism is the bus `*.required.*` → reply pattern. clack is reduced to *one*
renderer of a bus question (the terminal-responder), not an input path commands
call directly. This is acceptance #2's "canonical mechanism."

### D2. How non-module commands ask. (DECIDED 2026-06-19: Option C)

**Decision: Option C — the generic interview primitive.** Operator chose the
structural fix over the fast patch: "event-bus for ALL interactivity."

Deploy's families are module-scoped: `config.required.<module>.<key>`,
`secret.required.<module>.<key>`, … But `service add`/`reconfigure`/`system
init` ask about things that aren't a module config key (a service's target
node, a VM-template choice, zones). Two ways to model that:

- **Option A — reuse the `config` family with a synthetic scope.** Emit
  `config.required.service:proxmox-home-lab.default_target_node`. The responder
  already handles the `config` family unchanged; the *command* stores the reply
  into `provider_config` instead of a module-config row (storage is always the
  emitter's job, so responders need no change). Smallest change; but it overloads
  "config" to mean "any interview answer," and secrets-in-an-interview (the
  proxmox token) still need the `secret` family's out-of-band encrypted handling.

- **Option C (recommended) — one generic interview primitive.** Add a family
  `interview.required.<scope>.<key>` and a single helper
  `askInterview({ scope, key, type, message, options?, secret?, validateHint? })`
  that wraps `busInterviewGuarded`. Reimplement the `prompts.ts` helpers on top
  of it, so existing callers keep working *and* automatically become
  bus-backed. Responders gain one generic `interview.*` handler (terminal
  renders by `type`; programmatic answers by `scope.key`; secrets use the
  existing out-of-band encrypted path keyed by `secret: true`). This is the
  cleanest end-state, makes the recurrence gate trivial ("never import clack in a
  command; call `askInterview`"), and unifies all future commands on one path.

Recommendation: **C**. It is more work now (a new family + responder handler +
reworking `prompts.ts`) but it is the only option that structurally prevents
recurrence and matches "the event-bus for *all* interactivity." A is a faster
patch of just the two seed commands but leaves the clack helpers as a live
non-bus input path that the next command will reach for.

### D3. Every question needs a stable identity (`scope.key`).

A headless responder answers by key, so each prompt must carry a stable
`scope.key` (e.g. `service:proxmox-home-lab.default_target_node`). Today clack
prompts carry only a `message` string. Giving each a key is the bulk of the
per-command work and is unavoidable under any option.

### D4. Secrets never travel in a reply payload.

Interview secrets (proxmox token, SSH password) follow the existing `secret`
family rule: the responder writes the plaintext **out-of-band** to the encrypted
store and emits only `{ acknowledged: true }`. `askInterview({ secret: true })`
routes to that path. No secret lands in the events DB in cleartext.

### D5. Flags remain a first-class non-interactive path too.

Acceptance #3 allows "flag value *or* interview answer." Where a flag already
exists (or is natural), it pre-fills the answer and the bus question is only
raised for what's still missing — mirroring deploy. Bus interview is the
universal fallback; flags are sugar.

### D6. Recurrence gate.

A test (preferred over lint for richness) walks `src/cli/commands/*.ts`: any file
importing `@clack/prompts` or a `prompts.ts` interactive helper **fails** unless
it is the terminal-responder or is on an explicit allow-list. New
interactive-only commands break CI. (Acceptance #5.)

### D7. Secrets over the bus vs flag/env. (DECIDED 2026-06-19)

Two kinds of secret prompt, two paths — secrets NEVER transit the bus in
cleartext (D4):

- **Module secrets** (an existing owner + encrypted store keyed by
  `module.key`): keep the proven `secret.required.*` path — the responder writes
  out-of-band to the module secret store and replies `{ acknowledged: true }`.
- **Service credentials** (`service add`: proxmox token, DO token, SSH
  password): at interview time the service does not exist yet, so there is no
  store to write to and no safe out-of-band sink. Therefore the headless path
  for service-credential secrets is **flag / env** (e.g. `--api-token-secret`
  or `PROXMOX_API_TOKEN_SECRET`), not a bus reply. The interactive fallback is a
  local clack `password` prompt — which is acceptable because it is a *local*
  secret read, not a bus-routed input, and a non-interactive run supplies the
  value via flag/env instead. Non-secret answers in the same command (name,
  zones, target node, storage, template choices) still go through the bus
  interview. This keeps zero-TTY `service add` possible (acceptance #4) without
  ever putting a credential on the bus.

The recurrence gate (D6) therefore allow-lists a local clack `password` prompt
*when the command also exposes a flag/env path for that secret*; every other
clack input usage in a command is a failure.

## Implementation plan

1. **Primitive + responder (Option C).** Add the `interview.required.*` family
   and payload to `bus-interview.ts`; add `askInterview()`; extend
   terminal-responder + programmatic-responder + `events reply` to handle the
   generic family; route `prompts.ts` helpers through it.
2. **Migrate the two seed commands** — `service add proxmox`, `service
   reconfigure` — so every prompt is an `askInterview` with a stable key.
   Prove both drive end-to-end headlessly via `events reply` / `--values`
   (acceptance #4). This unblocks the node3 VM-template build that started all
   this.
3. **Recurrence gate** (D6) — lands with the seed migration so the rest can't
   regress.
4. **Sweep the remainder** — `system init`, `machine add`, `service add
   digitalocean`, `storage add *`, and the `p.confirm` destructive commands;
   finalize the inventory.

## Testing strategy

- Unit: `askInterview` emits the right event + parses the reply; programmatic
  responder answers `interview.*` by `scope.key`; secret path emits only
  `acknowledged`.
- Integration: `service reconfigure` and `service add proxmox` driven to
  completion with **zero TTY** via a `--values` responder, asserting the
  resulting `provider_config` equals the interactive result (acceptance #3/#4).
- Recurrence-gate test fails on a deliberately-reintroduced raw clack import.

## Critical files

- `apps/celilo/src/services/bus-interview.ts` (new family + `askInterview`),
  `apps/celilo/src/cli/prompts.ts` (route through the bus),
  `apps/celilo/src/services/terminal-responder.ts` +
  `programmatic-responder.ts` + `apps/celilo/src/cli/commands/events.ts`
  (generic handler).
- Seed migrations: `service-add-proxmox.ts`, `service-reconfigure.ts`.
- Recurrence-gate test under `apps/celilo/test-integration/` or a unit test.

## Related

- ISS-0127 (this issue), ISS-0128 (reconfigure VM-template gap — functional
  sibling), ISS-0129 (Phase-D builder; blocked on driving reconfigure headlessly).
- The proven path: `config-interview.ts`, `bus-interview.ts`,
  `terminal-responder.ts`, `programmatic-responder.ts`, `events.ts`
  (`events reply` / `events respond`).
- A separate functional bug surfaced en route (file follow-up): `service
  reconfigure` re-downloads the Ubuntu LXC template every run (its "exists?"
  check queries the wrong storage) and can early-return before the VM-template
  step — independent of headless-drivability.
