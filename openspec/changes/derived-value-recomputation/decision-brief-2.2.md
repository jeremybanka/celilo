# Task 2.2 — is it worth what it costs?

> ## DECIDED, 2026-08-15: option A. The recommendation below was NOT taken.
>
> The operator chose the full sequenced migration — G2, not-storing, the structural guarantee —
> and explicitly rejected option D. The reason is worth carrying forward because it is a
> principle rather than a risk calculation:
>
> > *"it's an architectural mess to have bad data heal itself. I don't love it."*
>
> D's premise is that a wrong row is corrected on the next build. That was rejected as an end
> state, not disputed as a mechanism. On the cost side: *"I'm not concerned about the risk."*
>
> **Two consequences.** D is not being implemented, because A makes the rows stop existing and
> freshness then comes for free — D would be work that step 6 deletes. And the container_service
> gap below is not a caveat any more, it is **step 0**: a Proxmox simulator for the rig, so that
> A's step 2 is verifiable by something other than reading the diff. Proposed separately.
>
> Everything below is preserved as written, including the recommendation that was declined. It
> is the reasoning the decision was made against, and rewriting it to match the outcome would
> destroy the only record of why the question was live.

**Status: a brief for the operator, written 2026-08-15 after sections 2b and 3 landed.**
Companion to [read-sites-audit.md](./read-sites-audit.md), which establishes the cost. This one
asks what remains to be bought.

## The change bundles two goals, and only one of them is the outage

- **G1 — a derived value must not go stale.** This is what took DNS down on 2026-08-14.
- **G2 — `module_configs` should store only user intent.** Make staleness structurally
  impossible rather than a property maintained by discipline.

Task 2.2 pursues **G2**. The thirteen-reader blast radius in the audit is entirely G2's cost.
So the question is not "how do we sequence 2.2" but **how much of G1 is still open**, because
that is what would justify the risk.

## How much of G1 is still open: measured, not estimated

Declared variables across the 22 shipped modules, by `source`:

| source | count | re-derived on every build? |
|---|---:|---|
| `user` | 97 | n/a — the operator's |
| `infrastructure` | 51 | **yes** |
| `system` | 15 | **no — frozen once written** |
| `capability` | 7 | **yes** |

Two places decide this, and they agree with each other:

- `variables/declarative-derivation.ts` — `shouldRederive` is
  `source === 'capability' || source === 'infrastructure'`. Anything else with a value already
  in `selfConfig` is skipped outright.
- `variables/context.ts` — `rederivableSources` is the same two, so only those get re-persisted
  when they change.

So **58 of the 73 derived variables already heal themselves on every build.** The entire
remaining staleness exposure is **15 variables across exactly two modules: `technitium` and
`knot-unbound-internal`** — both DNS resolvers, and the 2026-08-14 outage was a `source: system`
variable on `technitium`. That is not a coincidence. It is the whole of the class.

## The option that was not on the list

**Option D — close G1 directly.** Add `system` to those two predicates. Two lines plus tests. It
touches **none** of the thirteen readers, because the rows keep existing; they simply stop being
frozen. A stale `source: system` row becomes self-healing on the next build, which is exactly the
"the first person to renumber a subnet activates it silently" risk the field audit flagged.

Three things make it safe now that were not true a day ago:

1. **#785 landed the hyphen fix.** Before it, re-deriving `vpn_subnet` would have thrown on
   `$system:network.control-plane-vpn.subnet` and been swallowed. Re-deriving a class that
   cannot resolve would have been worse than leaving it frozen.
2. **#787 makes `set` refuse `source: system`.** So re-derivation cannot overwrite an operator's
   deliberate value — there is no longer a supported way to create one.
3. **A failed derive is caught and skipped**, leaving the existing row intact. The change cannot
   erase a value; at worst it declines to refresh one.

**Gate:** the two golden fixtures that carry these variables
(`test-fixtures/golden/{homebridge,dns-external}/ansible/inventory/group_vars/all.yml`), plus the
`technitium` and `knot-unbound-internal` e2e suites. Per the field audit every live row currently
matches system config exactly, so a correct implementation should move nothing today — which
makes any golden diff a real signal rather than noise.

## What G2 still buys after 2b + 3 + D

Honestly stated, because it is not nothing:

- **Orphan rows.** If a derive stops resolving entirely — the manifest changed, the provider was
  removed — the catch-and-skip leaves the old row in place forever. D does not fix this; only
  not-storing does.
- **The structural guarantee.** Under D, "derived values stay fresh" is a property maintained by
  two predicates that a future author must remember to extend. Under G2 it is impossible to get
  wrong, because there is nothing to go stale.

Both are real. Neither is the outage.

## What it costs, and the part that should worry you most

The audit lists thirteen readers, four of which fail silently, and one — the `dns_ingress_ip`
allocation guard — that reintroduces the 2026-08-14 failure on a timer.

Worse, **the gate cannot see the worst of it.** 33 e2e files use `machine add`; **zero** use
`service add` or a container_service. Every e2e deploy lands on the machine pool. The most severe
2.2 breakages are on the container path:

- `target_ip` comes from IPAM, not from a machine record;
- `deployed-systems` returns `[]` and records no address;
- `infrastructure-variable-resolver` throws `IPAM allocation not found`.

None of it is reachable from the rig. **`cele2e run --all` would come back green on a 2.2 that
breaks every Proxmox deploy.** That is the same shape as the defect that started all of this: a
gate structurally unable to observe the failing case, reporting success with complete confidence.

## Recommendation

**Do D now. Then task 1 (the `source` column) if the schema should carry provenance. Re-scope 2.2
as its own change with the audit as its statement of work — and treat declining it as a
legitimate outcome.**

The accounting: 2.2 costs a multi-PR migration across the Ansible path, the deploy/IPAM path and
the validation gates, with four silent failure modes, verified by a rig blind to the path where
the worst ones live — to buy orphan-row cleanup and a structural guarantee, on top of a staleness
class that D closes in two lines.

**If the guarantee is wanted anyway**, that is option A, roughly six PRs in this order — each
independently verifiable, persistence removal last:

1. Ansible path (`buildHostVars`, `extractInventoryHost`) — gated on golden files.
2. Deploy/IPAM path (`infrastructure-variable-resolver`, `deployed-systems`, `deploy-planner`,
   `proxmox-state-recovery`, the `dns_ingress_ip` guard).
3. Validation gates (`deploy-validation`, `generator`, `module-generate`, `status`).
4. The three raw-rows hook contexts, `module-deploy`'s `ip.primary`, `provider-lookup`, and the
   capability `$self:` resolution in `context.ts`.
5. Schema `source` column + migration.
6. Remove the persistence.

**Step 2 needs a container_service e2e fixture built first, as a prerequisite rather than an
afterthought.** Without one, that PR is unverifiable by anything except review, and it is the
step that can break every Proxmox deploy.

**Option C — all at once — is not advisable**, principally because its verification story is the
false green above.
