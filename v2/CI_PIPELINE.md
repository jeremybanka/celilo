# CI Pipeline — Forgejo on Celilo

## Status

**Draft.** 2026-05-17 (initial) / 2026-05-20 (merged in module-level
specifics that previously lived in `v2/FORGEJO.md` — single source
of truth from here forward). Survey-grade. We don't have CI yet;
the publish flow ([[v2/PUBLILO_CLI.md]] Phase 5) keeps asking "and
on CI you'd do…" — so let's pin down the CI architecture before
that "someday" lands. Decisions here are tentative; the doc
captures the intended shape so subsequent design docs can reference
it without inventing the answer themselves.

**Update 2026-06-14.** Phase 1 (server) is shipped, and the public,
history-scrubbed `infra` repo now self-hosts on this forge
(`celilo/celilo`, AGPL) — Phase 3's repo-migration *push* is done; only
`.forgejo/workflows/*` remain (they need the runner). The Phase 2
**runner** now has its own focused design — [[v2/FORGEJO_RUNNER.md]] —
which expands the thin sketch in this doc's Implementation Plan and
pins down the `source_forge` capability (the open question in the manifest
sketch's `provides:` block).

## Context

Today the celilo repo has no CI. Every test, every build, every
publish runs on the operator's laptop (`turnip`). That worked for
Phase 0 but doesn't scale:

- **Publish verification gaps.** [[v2/PUBLILO_CLI.md]] Phase 5
  added verdaccio-backed integration tests, but they only run when
  the operator remembers. The spec calls for "a CI step that does
  `cd /tmp && bun add -g @celilo/cli@<just-published> && celilo
  publish --dry-run` — exercises the consumer-side detection logic
  from §7" which simply hasn't existed because there's nowhere to
  put it.
- **Module-fixture drift.** Once
  [[v2/MODULES_SHIP_E2E_FIXTURES.md]] Phase 2 lands and modules
  ship their own e2e fixtures, fixture-build needs to run per
  module publish — i.e. when the operator commits a change to
  `modules/celilo-website/`, something needs to bake the
  corresponding image and push it to the celilo registry. That
  "something" is CI.
- **Build-bus needs publish events from somewhere.**
  [[v2/BUILD_BUS.md]] is about distributing publish events across
  machines so downstream consumers auto-test. The events have to
  ORIGINATE somewhere; CI is the natural emitter (every publish
  goes through CI → CI emits the event → subscribers react).
- **Solo-operator CI is fine, but not on the laptop.** Running
  the full e2e suite + publish dry-runs locally is what makes
  iteration painful. Push to a CI host, get the result back.

## User's framing

On the CI initiative:

> [The CI pipeline] will come soon. […] We'll be deploying a
> forgejo instance and […] what that will look like when integrated
> with celilo.

On the forgejo module specifically:

> I would like to build a new forgejo module for hosting my git
> and my code repository. It should deploy to the app zone and
> depend on the public_web capability. […] I'd like forgejo to use
> authentik for auth if that's possible.

Forgejo (a Gitea fork, AGPLv3) is the chosen self-hosted git forge.
It supports Actions-style CI natively (forgejo runners, syntax
compatible with GitHub Actions). The plan is **forgejo deployed AS
a celilo module** — the same way every other piece of
infrastructure in this lab is deployed. CI infrastructure is itself
dogfooded celilo.

## Strategic Design Decisions

1. **Forgejo as a celilo module.** Lives at `modules/forgejo/`.
   Standard manifest, standard Ansible role, deploys to a Proxmox
   LXC like every other module. Sits in the **app zone** via the
   [[CLAUDE.md "Universal Infrastructure Abstraction"]] (container-
   service-first, machine-pool fallback). Resource sizing details
   below in "Forgejo server — module design."

2. **Forgejo Actions for the runner surface.** Uses the same
   `.forgejo/workflows/*.yml` (or `.github/workflows/*.yml` —
   Forgejo accepts both) syntax. Workflows live alongside the code
   they test. No external CI vendor.

3. **Self-hosted runners.** Forgejo runners are Go binaries that
   pull jobs from the forgejo server. They can run anywhere:
   - On the same VM as forgejo (smallest footprint, simplest).
   - On a dedicated "builder" machine in the lab.
   - In ephemeral LXCs spun up per-job (more isolation, more cost).

   Initial path: single static runner co-located with forgejo;
   ephemeral runners are a follow-up if isolation matters.

4. **CI publishes go through the same `celilo publish` flow we
   just built.** No bespoke release pipeline. The CI workflow is
   basically `bun install && bun run publish -y` (or specifically
   `--alpha` for PR-branch builds), with credentials provided via
   forgejo secrets. The verdaccio integration tests we added in
   [[v2/PUBLILO_CLI.md]] Phase 5 run as part of pre-merge CI.

5. **Publish events emit to [[v2/BUILD_BUS.md]] from CI.** When
   `celilo publish` finishes inside a forgejo workflow, it emits
   `publish.npm.<dist-tag>.@celilo/<pkg>@<version>` events to the
   build bus. Downstream consumers (other repos, the
   [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] beta-promotion flow) react
   asynchronously. CI is the emitter; consumers can be anywhere.

6. **Forgejo's own data lives on celilo backup storage.** Its
   sqlite + git data dirs are owned by the module's manifest and
   roll into the general backup infra ([[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]]).
   No special CI-data lifecycle to design.

7. **Public web + SSH exposure via celilo capabilities.** (Revised
   from a prior "no public exposure initially" stance.) Operator
   explicitly wants `git@forgejo.<lab-domain>` to be a real address.
   Wiring: `public_web` capability for HTTPS (Caddy terminates
   TLS), `firewall.exposeService` for SSH on port 2222. Auth is
   gatekept by Authentik OIDC, not by network isolation. Full
   rationale + wire-up in "Forgejo server — module design"
   Decision 2 below.

8. **Mirroring strategy.** TBD. Open question whether the
   authoritative copy lives on forgejo (and mirrors to GitHub as
   read-only) or on GitHub (and forgejo is a hot-cache CI runner).
   Probably forgejo-authoritative once the migration is real;
   GitHub mirror for discoverability + open-source social proof.
   The choice doesn't affect CI architecture; it affects "where do
   PRs originate."

## Forgejo server — module design

This section covers the **server**. The forgejo-actions **runner**
is a separate module (Phase 2 of the implementation plan); brief
shape notes appear under "Non-goals (v1)" at the bottom.

### 1. App zone, LXC on Proxmox, container-service-first

Matches the app-zone module pattern already used by `authentik`,
`celilo-registry`, `homebridge`. Manifest declares `zone: app`;
infrastructure selection follows the universal abstraction in
[[CLAUDE.md "Universal Infrastructure Abstraction"]]:
container-service-first (creates a new LXC), machine-pool fallback
(uses an existing VPS/Pi if zone has one).

Resource sizing: **4 GiB RAM, 2 vCPU, 40 GiB disk** for a
homelab-scale forge + sqlite repo. Big git repos will warrant a
beefier LXC; defer until we see actual usage.

### 2. Public web exposure via public_web v3.0.0

The original strategic position was "internal-only for the still-
figuring-this-out period." The user revised that: public exposure
is in scope. Rationale:

- **Mirroring requires public reach.** Once GitHub mirror sync
  exists (Phase 6 below), the forge needs outbound to GitHub
  regardless. Inbound exposure is a small additional concession.
- **Authentik already fronts auth.** With Authentik OIDC, the
  attack surface on the web side is "whoever Authentik lets in" —
  not "whoever can reach the URL." Brute-forcing the login is
  Authentik's problem, and Authentik already handles it (rate
  limits, MFA, password policy).
