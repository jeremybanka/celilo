## Status

**~73% done (8/11 implementation tasks).** Archive candidate: **NO**.
The generic capability-function injection mechanism (section 2) is fully built and is now
core celilo. The gmail module itself was built but **retired to `modules/archive/gmail`**
(old pre-manifest-v2 format), and the Namecheap consumption (section 4) and gmail unit
tests (3.3) were never done. Capability name shipped as `email_reader` (underscore).
Evidence:
- `apps/celilo/src/hooks/types.ts:68-69` — `HookContext.capabilities` holds "Capability
  function interfaces from provider modules"; `executor.ts:262-263` injects them.
- `modules/archive/gmail/manifest.yml:8-16` + `scripts/email-reader.ts:181-283` — built, archived.
- `modules/namecheap/manifest.yml:44-45` — `requires.capabilities: []` (never consumes email_reader).

## 1. Gmail module core

- [x] 1.1 Scaffold `modules/gmail/` (manifest, schemas, README) — DONE (archived): built at `modules/archive/gmail/` (manifest.yml, schema/user_config.json, schema/secrets.json, README.md). Retired — uses the old `variables.declares` manifest format, no `celilo_contract`.
- [x] 1.2 Declare `email-reader` capability (data: provider, email_address; functions: search_emails, wait_for_email, get_email_body) — DONE (as `email_reader`): `modules/archive/gmail/manifest.yml:8-16`.
- [x] 1.3 `scripts/oauth-authorize.ts`: loopback HTTP server, consent-URL open, code exchange, encrypted token storage, token-verify — done: `modules/archive/gmail/scripts/oauth-authorize.ts` (`createServer` loopback :80 → code → `exchangeCodeForTokens` → verify).
- [x] 1.4 Wire as `validate_config` hook (timeout 120000) — done: `modules/archive/gmail/manifest.yml:52-55`.

## 2. Capability function infrastructure

- [x] 2.1 Capability functions in `HookContext` type — done: `apps/celilo/src/hooks/types.ts:68-69` (`capabilities: Record<string, unknown>`, "Capability function interfaces from provider modules"). Now core; the canonical author API is `defineCapabilityFunction` (`packages/capabilities/src/define-capability-function.ts`, `CELILO_SUBSYSTEMS.md:33`).
- [x] 2.2 Executor dynamically loads a provider's function implementations and injects them under `context.capabilities.<name>` — done: `apps/celilo/src/hooks/executor.ts:262-263` + `apps/celilo/src/hooks/capability-loader.ts`. Generalized well beyond gmail — firewall/dns_registrar/public_web all flow through it.

## 3. Gmail API integration

- [x] 3.1 `scripts/email-reader.ts`: `searchEmails`, `waitForEmail` (poll), `getEmailBody` — done: `modules/archive/gmail/scripts/email-reader.ts:181-283` (`createEmailReader`).
- [x] 3.2 Access-token refresh from refresh token; re-authorize on revocation — done: `email-reader.ts:56` `getAccessToken` refreshes the access token before API calls.
- [ ] 3.3 Unit tests with mocked Gmail API responses + token exchange/refresh — NOT-DONE: no `*.test.ts` in `modules/archive/gmail/` (only `test-poll.ts`, a manual `celilo hook run` diagnostic hook, not a unit test).

## 4. Namecheap integration

- [ ] 4.1 Make `email-reader` a soft (optional) dependency in namecheap's manifest — NOT-DONE: `modules/namecheap/manifest.yml:44-45` declares `requires.capabilities: []` — no email_reader dependency.
- [ ] 4.2 Namecheap verification hook: consume email-reader if present, else fall back — NOT-DONE: no email/verification consumption in `modules/namecheap/scripts/`.

## 5. Verify

- [ ] 5.1 `bun test` — (not verified here; and the gmail unit tests of 3.3 don't exist).
- [ ] 5.2 Manual: `celilo module deploy gmail` completes OAuth, tokens stored, `validate_config` re-run succeeds — (manual/runtime — not verified; gmail is archived, not deployable as-is).
- [ ] 5.3 Manual: a consumer hook calls `emailReader.searchEmails(...)` and gets results — (manual/runtime — not verified).
- [x] 5.4 Update `CELILO_CORE_MODULES.md` + `CELILO_SUBSYSTEMS.md` — DONE (as retired): `CELILO_CORE_MODULES.md:61` lists gmail under `modules/archive/` retired modules; `CELILO_SUBSYSTEMS.md:33` documents `defineCapabilityFunction` (the capability-function primitive).
