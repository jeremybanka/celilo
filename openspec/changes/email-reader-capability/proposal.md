## Why

Third-party services (Namecheap today, others tomorrow) trigger email verification
when they detect automated browser logins. The namecheap module's `validate_config`
hook logs in via Playwright but is then blocked by a verification email — the
automation dead-ends because celilo has no programmatic email access.

A `gmail` module providing an `email-reader` capability unblocks not just Namecheap
but any future module that hits email-based verification, emailed 2FA codes, or
notification-driven flows. Nothing here is shipped yet — this is a new module plus
the cross-module capability-function plumbing it depends on.

## What Changes

- New `gmail` module provides the `email-reader` capability (Gmail API only, not IMAP;
  read-only scope `gmail.readonly`).
- OAuth2 desktop/loopback authorization flow: the `validate_config` hook starts a
  temporary localhost HTTP server, opens the consent screen, exchanges the auth code,
  and stores the refresh/access tokens encrypted in celilo secrets.
- Access-token refresh: refresh the short-lived access token from the long-lived
  refresh token before API calls; re-authorize prompt when the refresh token is revoked.
- Capability **functions** (a new concept — the capability system passes data today):
  the hook executor loads a provider module's function implementations and injects them
  into `context.capabilities.<name>` so a consumer hook can call them in-process.
  `email-reader` exposes `searchEmails`, `waitForEmail`, `getEmailBody`.
- Namecheap module optionally consumes `email-reader`: automate the verification-email
  flow when present, fall back to manual API-key config when absent (soft dependency).

## Capabilities

### New Capabilities

- `email-reader`: read-only programmatic email access (search, wait-for-arrival, fetch
  body) exposed as capability functions for verification/2FA/notification flows.

### Modified Capabilities

<!-- none: this introduces the capability-function injection mechanism generically,
     but no existing capability contract's requirements change. -->

## Impact

- New `modules/gmail/` (manifest, `schema/user_config.json`, `schema/secrets.json`,
  `scripts/oauth-authorize.ts`, `scripts/email-reader.ts`, README).
- `apps/celilo/src/hooks/executor.ts` + `apps/celilo/src/hooks/types.ts` — inject
  capability function interfaces into `HookContext.capabilities`.
- `modules/namecheap/` — optional consumption of `email-reader`.
- `apps/celilo/CELILO_CORE_MODULES.md` (new module) and `CELILO_SUBSYSTEMS.md`
  (capability-function injection is a new primitive) updated.