- **Forgejo's web side is mature.** Gitea has been public-internet-
  facing on tens of thousands of installs for years. Forgejo
  inherits that hardening.
- **SSH still needs explicit exposure** (see Decision 4). The
  public_web piece is just the HTTPS side.

Wire-up: the on_install hook calls
`capabilities.public_web.register_route({ type: 'reverse_proxy',
path: '/', targetHost: target_ip, targetPort: 3000, hostname:
<forgejo_fqdn> })` — same pattern as
`modules/authentik/scripts/setup-admin.ts:195-203` and
`modules/celilo-registry/scripts/setup.ts:36-41`.

### 3. Forgejo binds to its container IP on port 3000 (no TLS on Forgejo itself)

Forgejo serves plain HTTP on its container; Caddy terminates TLS
and reverse-proxies. Standard pattern in this lab — keeps cert
lifecycle in one place (Caddy + ACME via dns_external) and lets
Forgejo treat itself as a trusting localhost service.

`app.ini` `[server]` block:
```ini
PROTOCOL       = http
DOMAIN         = forgejo.<lab-domain>
ROOT_URL       = https://forgejo.<lab-domain>/
HTTP_PORT      = 3000
SSH_DOMAIN     = forgejo.<lab-domain>
SSH_PORT       = 2222           ; matches firewall.exposeService below
DISABLE_SSH    = false
START_SSH_SERVER = true         ; Forgejo's built-in SSH; no host sshd shared
```

`ROOT_URL` MUST match what users see in browsers (the public
hostname) so generated clone URLs and OAuth redirect URIs come out
right. Forgejo's built-in SSH server (`START_SSH_SERVER = true`)
runs as the `forgejo` system user on port 2222 — avoids any
contention with the LXC's host sshd on port 22.

### 4. SSH via firewall.exposeService on port 2222

Git over SSH is essential for the "hosting my code" use case.
The on_install hook calls `capabilities.firewall.exposeService({
external_port: 2222, internal_host: target_ip, internal_port: 2222,
protocol: 'tcp' })` to DNAT public 2222 → forgejo container 2222.

