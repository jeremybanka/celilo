## ADDED Requirements

### Requirement: email-reader capability provider

The `gmail` module SHALL provide an `email-reader` capability that exposes read-only
programmatic email access via the Gmail API. The capability SHALL expose the functions
`searchEmails(query, maxResults?)`, `waitForEmail(query, options?)`, and
`getEmailBody(messageId)`. It SHALL request only the `gmail.readonly` OAuth2 scope and
SHALL NOT request modify/send/label scopes. Returned email bodies SHALL be provided raw
(HTML and/or plain text) so consuming modules own their own parsing.

#### Scenario: Search returns matching emails

- **WHEN** a consumer calls `searchEmails` with a Gmail search query
- **THEN** the capability SHALL return a list of email summaries (id, from, subject, snippet, date) for messages matching the query

#### Scenario: Wait for a verification email

- **WHEN** a consumer calls `waitForEmail` with a query and an `after` timestamp
- **THEN** the capability SHALL poll until a matching email arrives or the timeout elapses
- **AND** SHALL return the matching email on success or throw on timeout

### Requirement: OAuth2 loopback authorization

The `gmail` module's `validate_config` hook SHALL authorize via the OAuth2 desktop
(loopback redirect) flow: start a temporary localhost HTTP server, open the consent
screen, exchange the returned auth code for tokens, and persist the refresh and access
tokens as encrypted module secrets. The hook SHALL verify the tokens by performing a
Gmail API call before reporting success.

#### Scenario: First-time authorization

- **WHEN** the operator deploys the gmail module and completes browser consent
- **THEN** the hook SHALL exchange the auth code, store the refresh/access tokens encrypted, and confirm the tokens work against the Gmail API

#### Scenario: Access token refresh

- **WHEN** an API call is attempted and the stored access token is expired
- **THEN** the capability SHALL obtain a new access token using the refresh token and update the stored secret
- **AND** IF the refresh token is revoked, SHALL raise an error instructing the operator to re-authorize

### Requirement: Capability functions injected into hook context

The hook executor SHALL load a provider module's capability-function implementations and
inject them into the consumer hook's `context.capabilities.<capability-name>`, so a
consumer hook can invoke provider functions in-process. When a required capability
provider is absent, `context.capabilities.<name>` SHALL be undefined so consumers can
detect absence and fall back.

#### Scenario: Consumer invokes a provider function

- **WHEN** a module whose provider capability is deployed runs a hook that reads `context.capabilities['email-reader']`
- **THEN** the executor SHALL have populated it with callable `searchEmails` / `waitForEmail` / `getEmailBody` functions

#### Scenario: Optional capability absent

- **WHEN** a consumer's optional capability provider is not deployed
- **THEN** `context.capabilities['email-reader']` SHALL be undefined
- **AND** the consumer SHALL fall back to its manual configuration path
