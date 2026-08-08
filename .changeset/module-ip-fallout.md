---
'@celilo/cli': patch
---

Bring the module scripts up to the `dns_registrar` contract that #654 shipped.

#654 deleted `ip` from `RegisterHostRequest` and `DnsRegistration` but left the
module-side references behind, on the reasoning that modules resolve
`@celilo/capabilities` from npm and so would keep compiling against the
published `0.11.0` — which they do, on an ordinary PR.

They do not on a **Version Packages PR**. That bumps `@celilo/capabilities` to
a version the registry does not have, which is exactly when
`scripts/workspace-fallback.ts` (celilo#642) redirects every module to the
workspace copy — the artifact about to be published. So the release PR was the
first thing to typecheck the modules against the new contract, and it went red
on eight errors across namecheap, forgejo and authentik.

No behaviour change beyond the contract: namecheap stops destructuring and
forwarding an `ip` it can no longer be given, and three registrar fakes in tests
stop echoing a field that does not exist. `expect(req.ip).toBeUndefined()`
becomes `expect(Object.keys(req)).toEqual(['fqdn'])` — the same invariant, now
that the old spelling is unrepresentable.

Verified in the condition that actually failed: bump capabilities to an
unpublished version, run `sync-consumer-pins`, and `check:modules` is clean —
as well as in the ordinary published-pin condition.