Why 2222: avoids conflicting with management SSH on the standard
port and avoids the script-kiddie 22 scan floor. Users clone with:
```
git clone ssh://git@forgejo.<lab-domain>:2222/<org>/<repo>.git
```

(Forgejo can be configured to display this format in its UI via
`[server] SSH_PORT = 2222`.)

### 5. Authentik OIDC, confidential client

Forgejo has first-class OIDC support via its built-in OAuth2 auth
source. No custom code — Forgejo handles the auth code exchange,
token validation, and session establishment itself. The module
just has to provision the client in Authentik and configure the
auth source in Forgejo.

**Client type: confidential** (NOT public/PKCE). Forgejo runs
server-side and stores its `client_secret` in `app.ini`. PKCE-style
public clients are for SPAs that can't keep a secret (which is how
[[lunacycle/celilo/scripts/setup-web.ts:132-138]] uses it). Forgejo
is the opposite case.

**Wire-up (on_install hook):**
```typescript
const oidc = await capabilities.idp.create_oidc_client({
  client_name: 'forgejo',
  redirect_uris: [`https://${forgejoFqdn}/user/oauth2/authentik/callback`],
  client_type: 'confidential',
  groups: ['forgejo-admins', 'forgejo-users'],
  scopes: ['openid', 'email', 'profile', 'groups'],
});
// oidc.client_id, oidc.client_secret, idp.data.auth_url available
```

Then, inside the LXC, configure the Forgejo auth source via its
admin CLI (Forgejo provides `forgejo admin auth add-oauth` —
idempotent via `update-oauth` once the source exists; the hook
checks `forgejo admin auth list` first):
```
forgejo admin auth add-oauth \
  --name authentik \
  --provider openidConnect \
  --key      <client_id> \
  --secret   <client_secret> \
  --auto-discover-url https://auth.<domain>/application/o/forgejo/.well-known/openid-configuration \
  --scopes "openid email profile groups" \
  --group-claim-name groups \
  --admin-group forgejo-admins \
  --skip-local-2fa
```

This runs as a `become: yes; become_user: forgejo` Ansible task,
NOT in the hook script — keeps Forgejo CLI invocations inside the
container where `app.ini` lives. The hook fetches the client
credentials, writes them to a vault file, and the ansible task
consumes them.

<!--COMMENT
How do we run ansible code on a remote server from an `on_install` hook?
-->

**Why not the API?** Forgejo's REST API for auth sources
(`/api/v1/admin/sources`) is OK but the CLI is the documented
happy path and is what the upstream docs use. CLI is fine.

<!--COMMENT
Seems good, but wondering how we do this.
-->

### 6. Group → admin mapping

Authentik groups → Forgejo orgs/teams is a deep topic. For v1:

- `forgejo-admins` group in Authentik → Forgejo admin (via the
  `--admin-group` flag above).
- `forgejo-users` group → regular login. No team mapping yet.
- Team/org mapping (`--group-team-map`) deferred to a follow-up
  once the operator has actual teams to map. The capability call
  pre-creates both groups so the Authentik UI shows them ready.

<!--COMMENT
I would like to ensure that we at least create a smoketest user in authentik that has the proper credentials. The password for this user should be stored as a secret and we should ask the user for this password on setup.
-->

<!--COMMENT
We will need to have thorough e2e test, and that's another reason to provision a smoke-test user.
-->

### 7. SQLite, not Postgres

Decision: SQLite at `/var/lib/forgejo/data/forgejo.db`. Reasons:

- Solo-operator forge. SQLite handles single-digit concurrent
  pushes fine.
- One fewer service to deploy, back up, and monitor.
- Forgejo's own migration tool (`forgejo dump` / `forgejo
  restore`) handles SQLite natively.
- If we ever need Postgres, Forgejo ships a `forgejo migrate-storage`
  / dump-restore path; not a one-way door.

### 8. Idempotency on re-deploy

Three concerns:

1. **OIDC client.** `idp.create_oidc_client` is idempotent on
   `client_name` (see `modules/authentik/scripts/idp-functions.ts:
   119-221` — it patches an existing provider rather than failing).
   Re-running is safe; redirect URI changes propagate.
2. **Forgejo auth source.** The CLI install-step checks `forgejo
   admin auth list` first; if a source named `authentik` exists, it
   runs `update-oauth` instead of `add-oauth`. If `client_secret`
   rotated upstream (Authentik regenerated it), the update path
   syncs it.
3. **app.ini.** Ansible task uses `creates:` on first deploy to
   write the initial file, then uses `ini_file` module for in-place
   edits — matches the homebridge `config.json` pattern at
   `modules/homebridge/.../tasks/main.yml.tpl:116-125`.

### 9. Bootstrap admin user

Forgejo's first-run web wizard wants to create an admin
interactively. We side-step it with `forgejo admin user create
--admin` during initial deploy, then immediately disable
self-signup (`[service] DISABLE_REGISTRATION = true`). After SSO is
wired, login via Authentik creates the operator's "real" account
and the bootstrap admin can be demoted or kept as a break-glass.

<!--COMMENT
great. not sure how smoketest-user is part of this conversation?
-->

Bootstrap admin password is read from celilo's secret store as
`bootstrap_admin_password` (manifest `secrets:` section), so it's
encrypted at rest and rotatable.

<!--COMMENT
good
-->

### 10. Backup hook spec, impl deferred

Forgejo ships `forgejo dump` which produces a `.zip` with sqlite,
git repos, attachments, and lfs. The manifest declares a
`backup` hook pointing at `scripts/backup.ts`; implementation
deferred to a follow-up because the general backup capability
shape is still settling ([[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]]
covers the framework changes — encryption-by-default, in-flight
refusal, `cross_module_read` capability). The forgejo backup hook
follows the same shape as every other module's backup hook once
that framework lands. For v1 the operator can `forgejo dump`
manually if needed.


## Forgejo server — module shape

### Directory layout

```
modules/forgejo/
├── manifest.yml                        # capabilities, variables, hooks
├── schema/
│   ├── user_config.json                # user-input schema (forgejo_fqdn, admin_email, ...)
│   └── secrets.json                    # bootstrap_admin_password
├── terraform/
│   ├── main.tf.tpl                     # proxmox_lxc resource
│   └── variables.tf.tpl
├── ansible/
│   ├── playbook.yml.tpl
│   └── roles/forgejo/
│       ├── tasks/main.yml.tpl          # install, app.ini, systemd, admin user, oauth source
│       ├── templates/
│       │   ├── app.ini.j2              # Forgejo config
│       │   └── forgejo.service.j2      # systemd unit
│       └── handlers/main.yml.tpl       # restart forgejo
├── scripts/
│   ├── setup.ts                        # on_install: OIDC client + public_web + firewall.expose
│   ├── teardown.ts                     # on_uninstall: revoke OIDC, unregister routes
│   └── health-check.ts                 # /api/v1/version + /healthz
└── e2e/
    └── deploy.test.ts                  # see "E2E Test Plan" below
