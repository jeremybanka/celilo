## 1. remote.ts — non-root user, custom port, identity file

- [x] 1.1 Add optional `user`, `port`, `identityFile` to `RemoteTarget` (or a shared opts arg) in `packages/capabilities/src/remote.ts`; default `user=root`, `port=22`, identity = agent/system key.
- [x] 1.2 Update `sshInvocation` to emit `-p <port>`, `-i <identityFile>`, and `<user>@<host>`; keep every existing call byte-identical when the new fields are omitted.
- [x] 1.3 Extend `remote.test.ts`: assert defaults unchanged AND that user/port/identity render correctly; run `bun test packages/capabilities/src/remote.test.ts`.

## 2. Register the external_web capability

- [x] 2.1 Add `external_web: '1.0.0'` to `CAPABILITY_CONTRACT_VERSIONS` and `KnownCapabilityName` in `packages/capabilities/src/capability-contract.ts`.
- [x] 2.2 Create `packages/capabilities/src/external-web.ts`: `ExternalWebCapability` interface (`publishStaticSite({ path, sourceDir, hostname, spaFallback? })`), request/result types matching `public_web`'s subset plus an optional `spaFallback?: boolean`, and a `validatePublishRequest` that rejects `path === '/'`.
- [x] 2.6 Add the optional `spaFallback?: boolean` to `public_web`'s `PublishStaticSiteRequest` (ignored by Caddy for now) so the shared request type keeps `external_web ?? public_web` object-literal calls type-clean.
- [x] 2.3 Export `ExternalWebCapability` + types from `packages/capabilities/src/index.ts`.
- [x] 2.4 Add `external_web` to `CAPABILITY_MODULE_MAP` in `apps/celilo/src/hooks/capability-loader.ts` (script `scripts/publish-functions.ts`, module-owned dynamic-import path, default export).
- [x] 2.5 Unit test the validation (root-path rejection, signature parity) in `packages/capabilities/src/external-web.test.ts`; `bunx tsc --noEmit` clean.

## 3. generic-cpanel-hosting-provider module

