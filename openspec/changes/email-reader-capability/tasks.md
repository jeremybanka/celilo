## 1. Gmail module core

- [ ] 1.1 Scaffold `modules/gmail/` (manifest.yml, schema/user_config.json, schema/secrets.json, README)
- [ ] 1.2 Declare `email-reader` capability in the manifest (data: provider, email_address; functions: search_emails, wait_for_email, get_email_body)
- [ ] 1.3 Implement `scripts/oauth-authorize.ts`: loopback HTTP server, consent-URL open, code exchange, encrypted token storage, token-verify call
- [ ] 1.4 Wire it as the `validate_config` hook (timeout 120000)

## 2. Capability function infrastructure

- [ ] 2.1 Add capability functions to `HookContext` type in `apps/celilo/src/hooks/types.ts`
- [ ] 2.2 In `apps/celilo/src/hooks/executor.ts`, dynamically load a provider module's function implementations and inject them under `context.capabilities.<name>`

## 3. Gmail API integration

- [ ] 3.1 Implement `scripts/email-reader.ts`: `searchEmails(query, maxResults)`, `waitForEmail(query, opts)` (poll), `getEmailBody(messageId)`
- [ ] 3.2 Implement access-token refresh from refresh token; re-authorize prompt on revocation
- [ ] 3.3 Unit tests with mocked Gmail API responses + token exchange/refresh

## 4. Namecheap integration

- [ ] 4.1 Make `email-reader` a soft (optional) dependency in namecheap's manifest
- [ ] 4.2 In namecheap's verification hook: if capability present, wait for + parse the verification email; else fall back to manual API-key config with a clear error

## 5. Verify

- [ ] 5.1 `bun test`
- [ ] 5.2 Manual: `celilo module deploy gmail` completes OAuth flow, tokens stored, `validate_config` re-run succeeds
- [ ] 5.3 Manual: a consumer hook calls `emailReader.searchEmails(...)` and gets results
- [ ] 5.4 Update `CELILO_CORE_MODULES.md` + `CELILO_SUBSYSTEMS.md`