```

### manifest.yml (sketch)

```yaml
id: forgejo
version: 0.1.0
description: Forgejo self-hosted git forge with Authentik SSO.

requires:
  capabilities:
    - name: public_web
      version: ^3.0.0
    - name: idp
      version: ^1.1.0
    - name: firewall
      version: ^1.0.0
    - name: dns_registrar
      version: ^4.0.0
  machine:
    cpu: 2
    memory: 4096
    disk: 40
    storage: local-lvm
    zone: app

provides:
  capabilities: []         # v1: forgejo is a leaf consumer.
                           # v2 may provide a `source_forge` capability so
                           # the runner module declares it as a dep.

variables:
  declares:
    - name: target_node
      source: infrastructure
      derive_from: $infrastructure:target_node
    - name: lxc_template
      source: infrastructure
      derive_from: $infrastructure:lxc_template
    - name: vmid
      source: infrastructure
      derive_from: $infrastructure:vmid
    - name: target_ip
      source: infrastructure
      derive_from: $infrastructure:target_ip
    - name: forgejo_fqdn
      source: user
      required: true
      pattern: '^[a-z0-9]+(\.[a-z0-9-]+)+$'
      description: Public hostname, e.g. forgejo.lab.example.com
    - name: admin_email
      source: user
      required: true
      description: Email for the bootstrap admin user.
    - name: ssh_external_port
      source: user
      default: 2222
      description: External port for git-over-SSH (NAT'd to container :2222).

secrets:
  - name: bootstrap_admin_password
    required: true
    description: Password for the bootstrap `forgejo-admin` account (kept as break-glass after SSO).

hooks:
  on_install:
    script: scripts/setup.ts
    timeout: 180000
  on_uninstall:
    script: scripts/teardown.ts
    timeout: 60000
  health_check:
    script: scripts/health-check.ts
    timeout: 15000
  backup:
    script: scripts/backup.ts       # stub for v1
    timeout: 300000
```

### setup.ts (the on_install hook, sketch)

```typescript
import type { HookContext } from '@celilo/capabilities';

export async function forgejoSetup(ctx: HookContext): Promise<void> {
  const { config, capabilities, logger } = ctx;
  const targetIp = String(config.target_ip).split('/')[0];
  const fqdn     = config.forgejo_fqdn;

  // 1. Provision the OIDC client in Authentik.
  const oidc = await capabilities.idp.create_oidc_client({
    client_name: 'forgejo',
    redirect_uris: [`https://${fqdn}/user/oauth2/authentik/callback`],
    client_type: 'confidential',
    groups: ['forgejo-admins', 'forgejo-users'],
    scopes: ['openid', 'email', 'profile', 'groups'],
  });

  // 2. Hand credentials to Ansible via hook output (celilo stores it
  //    in the encrypted vault for the next ansible run).
  ctx.setOutput('oidc_client_id', oidc.client_id);
  ctx.setOutput('oidc_client_secret', oidc.client_secret);
  ctx.setOutput('idp_auth_url', capabilities.idp.data.auth_url);

<!--COMMENT
For the next ansible run? what is the "next" ansible run?
-->

  // 3. Reverse-proxy HTTPS through Caddy.
  await capabilities.public_web.register_route({
    type: 'reverse_proxy',
    path: '/',
    targetHost: targetIp,
    targetPort: 3000,
    hostname: fqdn,
    websocket: true,           // forgejo uses websockets for live UI updates
  });

  // 4. Expose SSH for git clone/push.
  await capabilities.firewall.exposeService({
    external_port: config.ssh_external_port,
    internal_host: targetIp,
    internal_port: 2222,
    protocol: 'tcp',
  });

<!--COMMENT
I don't love the fact that external internet machines can access the forgejo machine directly without going through a proxy on the dmz. It breaks the rule that app machines have no direct access to the internet. Can we discuss this? Is there anything we can do about this?
-->

  // 5. DNS — public_web already covers the HTTPS A-record via Caddy;
  //    no separate dns_registrar call needed unless the SSH endpoint
  //    uses a different hostname (it doesn't here).

  logger.success(`Forgejo provisioned at https://${fqdn} (SSH :${config.ssh_external_port}).`);
}
```

The Ansible role then reads `oidc_client_id`, `oidc_client_secret`,
`idp_auth_url` from its host_vars (celilo injects them from the
hook output before the ansible run) and templates them into
`app.ini` plus the `forgejo admin auth add-oauth` invocation.

## E2E Test Plan

Single test file at `modules/forgejo/e2e/deploy.test.ts`, modeled on
[[lunacycle/e2e/tests/deploy.test.ts]] (the closest analog — also
deploys a webapp behind Caddy with Authentik SSO and verifies the
end-to-end flow).

<!--COMMENT
Including logging in via oidc. I suppose we may not need the smoketest user if we're keeping the admin account for breakglass access?
-->

### Stages

| # | Stage | Timeout | Purpose |
|---|---|---|---|
| 1 | Prerequisites | 600s | Boot network; deploy namecheap → iptables → caddy; reach TLS-ready state. |
| 2 | Authentik deploy | 7200s | Same as lunacycle test — slow because Authentik runs migrations on first boot. |
| 3 | Forgejo deploy | 600s | `celilo module deploy forgejo`. Asserts the systemd unit is active and `/api/v1/version` returns 200 (curl from `management` container via `net.exec`). |
| 4 | OIDC client verification | 60s | `curl` Authentik's `/api/v3/providers/oauth2/?name=forgejo` from `management` using the bootstrap token; assert one result, with the right redirect URI. |
| 5 | Forgejo auth source registered | 30s | `forgejo admin auth list` inside the LXC — assert an "authentik" source of type `oauth2` exists. |
| 6 | Public HTTPS reachable | 60s | `curl -sk https://forgejo.<test-domain>/` from `management` — assert 200 and HTML contains `Forgejo`. |
| 7 | OIDC login flow (browser) | 300s | Playwright via SOCKS5 proxy: navigate to `/user/login`, click "Sign in with Authentik", complete Authentik password flow with the bootstrap user, land back in Forgejo's dashboard. Assert username appears in nav. |
| 8 | Git over SSH smoke | 120s | From `management`: generate SSH key, register it via Forgejo API (using token), `git init` a scratch repo, push to `ssh://git@forgejo.<test-domain>:2222/<user>/scratch.git`, then clone into a different temp dir and `diff` the trees. |
| 9 | Uninstall cleanly | 120s | `celilo module remove forgejo`. Assert: Caddy route gone, firewall mapping gone, OIDC provider deleted in Authentik (or marked inactive — depends on `idp.revoke_oidc_client` semantics). |

Stages 4-9 use the same gating pattern as
[[lunacycle/e2e/tests/deploy.test.ts:32-36]]: a `requireStage()`
helper that throws "Skipped: <stage> failed" if any prior stage set
`stageError`. Prevents cascading useless failures.

### Reach pattern

All HTTP/SSH/Forgejo CLI assertions run from the `management`
container via `net.exec(...)` — matches what
`lunacycle/e2e/tests/deploy.test.ts:275-282` does. Browser-driven
stage 7 uses `net.browser({ vantage: 'isp-external', chromium })`
to exercise the public-internet path.

The Pebble (test ACME) CA cert is already mounted into `management`
by the framework, so `curl -sk` is only the conservative belt-and-
suspenders flag — TLS validation works without `-k` too.

### Reuse mode

Same `CELILO_E2E_REUSE=1` pattern lunacycle uses
([[lunacycle/e2e/tests/deploy.test.ts:56-60]]): if set, the test
reconnects to an existing network instead of booting one. Critical
for iteration — Authentik's first-boot migrations are slow enough
that re-running from scratch every time would be punishing.

### Operator invocation

Per [[infra/docs/RUNNING_CELE2E_TESTS.md]]:
```
./scripts/cele2e-run.sh forgejo-deploy [--keep] [--reuse]
```
Wrapper script detaches cele2e from the Claude harness to avoid the
OOM bug documented in CLAUDE.md.

### Pre-flight build-infra

Per the CLAUDE.md rule, before suggesting `cele2e run forgejo-deploy`,
state explicitly whether `cele2e build-infra` is needed. The
forgejo module adds new files under `modules/forgejo/` but does NOT
modify anything under `packages/e2e/docker/`, `packages/e2e/config/`,
or `packages/e2e/simulators/`. So: **no rebuild needed** for
forgejo-module-internal changes. Caveat: when v2 of this design
adds a forgejo-specific simulator (for testing federation or
mirror sync without going to real Forgejo), that changes.

## Implementation Plan

The CI initiative breaks into six numbered phases. Phase 1 is the
forgejo server itself and has six sub-phases of its own (deployment
is the bulk of the work); Phases 2–6 layer the runner, repo
migration, publish workflow, build-bus emission, and optional
GitHub mirror on top.

### Phase 1 — Forgejo server module

Six sub-phases, each independently testable.

**1.1 — Module scaffold.**
- `modules/forgejo/manifest.yml`, `schema/`, `terraform/`,
  `ansible/` skeletons.
- Ansible role installs Forgejo from the upstream release tarball
  (matches the `forgejo` system user + systemd pattern of
  upstream's binary install docs).
- Deploy without SSO or public_web: bare Forgejo on its container
  IP, port 3000, accessible only from inside the LAN.
- Verify: `curl http://<target_ip>:3000/` returns the install
  wizard HTML.

**1.2 — public_web wiring + DNS.**
- Add the `public_web` capability requirement to the manifest.
- `setup.ts` hook calls `register_route`.
- Set `ROOT_URL = https://<fqdn>/` in `app.ini`.
- Verify: browse to `https://forgejo.<lab-domain>/` and see the
  install wizard with the right URLs.

**1.3 — Bootstrap admin + disable signup.**
- `forgejo admin user create --admin` task with password from
  the secret store.
- `[service] DISABLE_REGISTRATION = true`.
- Verify: log in as bootstrap admin via local password, create a
  test repo via the UI, push to it from `management` over HTTPS
  (still no SSH yet).

**1.4 — Authentik OIDC.**
- Add `idp` capability requirement.
- `setup.ts` calls `create_oidc_client`.
- Ansible task: `forgejo admin auth add-oauth` with the issued
  credentials. Add `[oauth2_client] ENABLE_AUTO_REGISTRATION = true`
  and `[openid] ENABLE_OPENID_SIGNIN = false; ENABLE_OPENID_SIGNUP
  = false` (we use OIDC, not legacy OpenID).
- Verify: log out of bootstrap admin, click "Sign in with
  Authentik", complete Authentik flow, land in Forgejo as a new
  user mapped from the Authentik groups.

**1.5 — SSH via firewall.exposeService.**
- Add `firewall` capability requirement (already in manifest; this
  sub-phase activates the SSH branch of the setup hook).
- `app.ini` `[server] SSH_PORT = 2222`, `START_SSH_SERVER = true`.
- Verify: from `management`, `ssh -p 2222 -T git@forgejo.<lab-
  domain>` returns the Forgejo SSH banner.

**1.6 — E2E test.**
- `modules/forgejo/e2e/deploy.test.ts` with stages 1–9 above.
- Run once locally with `./scripts/cele2e-run.sh forgejo-deploy`,
  iterate with `--reuse` until green.
- CI hookup deferred to Phase 2 (chicken-and-egg: forgejo IS the
  CI; first runs are manual on `turnip`).

Estimated effort: ~1 day each for 1.1–1.2, half a day for 1.3,
~1 day for 1.4, half a day for 1.5, ~1 day for 1.6. **~4 working
days total for Phase 1.**

### Phase 2 — Self-hosted runner — **SHIPPED (2026-06-14)**

**Shipped per [[v2/FORGEJO_RUNNER.md]] Phases A+B** — the `source_forge`
capability (5528baa) + `modules/forgejo-runner` light module (259a513),
cele2e-green (deploys, SSH-registers against the real forge, runs as a
daemon). Host-mode execution (so the e2e sim needs no nested Docker); the
Docker `builder` profile is a deferred fast-follow. Original plan summary:

- Add `modules/forgejo-runner/manifest.yml` (separate module from
  the server). Likely declares a `source_forge` capability dep —
  meaning Phase 1's forgejo module starts providing `source_forge` at
  this point.
- Runner registers with forgejo using a registration token issued
  by the server, supplied via the secret store.
- Co-located with forgejo for v1; ephemeral-per-job runners are a
  follow-up.
- Verify: a hello-world `.forgejo/workflows/test.yml` runs
  end-to-end.

### Phase 3 — Repo migration

- **Push DONE (2026-06-14):** the public, history-scrubbed `infra` repo
  now lives on forgejo at `celilo/celilo` (AGPL, 838 commits); the real
  home-lab config moved to a private `forgejo-admin/infra-private`.
  Decision 8 resolved → **forgejo-authoritative**; the private GitHub
  repo stays as the full-history archive and can become a read-only
  mirror (Phase 6).
- Remaining: add `.forgejo/workflows/test.yml` for the existing
  `bun test` + `bun run test:integration` flow (needs the Phase 2 runner).

### Phase 4 — Publish workflow

- Add `.forgejo/workflows/publish.yml`. Triggers: tag push, manual
  dispatch, possibly main-branch merge.
- Credentials: npm-publish token + celilo-registry token as
  forgejo secrets.
- Runs `bun run publish` (or `bun run publish --alpha` for PR
  builds) inside the workflow.

### Phase 5 — Build-bus emission

- After [[v2/BUILD_BUS.md]] lands, the publish workflow's final
  step emits the publish event to the bus. Downstream subscribers
  pick it up.

### Phase 6 — Public mirror (if/when)

- Read-only mirror of `infra` to GitHub for discoverability.
- One-way sync via a forgejo workflow on push to main.

Estimated total effort: ~4 days Phase 1, ~1 day Phase 2, ~half a
day Phase 3, ~1 day Phase 4, half a day Phase 5, trivial Phase 6.
**~7 working days end-to-end.**

## Non-goals (v1)

- **Ephemeral per-job runners.** Phase 2 starts with a single
  static runner co-located with the server. Per-job LXCs are a
  follow-up if isolation matters.
- **GitHub mirror.** Phase 6; optional and trivial when needed.
- **Forgejo federation / ForgeFed.** Forgejo's federation is
  alpha; not worth integrating yet.
- **LFS, packages.** Forgejo supports both; defer until the
  operator has a use case.
- **Team/org → Authentik group mapping.** v1 covers admin-vs-user
  only (see server-design Decision 6); finer-grained mapping is a
  follow-up.
- **Custom forgejo backup hook implementation.** Stub script for
  v1 (server-design Decision 10); full implementation lands when
  [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]]'s framework changes
  (encryption-by-default, in-flight refusal,
  `cross_module_read`) are in place. Until then, operator runs
  `forgejo dump` manually if needed.

## Integration with existing v2 work

The CI pipeline is the operational substrate that several other
v2 specs assume exists:

- **[[v2/PUBLILO_CLI.md]] Phase 5 (test surface)** — "CI step:
  fresh-dir consumer test" was deferred until CI existed. Once
  forgejo is up, this is a 20-line workflow file.
- **[[v2/BUILD_BUS.md]]** — the build bus needs publish events;
  CI is where they originate. The CI workflow's final step is
  `celilo publish` which already knows how to emit events (once
  build-bus lands the emission code).
- **[[v2/MODULES_SHIP_E2E_FIXTURES.md]]** — module changes
  trigger fixture rebuilds. The trigger is a forgejo workflow
  watching `modules/<name>/**` paths.
- **[[v2/MANAGEMENT_AS_NETAPP.md]]** — celilo-mgmt becoming a
  celilo module unblocks a path where forgejo runs alongside
  celilo-mgmt on the same machine (or on its own, but co-located
  with the management plane it tests).
- **[[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]]** — beta-promotion
  needs a place for downstream consumers to PATCH `verify.passed`
  signals. CI workflows in downstream repos (lunacycle, anyone
  else consuming celilo) are the natural emitter of those
  signals.

## Open Questions

- **Where does the forgejo VM live?** DMZ-app machine, the same
  Proxmox host as celilo-mgmt, or somewhere new? Probably DMZ-app
  for first cut.
- **Resource sizing escalation.** A small forgejo + one runner fits
  in 4GB / 2 vCPUs comfortably (matches server-design Decision 1).
  Big test runs (full e2e suite, docker builds) might warrant a
  beefier builder LXC; defer until we see actual usage.
- **Forgejo secrets storage.** Encrypted-at-rest in forgejo's
  sqlite. The publish token lives there. Question: does the
  operator want it MIRRORED into celilo's secret store (so the
  secret has a single source of truth) or independently managed?
  Probably independent for v1 — celilo manages application
  secrets; CI tokens live in CI.
