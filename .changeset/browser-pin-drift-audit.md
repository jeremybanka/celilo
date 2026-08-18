---
"@celilo/cli": minor
---

`celilo system audit` gains a `browser_pin` category: a guardrail comparing
each module's bundled `playwright-core` against the browser celilo
provisioned.

It compares REVISIONS, not version strings. The revision is what actually
has to match a build, and each `playwright-core` states its own in the
`browsers.json` inside the package — which is where 1193 and 1223 came
from. Reading it out of the bundle is what keeps this honest; a
version→revision table would rot silently and be believed while it did.

It warns and never blocks. Under the managed-browser-runtime design a
consumer passes an explicit `executablePath`, so a client bump can no
longer move the browser out from under it — the hard failure is gone. What
remains is a client several minors from its browser's build driving it over
a protocol the two were versioned together: real, unquantified, and not
something to block a deploy on.

It stays silent in the two cases that are normal rather than wrong: a host
with no browser provisioned (installation is opt-in, and `system doctor` is
where an absent browser is reported), and a module that bundles no browser
client (almost every module). A check that fired in either case would put a
permanent finding on every host in the fleet and train operators to ignore
the audit.

Adding a drift category does not create a monitor, so this is a `system
audit` finding rather than a page.
