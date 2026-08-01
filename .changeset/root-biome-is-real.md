---
---

Tooling/CI only: make `bunx biome` at the repo root resolve the real
`@biomejs/biome` instead of an unrelated 2016 npm package that exited 0 on
every input, and add a mutation-checked gate so it stays that way. No package
behaviour changes.