- **GitHub mirror direction.** Forgejo-authoritative + GitHub
  mirror, or GitHub-authoritative + forgejo CI? See strategic
  Decision 8. The former lets us drop the GitHub dependency
  entirely; the latter keeps the social-proof URL stable.
- **Public PRs.** With the revised public-exposure decision
  (strategic §7) external collaborators COULD open PRs, gatekept
  by Authentik signup policy. Operator's call whether to
  encourage that or keep the forge effectively private.
- **Forgejo version pin.** Track `latest`? Pin to a stable release
  tag? The ansible role should accept a `forgejo_version`
  variable; default to the latest stable Forgejo release at the
  time of writing. The operator updates the default in the module
  source when a new Forgejo release is verified locally.
- **Auto-registration on first SSO login.** `ENABLE_AUTO_REGISTRATION
  = true` lets new Authentik-authed users create their Forgejo
  account on first login. Acceptable for a homelab (Authentik
  gatekeeps); revisit if the forge ever opens to external
  collaborators.
- **Webhook delivery from Forgejo back into the lab.** For
  [[v2/BUILD_BUS.md]], Forgejo emitting `repo.push` events into
  the bus would be useful. Forgejo supports outbound webhooks
  natively. Not blocking for v1, but worth a sketch in the
  build-bus design.