- [x] 3.1 Scaffold `modules/generic-cpanel-hosting-provider/` (manifest + scripts) via the celilo-dev scaffolder; no `requires.system`, no zone.
- [x] 3.2 manifest.yml: `provides.capabilities: [{ name: external_web, version: 1.0.0, functions: [publish_static_site] }]`; secrets: an `accounts` map (label → `host`/`user`/`port`) + a transient bootstrap `password` per account; config: optional `docroot_overrides` (hostname→path map). One provider holds MANY accounts (namecheap-shaped), not one account per instance.
- [x] 3.3 `add_account` ensure (mirrors namecheap `managed_domain`): collect account host/user/port + one-time password; `post: redeploy_self`. The publish function throws `MissingProviderInputError` targeting this ensure when a hostname maps to no configured account.
- [x] 3.4 Bootstrap step: SSH with the one-time password, append `$system:ssh.public_key` to remote `~/.ssh/authorized_keys` (idempotent; `chmod 700 ~/.ssh`, `600 authorized_keys`), verify key-based SSH works, then clear the stored password.
- [x] 3.5 `scripts/publish-functions.ts`: implement `external_web` via `defineCapabilityFunction`. Resolve `hostname → account` (which configured account serves it) then docroot (config override → `~/.cpanel/userdata/<hostname>` DocumentRoot); `mkdir -p <docroot><path>`; additive `tar -cf - -C <sourceDir> . | ssh 'tar -xf - -C <dest>'` using the system key/user/port through `remote.ts`; return `{ success, filesUploaded }`.
- [x] 3.6 Authoritative post-publish check: GET `https://<hostname><path>/` (a file just written) and assert 200; throw on failure (public_web #328 pattern) so a wrong docroot / non-passthrough host fails loudly.
- [x] 3.7 Reject `path === '/'` in the publish function (defense-in-depth alongside the capability-level validation).
- [x] 3.7a When `spaFallback: true`, write a route-scoped `<docroot><path>/.htaccess` (RewriteBase `<path>/`, `!-f`/`!-d` → `<path>/index.html`) after the extract; idempotent; skip when false/omitted (real 404s preserved).
- [x] 3.8 Provider health_check hook: verify key-based SSH connects and the resolved docroot exists/writable for a configured hostname — PLUMBING only, not page content (content is the consumer's check).
- [x] 3.9 Unit tests (createMockRunner): hostname→account resolution, unknown-hostname throws `MissingProviderInputError`, docroot resolution, root-path rejection, tar/ssh command shape, authoritative check throws on mock 404, spaFallback writes the scoped `.htaccess` (and omitting it writes none); `bun test` green.
- [x] 3.10 `validate_manifest` clean; bump `manifest.yml#version`.

## 4. tango-nexus content module

- [x] 4.1 Change `on_install.ts` to `capabilities.external_web ?? capabilities.public_web`; add both to `optional`.
- [x] 4.2 Add a `route` config var (default `/`); pass it as `publishStaticSite({ path: route, ... })`.
- [x] 4.3 Feed `route` into the Astro build `base` so asset URLs are prefixed (build command / astro.config); document that a non-root route requires this.
- [x] 4.4 Remove the `dns_registrar` requirement from the manifest (unused; host owns DNS).
- [x] 4.5 Update `health_check.ts` to fetch `https://<domain><route>/` AND a referenced asset under `<route>/`, asserting 200 on both (catches base-path errors).
- [x] 4.6 Bump `manifest.yml#version`.

## 5. Docs and inventories

- [x] 5.1 Add `generic-cpanel-hosting-provider` to `apps/celilo/CELILO_CORE_MODULES.md` (provides `external_web`, systemless, off-fleet).
- [x] 5.2 Add the `external_web` capability + in-fleet-vs-off-fleet distinction to `apps/celilo/CELILO_SUBSYSTEMS.md`.
- [x] 5.3 Add `external_web` and "off-fleet (deploy target celilo does not govern)" to `GLOSSARY.md`.

## 6. cele2e off-fleet host + e2e test

- [x] 6.1 `packages/e2e/docker/Dockerfile.cpanel-host-sim`: reuse the target-machine base (Ubuntu + systemd + sshd + pebble-CA trust); add `apache2` + `mod_rewrite`; an unprivileged user with a known password (mimics `theglo18`); sshd on port 7822.
- [x] 6.2 Bake the fake off-fleet site: a docroot with the stock WordPress `.htaccess` (`RewriteCond %{REQUEST_FILENAME} !-f`/`!-d` → `RewriteRule . /cms.html [L]`) and a `cms.html` with a distinct "CMS" marker (PHP-free front-controller stand-in).
- [x] 6.3 Static TLS: generate a sim-CA + leaf for the sim domain at image build; configure Apache HTTPS with the leaf; add the sim-CA to mgmt's trust bundle (mirror the `pebble-ca.crt` COPY + `update-ca-certificates` in `Dockerfile.management`).
- [x] 6.4 Declare the host in `packages/e2e/src/docker-compose-generator.ts`: new `SIMULATOR_IPS.CPANEL_HOST` on `internet-external`, as a public peer of namecheap-dns/pebble.
- [x] 6.5 Public DNS: add a zone/A record in the namecheap-dns config resolving the sim domain to `SIMULATOR_IPS.CPANEL_HOST` (a genuine public endpoint, NOT the customer firewall).
- [x] 6.6 Tiny in-repo fixture content module (e.g. `modules/hello-external-web/`): 2-file static site (`index.html` + `app-<hash>.js`), `requires` external_web, publishes to a subfolder route; provider + consumer health_checks.
- [x] 6.7 e2e test (`modules/generic-cpanel-hosting-provider/e2e/` or the fixture's e2e), celilo-website-shaped: `net.publishModule()` provider + fixture → onboard provider with the sim host password → deploy → assert `GET https://<domain>/<route>/` (`--cacert`) returns the fixture marker AND `GET https://<domain>/other` returns the CMS marker AND the `.js` asset is `text/javascript`. If the fixture publishes with `spaFallback: true`, also assert `GET https://<domain>/<route>/deep/unknown` serves the fixture index (200), not the CMS 404 (the real-404-when-off case is covered by unit test 3.9).
- [x] 6.8 `cele2e build-infra` (new Dockerfile/config/generator) then `cele2e run <test>`; walk the SSH-egress → bootstrap key-install → publish → serve chain against the keep'd stack until green; keep per-test timeout ≤ 5 min.

## 7. Validation and release

- [x] 7.1 `bunx tsc --noEmit` and `bunx biome check` clean across the workspace.
- [x] 7.2 Run affected unit suites (`remote`, `external-web`, capability-loader, module tests); `bun test` for touched files green.
- [x] 7.3 Add a changeset for `@celilo/capabilities` + `@celilo/cli` (workspace pkgs); confirm module changes are manifest bumps, not changesets. Bump `@celilo/e2e` `package.json` by hand (it's in the changeset `ignore` list).
- [x] 7.4 Live smoke (optional, not the gate): onboard the provider against the real cPanel account, publish tango-nexus to `tangonexus.com/nexus`, curl the route + an asset, confirm 200 and correct MIME.
      Done 2026-07-31. `generic-cpanel-hosting-provider@0.1.0+9` and `tango-nexus@0.2.0+1` published;
      `external_web` VERIFIED on the fleet; the D3 password→key bootstrap worked first try against the
      real host ("key-based SSH verified — password discarded") and is idempotent on redeploy.
      Verified live: `/nexus/` 200, hashed JS `text/javascript`, `/nexus/favicon.svg` `image/svg+xml`,
      `/nexus/play/` 200, unknown `/nexus/*` a real 404, and `tangonexus.com/` still the untouched
      WordPress. Two caveats worth carrying forward: the real account has no `~/.cpanel/userdata/`, so
      `docroot_overrides` was required (D2's discovery does not work there), and the `add_account`
      interview was NOT exercised — the secrets were pre-seeded, so that path remains proven only
      against the simulator. Findings filed as #474 (harness fidelity), #475 (docroot discovery),
      #476 (stderr swallowed), #477 (bad remediation hint), #478 (shallow health checks).
