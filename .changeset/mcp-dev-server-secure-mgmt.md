---
'@celilo/mcp-dev-server': patch
---

Add `secure-mgmt` to the zones a scaffolded module can declare, so module authors
can target celilo's control-plane tier. The scaffolder and its manifest schema
enumerated the zones independently of the core taxonomy and had drifted.
