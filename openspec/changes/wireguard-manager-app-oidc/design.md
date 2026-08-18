# wireguard-manager authenticates itself (OIDC in the app)

## Context

`https://vpn-manager.celilo.computer/` returns:

> `unauthenticated: no x-forwarded-user header. This service must be reached
> through the ingress that authenticates you.`

That is the app failing **closed**, correctly. `server/src/api.ts` states the
contract it was built against:

> ⚠️ THE IDENTITY HEADER IS ONLY AS TRUSTWORTHY AS THE INGRESS. `X-Forwarded-User`
> is believed absolutely, so the ingress MUST authenticate the request and MUST
> strip any client-supplied copy of that header.

**No such ingress exists.** `caddy-internal` renders a bare proxy —

```
handle {
    reverse_proxy 10.0.20.15:3000
}
```

— with zero occurrences of `forward_auth`, `x-forwarded-user`, `header_up` or
`header_down` in `scripts/private-routes.ts`. `RegisterReverseProxyRequest`
(`packages/capabilities/src/public-web.ts`) has no field with which to ask for
authentication: `path`, `targetHost`, `targetPort`, `websocket`, `hostname`.
The **public** caddy has none either. Forward-auth does not exist anywhere in
celilo's capability layer.

So D9's gate was specified against infrastructure that was never built. Two
consequences, and the second is the serious one:

1. **The service is unusable.** Every request is refused.
2. **The header is forgeable.** Caddy's `reverse_proxy` passes client headers
   through untouched, so anyone who can reach `vpn-manager.celilo.computer` —
   any LAN device via the ingress IP, any system in `dmz`/`app`/`secure`, any
   VPN client as a trusted source — can send `X-Forwarded-User: <anyone>` and be
   believed. By D9 that is fleet-administrator access. The app's own comment
   describes this exact scenario as the thing that must never happen.

Nobody has exploited it because the app has been reachable for minutes, not
because anything prevents it.

## User's Vision

> "the app should do oidc itself. I want an e2e test in wireguard-manager. I want
> it to log *all the way in* to the browser as a smoke-test user, the same way
> lunacycle does. i also want a test that actually allocates a vpn and brings it
> up."

## Design Decisions

### D1 — The app performs the OIDC authorization-code flow itself

Replaces trust-a-header with the model every other celilo module already uses.
`forgejo` is the local reference: `modules/forgejo/scripts/setup.ts:416` calls
`idp.create_oidc_client({ redirect_uris: [...] })` and reads the issuer from a
manifest variable `idp_auth_url` derived from the idp capability's data block.

The capability already returns everything needed:

```ts
interface CreateOidcClientResult {
  client_id: string; client_secret: string; provider_id: number; application_slug: string;
}
```

`on_install` already calls it successfully today — the credentials are
provisioned and then **never used**, because `index.ts:88` only reads the header.

### D2 — `identity_header` is DELETED, not left as a fallback

Rule 3.9. An accept-both shim would leave the forgeable path live and is exactly
where the next bug hides. Removed from the manifest, the env template, `index.ts`
and `api.ts` in the same change.

### D3 — D9's gate moves, its meaning does not

Enrolment stays gated on the `admin_group` idp group (`vpn-administrators`), and
membership still means fleet-wide reach. Only the *mechanism* changes: the app
checks the group claim in the token it validated, instead of believing a header
someone upstream was supposed to have set.

### D4 — `caddy-internal` gains no auth surface in this change

Once the app authenticates, the ingress does not need to. Adding `forward_auth`
to `private_web` is a larger capability change and is NOT bundled here.

**OPEN QUESTION 1.** Should `caddy-internal` nonetheless strip inbound
`X-Forwarded-User` as defence in depth? It costs one `header_up -X-Forwarded-User`
and protects any future backend that makes the same assumption. My
recommendation: yes, in this change.

## Decisions settled with the operator

### D5 — Bearer access JWT, verified against authentik's JWKS. No cookie, no session store.

The operator asked "what's wrong with an access jwt?" — nothing, and it is
strictly better than the signed cookie originally proposed. It is also what
lunacycle already does (`authentik_access_token`, `jwtVerify`).

It fits because `server/src/ui.page.txt` is a self-contained page with
client-side JS that calls the API and generates the keypair in the browser. So:

- the PAGE is served unauthenticated — it carries no secrets, only markup and JS;
- the JS completes an authorization-code + PKCE flow and holds the token;
- every `/api/*` call carries `Authorization: Bearer <jwt>`;
- the server verifies the signature against the issuer's JWKS and reads the
  group claim. No server-side session state on a box that hands out fleet access.

