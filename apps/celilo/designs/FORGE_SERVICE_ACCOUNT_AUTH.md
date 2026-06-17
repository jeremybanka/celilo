# Forge Service-Account Authentication (ISS-0123)

## Context

celilo authenticates to the Forgejo API as the human **break-glass admin**
(`forgejo-admin`) using HTTP Basic auth with the auto-generated
`bootstrap_admin_password`. The operator had used the *same email/account* for
`forgejo-admin` and their personal login, then rotated the password — and
celilo's stored `bootstrap_admin_password` went stale. `git_forge.issue_runner_token`
began returning **401 "user's password is invalid [forgejo-admin]"**, so
forgejo-runner could no longer register a runner.

Two root problems: (1) celilo's identity **is** the operator's identity, and
(2) celilo holds a **password** rather than a scoped token. A system component
must authenticate as *itself*, with a credential that does not move when a human
rotates theirs.

<!-- Reviewer: does anything OTHER than the runner need forge API access in the
     near term (issue/PR automation, build-bus webhooks)? That widens the scope set. -->

## Current state (as built)

- **`modules/forgejo/scripts/git-forge-functions.ts`** — the `git_forge`
  capability. Builds `Authorization: Basic base64(admin_username:bootstrap_admin_password)`
  (line 46) and calls exactly one endpoint: `GET /api/v1/orgs/<owner>/actions/runners/registration-token`
  (`issue_runner_token`). Its own header comment already names this work: *"A
  dedicated scoped service token is a possible future hardening."*
- **`forgejo-admin` + `bootstrap_admin_password`** — auto-generated (manifest
  `generate: random / 32 / base64`), the admin account created at deploy by
  `forgejo admin user create` (ansible, inside the LXC). Designated **break-glass**
  once SSO lands (Phase 1.4); the operator fetches it rarely via
  `celilo module secret get forgejo bootstrap_admin_password`.
- **All other forge operations** (OIDC auth source via `forgejo admin auth
  add-oauth`, user creation via `forgejo admin user create`) run through the
  **forgejo CLI over SSH** in `setup.ts` — they do **not** use the API or the
  admin password. **`issue_runner_token` is the only admin-password API user.**
- `modules/forgejo-runner/scripts/setup.ts:100` calls
  `capabilities.git_forge.issue_runner_token(...)` — unchanged by this work.

## Design decisions

1. **Dedicated `celilo-bot` forge account** — distinct from `forgejo-admin` and
   from the operator's personal login. A distinct account implies a distinct
   email; a **no-reply placeholder** (`celilo-bot@<domain>`) is fine since the
   bot authenticates by token and never receives mail.
2. **Scoped API token, minted via the forgejo CLI *inside the LXC*** —
   `forgejo admin user generate-access-token` runs as the forgejo system user
   and needs **no API call and no password** to mint a token. This sidesteps the
   bootstrap chicken-and-egg entirely: we never need the admin password to set up
   the bot. The bot's own password is random and **never stored**.
