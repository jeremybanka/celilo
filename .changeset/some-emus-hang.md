---
---

No package release. Archives the completed `wireguard-manager-app-oidc` OpenSpec
change to `openspec/changes/archive/2026-08-18-wireguard-manager-app-oidc/` — it
shipped in celilo#900 (the app performs its own OIDC login; `identity_header`
deleted; caddy-internal strips `X-Forwarded-User`; e2e suite green 9/9).

Design-only change, so no proposal, tasks or delta specs existed to sync.
