---
---

e2e-only (no package release): adds an OFF-FLEET cPanel/SSH host to the cele2e
topology — a public peer of namecheap-dns/pebble with its own Apache, stock
WordPress `.htaccess`, pre-installed TLS, and an unprivileged SSH account — plus
the `hello-external-web` fixture and the `external-web-publish` test that drives
the whole chain. `@celilo/e2e` is in the changeset `ignore` list, so its version
is bumped by hand.
