---
---

fix(modules): stop a wedged router endpoint from stranding technitium.

greenwave's router client had no request timeout, and technitium treated its
`optional` dhcp_server capability as optional only when ABSENT, not when
failing. Module-only change; no npm package release.