3. **Token auth in the capability** — replace Basic auth with
   `Authorization: token <forge_api_token>` (Forgejo's token header).
4. **The break-glass `forgejo-admin` stays unchanged** — it remains the
   operator's recovery account. celilo simply stops depending on it for routine
   operations, so rotating its password no longer affects celilo.
5. **Token stored as a celilo secret** (`forge_api_token`), set by `on_install`
   (which already SSHes into the LXC). Idempotent: mint + store on first deploy,
   reuse thereafter.

## Bootstrap flow (in `on_install` / `setup.ts`)

1. **Ensure `celilo-bot` exists** (idempotent — skip if present):
   `forgejo admin user create --username celilo-bot --email celilo-bot@<domain>
   --random-password --must-change-password=false`. The random password is
   discarded (never read, never stored).
2. **Grant the privilege the runner-token endpoint needs** — org-owner of the
   `celilo` org, or site-admin (see Open Questions; least-privilege preferred).
3. **If the `forge_api_token` secret is unset**, mint a scoped token:
   `forgejo admin user generate-access-token --username celilo-bot --scopes
   <least-priv> --raw`, capture stdout, and `celilo secret set forgejo
   forge_api_token <token>`.
4. **Subsequent deploys reuse the stored token** — no re-mint, no duplicate
   tokens.

## Token scopes

Forgejo access tokens are scoped. The runner-registration-token endpoint
requires org-owner/admin permission. The minimal scope is verified against the
running Forgejo version (likely `write:organization`, falling back to the admin
scope if org-owner is insufficient). The e2e asserts the chosen scope is
sufficient for runner registration and no broader.

<!-- Reviewer: do you want least-privilege (org-owner + write:organization) or
     is "celilo-bot is a site-admin with an admin-scoped token" acceptable for
     v1, deferring scope-tightening? -->

## Implementation plan

1. **`git-forge-functions.ts`** — `authHeader = `token ${apiToken}``; the handler
   reads `secrets.forge_api_token` (replacing `admin_username` /
   `bootstrap_admin_password`); keep the `fetchImpl` seam; update unit tests to
   assert token auth + the runner endpoint.
2. **`setup.ts` (`on_install`)** — add the bootstrap step (ensure bot, grant
   privilege, mint + store the token if unset).
3. **`manifest.yml`** — declare the `forge_api_token` secret (hook-set, not
   `generate: random`). Keep `bootstrap_admin_password` as the break-glass.
4. **No change to forgejo-runner** — it calls `issue_runner_token` the same way.

## Migration (existing deployments, incl. celilo-mgr)

- On the next `celilo module deploy forgejo`, the hook mints + stores the bot
  token and `git_forge` switches to token auth. A subsequent
  `celilo module deploy forgejo-runner` then succeeds — clearing the live 401.
- The stale `bootstrap_admin_password` is simply no longer used by celilo; the
  operator's rotated password becomes irrelevant to fleet operation.

## Testing

- **Unit** (`git-forge-functions.test.ts`): the capability builds
  `Authorization: token …` and hits the runner endpoint via the `fetchImpl` seam.
- **e2e** (`forgejo-deploy`): assert `celilo-bot` and a token are created; runner
  registration succeeds via the bot token; and the **recurrence gate** — rotating
  `forgejo-admin`'s password does NOT break runner registration.

## Open questions (for review)

1. **celilo-bot privilege**: org-owner of `celilo` (least-privilege) vs
   site-admin? Does Forgejo's runner-token endpoint accept org-owner, or require
   site-admin?
2. **Exact token scope name(s)** for the running Forgejo version.
3. **Other forge ops**: should celilo-bot also own the CLI-based operations
   (OIDC auth source, user create) for one consistent identity, or leave those as
   CLI/admin since they don't use the password-API? (Recommendation: leave them —
   they're unaffected by this bug, and folding them in widens scope.)
4. **Token rotation UX**: define the path — `celilo module secret set forgejo
   forge_api_token <new>` then re-deploy, vs a `forge token rotate` operation.

## Related: forgejo-builder (a second `git_forge` consumer)

The `forgejo-builder` module (Phase 2 foundation merged; runtime is "step 6") is
a **second consumer of `git_forge.issue_runner_token`** — its register scripts
are a port of forgejo-runner's `setup.ts` (`/etc/hosts` dmz-pin →
`issue_runner_token` → `act_runner register`). This work is the auth layer
*underneath* that call, so:

- **Transparent to the builder.** This design keeps `issue_runner_token`'s
  interface unchanged (only the auth header underneath changes), so the builder
  needs zero awareness of it — same as forgejo-runner.
- **Prerequisite for the builder deploy.** On celilo-mgr the admin password is
  already rotated, so `issue_runner_token` currently 401s. The builder registers
  via the *same* call, so it would hit the *same* 401. **This issue must land (or
  the operator must manually re-set the credential) before the builder can
  register.**
- **Scope must cover both consumers.** `runnersBase` addresses both **org** and
  **repo** scopes; the celilo-bot token's scope must be sufficient for whichever
  scope the runner *and* the builder register at.

## Critical files

- `modules/forgejo/scripts/git-forge-functions.ts` — capability auth swap
- `modules/forgejo/scripts/setup.ts` — `on_install` bootstrap (bot + token)
- `modules/forgejo/manifest.yml` — `forge_api_token` secret declaration
- `modules/forgejo/ansible/roles/forgejo/tasks/main.yml.tpl` — admin/user
  creation (reference; bot creation may live here or in `setup.ts`)
