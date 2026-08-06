---
'@celilo/e2e': patch
---

Add `scripts/consumer-paths-changed.ts`: decides whether a push touches the npm-consumer-smoke consumer path, reading the push payload's `commits[].added/modified/removed`. This replaces `npm-consumer-smoke.yml`'s `on.push.paths` trigger filter, which made a required status check that often posted no status at all. Every uncertainty (truncated commit list, unrecognised payload, non-push event) resolves to "run it".