- **Forgejo-as-capability-provider.** Should the server module
  eventually `provides: source_forge`? Probably yes once the runner
  module needs to declare a dependency (Phase 2). Defer the
  capability shape until the runner is being designed.

## Critical Files (eventual)

**New (forgejo server, Phase 1):**
- `modules/forgejo/manifest.yml`
- `modules/forgejo/schema/user_config.json`
- `modules/forgejo/schema/secrets.json`
- `modules/forgejo/terraform/main.tf.tpl`
- `modules/forgejo/terraform/variables.tf.tpl`
- `modules/forgejo/ansible/playbook.yml.tpl`
- `modules/forgejo/ansible/roles/forgejo/tasks/main.yml.tpl`
- `modules/forgejo/ansible/roles/forgejo/templates/app.ini.j2`
- `modules/forgejo/ansible/roles/forgejo/templates/forgejo.service.j2`
- `modules/forgejo/ansible/roles/forgejo/handlers/main.yml.tpl`
- `modules/forgejo/scripts/setup.ts`
- `modules/forgejo/scripts/teardown.ts`
- `modules/forgejo/scripts/health-check.ts`
- `modules/forgejo/e2e/deploy.test.ts`

**New (runner + workflows, Phases 2–6):**
- `modules/forgejo-runner/` — runner module.
- `.forgejo/workflows/test.yml` — pre-merge tests.
- `.forgejo/workflows/publish.yml` — publish flow.

