---
'@celilo/cli': minor
'@celilo/core': minor
'@celilo/mcp': minor
---

Add `celilo module pause` / `celilo module unpause`, so a capability provider can be replaced without uninstalling its consumers.

Pausing takes a module out of celilo's control plane without uninstalling it: it stops receiving dispatched events and timer-driven hooks, its health checks stop running, and its alerts are suppressed. Configuration, secrets, IPAM/VMID allocations and zone placement are preserved untouched, and `on_uninstall` does not run.

**Pausing does not stop the module.** The data plane keeps serving by default, because capability consumption is deploy-time — every consumer calls `firewall`/`dhcp_server` from `on_install` and nothing calls it while merely serving traffic. Pausing `caddy` to swap the *firewall* must not take every website down. `--stop-infra` is the opt-in for operators who do want the box off.

**`unpause` redeploys.** That redeploy is the mechanism, not an implementation detail: it re-resolves the module's capabilities against whatever providers are present, which is how a consumer rebinds after its provider was replaced, and how provider-local state (port forwards, DHCP-handed-out DNS) is recreated from the consumers that own it. A failed unpause leaves the module paused rather than live and mis-bound.

`module pause --cascade` / `unpause --cascade` compute the affected set from the existing dependency graph and act in dependency-safe order — consumers first when pausing, providers first when unpausing. `--dry-run` prints the ordered plan. Cascade confirmation is an event-bus interview question, so the operation is drivable headlessly; `--yes` satisfies it.

**Two behaviour changes to `module remove`:**

- A **paused** module no longer counts as a dependent, which is what unblocks removing a provider. Sound rather than a loosening, because unpause cannot return the module to service without a redeploy.
- The dependency guard now counts a module as a dependent if it declares the capability under **`requires` or `optional`**, matching what the dependency graph already meant. This makes some removals stricter than before: `technitium` consumes `dhcp_server` under `optional:` and was previously invisible to the guard, so removing its provider silently orphaned its DHCP-handed-out DNS. Refusal messages now name each blocking module and which of the two declarations makes it one.

Paused modules are deliberately conspicuous, because a pause suppresses the alerting that would otherwise report the module as down: `module list` and `celilo status` show `PAUSED` with its age and reason, `system doctor` reports a failure for **any** paused module whatever its age, and every management-API response carries a warning naming the paused modules while anything is paused — including on commands unrelated to them.

**Rolling back while modules are paused will silently un-quiesce them.** An older CLI has no `unpause`, does not recognise `state = 'PAUSED'`, and does not consult the pause when dispatching. Unpause everything before downgrading `@celilo/cli`.

Note that `apt upgrade` does not apply database migrations; the additive `paused_at` / `pause_reason` migration must be applied on the management server before use.