⚠️ **The token must be a signed JWT, never an authentik API token.** lunacycle
paid for this: an API token is opaque, `jwtVerify`/`jwtDecode` both reject it,
and its smoke handler "had never once succeeded as a result"
(`celilo/scripts/smoke-handler.ts`). Recorded here so this module does not
rediscover it.

### D6 — `caddy-internal` strips inbound `X-Forwarded-User`

Approved. One `header_up -X-Forwarded-User` in the rendered proxy block. The app
will no longer trust the header, so this protects the NEXT backend that assumes
an authenticating ingress rather than this one.

### D7 — the smoke user is real, and provisioned by the deploy

lunacycle's exact pattern (`celilo/scripts/setup-web.ts:191`): `on_install`
calls `idp.create_user({ username: 'smoketest_bot', ..., groups: [...] })`,
gated on a REQUIRED `smoketest_bot_password` secret — the deploy refuses without
it rather than silently producing an unusable account.

### D8 — the gate is observed BOTH ways

A member logs all the way in AND a non-member is refused. A gate only ever seen
passing has not been seen working.

### D9-test — "brings it up" means traffic

Operator: "yes; all the things. e2e." So the tunnel test stands up a real
WireGuard client container in the rig, enrols it through the app, brings the
interface up from the generated config, and passes traffic over it — not merely
asserting a peer appears in `wg show`.

### D10 — this ships as ONE change, not code first and proof later

Splitting the auth rewrite from the tests was proposed and REJECTED by the
operator:

> "the code changes 1-6 are worthless if I can't trust them, as i just found out
> when attempting to log in to the current wireguard-manager."

That is the whole lesson of this module so far. The header-trust model looked
correct in review, type-checked, deployed green, and was discovered to be both
unusable and forgeable only when a person opened the page. The e2e suites are not
a follow-up to the fix — they are the only thing that distinguishes this fix from
the last one.

The same reasoning retires the Rule 9.1 objection: "change the auth model" and
"prove the auth model works" are one deliverable, not two.

## Implementation Plan

Sequenced so each step is verifiable before the next depends on it.

1. **App auth** — OIDC discovery, PKCE login in the page's JS, `/auth/callback`,
   `jwtVerify` against JWKS, group check from the token claim. DELETE the
   identity-header path entirely (Rule 3.9: no accept-both shim — that is where
   the forgeable path would survive). `server/src/{index,api}.ts`, new `auth.ts`.
2. **Manifest** — add `idp_auth_url` derived from the idp capability (forgejo's
   pattern, `modules/forgejo/scripts/setup.ts:431`); add required
   `smoketest_bot_password` secret; DELETE `identity_header`. Version bump.
3. **on_install** — register `https://<fqdn>/auth/callback` as the redirect URI;
   provision `smoketest_bot` via `idp.create_user`.
4. **Ansible env** — issuer / client id / client secret in; identity header out.
5. **`caddy-internal`** — strip `X-Forwarded-User` (D6). Own version bump.
6. **e2e A — login** — member logs all the way in; non-member refused (D8).
7. **e2e B — tunnel** — enrol, bring a client container up, pass traffic (D9-test).
8. **Amend D9** in `openspec/changes/wireguard-manager/design.md` under
   "Ratified during implementation", recording that the original gate specified
   infrastructure that was never built.

## Testing Strategy

Both suites provision through the **proxmox simulator**, per the policy added in
celilo#891 — `machine add` skips Terraform entirely and cannot observe a template
or placement defect.

Browser login follows `modules/forgejo/e2e/forgejo-deploy.test.ts`:
`net.browser({ vantage, chromium })` → `newContext({ ignoreHTTPSErrors: true })`
(the internal CA is not in the browser trust store; this is the one sanctioned
TLS relaxation) → drive the authentik form → assert landing authenticated.

**Rule 7.6 applies to both.** Each gate must be watched failing before it is
believed: the login test with the group membership removed, the enrolment test
with the peer registration suppressed.

### NOT needed: a dispatcher cron

`timer.tick.1m` already exists in the fixed interval menu
(`packages/event-bus/src/timer.ts:40`), and `technitium` already runs
`reassert_dhcp_dns` on it in production. `wireguard-manager`'s
`reconcile_clients` subscription needs no new plumbing.

## Critical Files

- `modules/wireguard-manager/server/src/{index,api}.ts` — auth model
- `modules/wireguard-manager/scripts/setup.ts` — `create_oidc_client` call
- `modules/wireguard-manager/manifest.yml` — `idp_auth_url` in, `identity_header` out
- `modules/wireguard-manager/ansible/roles/wireguard-manager/templates/wireguard-manager.env.j2`
- `modules/caddy-internal/scripts/private-routes.ts` — only if Q1 is yes
- `openspec/changes/wireguard-manager/design.md` — D9 amendment