**Reference (existing patterns to follow):**
- `modules/authentik/manifest.yml` — app-zone module with both
  `requires.public_web` and `provides.idp`; closest precedent.
- `modules/authentik/scripts/setup-admin.ts:195-203` — calling
  `public_web.register_route` from a hook.
- `modules/authentik/scripts/idp-functions.ts:28-370` — the idp
  capability implementation we're consuming.
- `modules/celilo-registry/manifest.yml` and `scripts/setup.ts:1-57`
  — minimal reverse-proxy-only consumer of public_web.
- `modules/homebridge/ansible/roles/homebridge/tasks/main.yml.tpl:
  116-125` — `creates:` pattern for one-time config bootstrap.
- `lunacycle/celilo/scripts/setup-web.ts:132-178` — production
  example of `create_oidc_client` + `create_user` from a hook
  (PKCE/public-client variant; ours is confidential).
- `lunacycle/AUTHENTIK_CONDUCTOR_INTEGRATION.md` — phased rollout
  template for OIDC integrations.
- `lunacycle/e2e/tests/deploy.test.ts` — staged e2e test with
  Authentik + Caddy + browser flow; structural template for
  `forgejo/e2e/deploy.test.ts`.

**Modified:**
- `v2/PUBLILO_CLI.md`'s "CI consumer-side test" item — finally
  achievable once Phase 4 lands.
- `v2/V2_ROADMAP.md` — add a CI/forgejo line.

## Related

- [[v2/PUBLILO_CLI.md]] — `celilo publish` is the thing CI
  invokes. The verdaccio integration tests added in that doc's
  Phase 5 are what the pre-merge CI step runs.
- [[v2/BUILD_BUS.md]] — CI is the natural source of publish
  events; build-bus is what distributes them.
- [[v2/MODULES_SHIP_E2E_FIXTURES.md]] — module-fixture rebuilds
  are CI-triggered.
- [[v2/MANAGEMENT_AS_NETAPP.md]] — adjacent operational concern;
  the management plane becoming a module overlaps with where CI
  itself ends up running.
- [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] — the backup-framework
  upgrades that the forgejo backup hook (and every other module's
  backup hook) will sit on top of.
- [[v2/FIRST_PUBLILO_ALPHA_TAGGING.md]] — beta-promotion needs CI
  workflows in downstream repos to PATCH `verify.passed` signals.
- [[v2/V2_ROADMAP.md]] — needs this entry added the next time
  the roadmap doc is refreshed.
