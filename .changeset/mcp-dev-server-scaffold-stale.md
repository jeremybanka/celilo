---
'@celilo/mcp-dev-server': patch
---

The scaffolded e2e stub no longer shows a `deployFirewall()` call that has been
wrong since 2026-08-14.

`963b1d5c` removed `deployFirewall({ zones })` in favour of deriving the
firewall's legs from the topology, and updated the commented example in
`scaffold.ts` to match — but its changeset named `@celilo/e2e` and `@celilo/cli`
only. So the source changed and the package never shipped, and every module
scaffolded from the published copy still hands new authors the removed
signature to uncomment.

That is exactly the drift the publish preflight is built to catch, and it caught
it: `@celilo/mcp-dev-server@0.2.6` is on npm with commits landed after its last
version bump. The lesson is about the changeset, not the code — a change that
edits a file must name every package that ships that file, and a sample inside a
template is shipped code even when it is commented out.
