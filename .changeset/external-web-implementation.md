---
"@celilo/capabilities": patch
"@celilo/cli": minor
---

Add the `external_web` capability — off-fleet static publishing — and the
`generic-cpanel-hosting-provider` module that implements it.

`public_web` (caddy) serves sites celilo GOVERNS: it obtains TLS, registers
public + split-horizon DNS, and opens firewall ingress. `external_web` is the
other end of that axis: the host — a cPanel/SSH shared account, say — already
owns its domain, DNS, TLS, and web server, and celilo can place FILES there and
nothing else. The capability name carries the warning; the site is a leaf, not a
fleet citizen.

- `publishStaticSite({ path, sourceDir, hostname, spaFallback? })` mirrors the
  subset of `public_web` consumers actually call, so a content module targets
  either provider with `capabilities.external_web ?? capabilities.public_web`
  and no other change. Publishing to `/` is rejected — the document root holds
  the host's own site. Authoritative like `public_web` (#328): the publish GETs
  the route afterwards and throws unless it serves.
- `remote.ts` gains optional `user` / `port` / `identityFile` on `RemoteTarget`
  (defaults keep every existing call byte-identical) plus
  `installAuthorizedKey`, a one-time `ssh-copy-id` bootstrap that takes the
  account password through the child ENV — never a command string — so no
  `sshpass` dependency and no password in logs. `RunOptions` gains `env`.
- `@celilo/cli` registers `external_web` in `CAPABILITY_MODULE_MAP`; it loads
  through the existing module-owned path like `dns_registrar`, with no
  framework special-casing.
