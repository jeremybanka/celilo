---
---

No package release. This PR changes `modules/**` only — the providers that
withdraw a removed consumer's state and the consumers that stop withdrawing it
themselves (celilo#847, part 2). Modules ship through the celilo registry, so
each one bumps its own `manifest.yml#version` instead.
