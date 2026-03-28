# Gmail Integration: `email_reader` Capability

## Context

Several third-party services (Namecheap, potentially others) trigger email verification when automated browser logins are detected from untrusted devices. This blocks Conductor's Playwright-based automation hooks from completing authentication flows.

**Specific trigger:** The namecheap module's `validate_config` hook successfully logs in via Playwright, but Namecheap sends a verification email and blocks the session until the user clicks a link. Without programmatic email access, the automation is a dead end.

**Broader value:** Email verification is an increasingly common pattern. An `email_reader` capability would unblock not just Namecheap but any future module that encounters email-based verification, 2FA codes via email, or notification-driven workflows.

## User's Vision

- A `gmail` module that provides an `email_reader` capability
- Other modules (like `namecheap`) optionally consume it
- If `email_reader` is available, automation flows can read verification emails and extract links/codes
- If not available, modules fall back to manual configuration (API keys, etc.)
- Gmail API (not IMAP) for simpler auth and better API surface

## Design Decisions

### 1. Gmail API vs IMAP

**Decision: Gmail API only**

| | Gmail API | IMAP |
|---|---|---|
| Auth | OAuth2 (standard, well-documented) | App passwords or OAuth2 XOAUTH2 |
| Scope control | Fine-grained (read-only, specific labels) | Full mailbox access |
| Search | Server-side query (`q` parameter, same as Gmail search) | Client-side or IMAP SEARCH (limited) |
| Rate limits | 250 quota units/sec (generous for our use) | Varies by provider |
| Dependencies | `googleapis` npm package | `imapflow` or similar |
| Multi-provider | Gmail only | Any IMAP server |

Gmail-only is acceptable because:
- The user specifically wants Gmail integration
- OAuth2 provides clean, revocable access
- Gmail's search API is far superior for finding specific verification emails
- IMAP support can be added later as a separate capability provider if needed

### 2. OAuth2 Flow

**Challenge:** Conductor runs as a CLI tool on a local machine, not a web server. Standard OAuth2 web flows require a redirect URI.

**Solution: Loopback redirect (Desktop app flow)**

1. Conductor starts a temporary local HTTP server on a random port (e.g., `http://localhost:PORT/callback`)
2. Opens the user's browser to Google's OAuth2 consent screen
3. User authorizes, Google redirects to `localhost:PORT/callback` with the auth code
4. Conductor exchanges the code for tokens
5. Temporary server shuts down
6. Refresh token stored encrypted in Conductor's secrets table

**Google Cloud Console setup (one-time, by user):**
- Create a Google Cloud project
- Enable Gmail API
- Create OAuth2 credentials (Desktop application type)
- Download `client_secret.json`

**Alternative considered:** Service account with domain-wide delegation. Rejected because it requires Google Workspace (not personal Gmail) and admin access.

### 3. Required OAuth2 Scopes

```
https://www.googleapis.com/auth/gmail.readonly
```

Read-only access to email. This is the minimum scope needed. We do NOT need:
- `gmail.modify` — we never mark emails as read or move them
- `gmail.send` — we never send emails
- `gmail.labels` — label management unnecessary

### 4. Capability Interface

```yaml
# gmail module provides:
provides:
  capabilities:
    - name: email_reader
      version: 1.0.0
      data:
        provider: gmail
        email_address: $self:email_address
      functions:
        - wait_for_email
        - search_emails
        - get_email_body
```

**Core functions the capability exposes:**

```typescript
interface EmailReaderCapability {
  /**
   * Search for emails matching a query.
   * Uses Gmail search syntax (same as the Gmail search bar).
   *
   * @param query - Gmail search query (e.g., "from:support@namecheap.com subject:verification")
   * @param maxResults - Maximum number of results (default: 5)
   * @returns Array of email summaries
   */
  searchEmails(query: string, maxResults?: number): Promise<EmailSummary[]>;

  /**
   * Wait for an email matching the query to arrive.
   * Polls at intervals until a matching email appears or timeout.
   *
   * @param query - Gmail search query
   * @param options - Polling options
   * @returns The matching email, or throws on timeout
   */
  waitForEmail(query: string, options?: WaitOptions): Promise<Email>;

  /**
   * Get the full body of an email by ID.
   *
   * @param messageId - Gmail message ID
   * @returns Email with full body (HTML and/or plain text)
   */
  getEmailBody(messageId: string): Promise<EmailBody>;
}

interface EmailSummary {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  date: Date;
}

interface Email extends EmailSummary {
  body: EmailBody;
}

interface EmailBody {
  html?: string;
  text?: string;
}

interface WaitOptions {
  /** Maximum time to wait in milliseconds (default: 120000 — 2 minutes) */
  timeout?: number;
  /** Polling interval in milliseconds (default: 5000 — 5 seconds) */
  interval?: number;
  /** Only consider emails received after this timestamp */
  after?: Date;
}
```

### 5. How Consuming Modules Use It

**Example: namecheap module reading a verification email**

```typescript
// In namecheap's validate_config hook or container_created hook:
export default async function validateCredentials(context: HookContext) {
  const { chromium } = await import('playwright');
  const emailReader = context.capabilities?.email_reader;

  // ... login via Playwright ...
  // Namecheap shows "We sent a verification email"

  if (!emailReader) {
    throw new Error(
      'Namecheap requires email verification for new browser logins.\n' +
      'Either:\n' +
      '  1. Deploy the gmail module for automatic verification\n' +
      '  2. Provide your API key manually: conductor module config set namecheap api_key <key>'
    );
  }

  logger.info('Waiting for Namecheap verification email...');
  const timestamp = new Date();

  const email = await emailReader.waitForEmail(
    'from:support@namecheap.com subject:verification',
    { after: timestamp, timeout: 120000 }
  );

  // Extract verification link from email body
  const linkMatch = email.body.html?.match(/href="(https:\/\/www\.namecheap\.com\/[^"]*verify[^"]*)"/);
  if (!linkMatch) {
    throw new Error('Could not find verification link in Namecheap email');
  }

  // Click the verification link in the browser
  await page.goto(linkMatch[1]);
  logger.success('Email verification completed');
}
```

### 6. Module Structure

```
conductor/modules/gmail/
├── manifest.yml              # Capability declaration
├── schema/
│   ├── user_config.json      # email_address validation
│   └── secrets.json          # OAuth2 tokens
├── scripts/
│   ├── oauth-authorize.ts    # OAuth2 loopback flow
│   └── email-reader.ts       # Gmail API wrapper (capability functions)
└── README.md                 # Setup instructions (GCP project, OAuth credentials)
```

### 7. Module Manifest

```yaml
id: gmail
name: Gmail Email Reader
version: 1.0.0
description: Provides email reading capability via Gmail API. Used by other modules for email verification flows.

provides:
  capabilities:
    - name: email_reader
      version: 1.0.0
      data:
        provider: gmail
        email_address: $self:email_address
      functions:
        - wait_for_email
        - search_emails
        - get_email_body

requires:
  capabilities: []

variables:
  declares:
    - name: email_address
      type: string
      required: true
      description: Gmail address to read emails from
      source: user
      pattern: "^[a-zA-Z0-9._%+-]+@gmail\\.com$"

    - name: client_id
      type: string
      required: true
      description: Google OAuth2 client ID (from Google Cloud Console)
      source: user

  uses: []

secrets:
  declares:
    - name: client_secret
      type: string
      required: true
      description: Google OAuth2 client secret
      sensitive: true

    - name: refresh_token
      type: string
      required: false
      description: OAuth2 refresh token (auto-generated during authorization)
      sensitive: true

    - name: access_token
      type: string
      required: false
      description: OAuth2 access token (auto-refreshed as needed)
      sensitive: true

hooks:
  validate_config:
    script: ./scripts/oauth-authorize.ts
    timeout: 120000
```

### 8. OAuth2 Authorization Flow

The `validate_config` hook handles the OAuth2 flow:

```
1. User runs: conductor module deploy gmail
2. Interview collects: email_address, client_id, client_secret
3. validate_config hook runs:
   a. Starts temporary HTTP server on localhost:PORT
   b. Opens browser to Google OAuth2 consent URL
   c. User authorizes in browser
   d. Google redirects to localhost:PORT/callback?code=AUTH_CODE
   e. Exchange auth code for access_token + refresh_token
   f. Store tokens as module secrets
   g. Verify token works by calling Gmail API (list 1 message)
4. Module deployed successfully
```

### 9. Cross-Module Function Call Mechanism

**Open question:** How do capability functions get invoked?

The current capability system passes **data** (variables, secrets) between modules. Functions are a new concept. Options:

**Option A: In-process function calls**
- The gmail module exports functions from `scripts/email-reader.ts`
- The hook executor dynamically imports and provides them via `context.capabilities.email_reader`
- Simple, fast, works for CLI-only use case
- Requires the executor to know how to build capability function interfaces

**Option B: Hook-based RPC**
- Consumer module's hook requests email via a standard mechanism
- Conductor executor invokes the gmail module's functions on behalf of the consumer
- More decoupled but more complex

**Option C: Shared service process**
- Gmail module runs a background service that other hooks communicate with
- Overkill for this use case

**Decision: Option A** — the hook executor loads capability function modules and injects them into the hook context. This is the simplest approach and fits the CLI-only runtime model.

### 10. Token Refresh Strategy

OAuth2 access tokens expire (typically 1 hour for Gmail). Strategy:

- `refresh_token` is long-lived (persists across sessions)
- Before any API call, check if `access_token` is expired
- If expired, use `refresh_token` to get a new `access_token`
- Update the stored `access_token` secret
- If `refresh_token` is revoked, prompt user to re-authorize

```typescript
async function getValidAccessToken(moduleId: string, db: DbClient): Promise<string> {
  const accessToken = await getSecret(moduleId, 'access_token', db);
  const refreshToken = await getSecret(moduleId, 'refresh_token', db);

  // Try existing access token
  if (accessToken) {
    const valid = await verifyToken(accessToken);
    if (valid) return accessToken;
  }

  // Refresh
  if (!refreshToken) {
    throw new Error('No refresh token. Re-run: conductor module deploy gmail');
  }

  const newTokens = await refreshAccessToken(refreshToken, clientId, clientSecret);
  await storeSecret(moduleId, 'access_token', newTokens.access_token, db);
  return newTokens.access_token;
}
```

## Implementation Plan

### Phase 1: Gmail Module Core

**Files to create:**
```
conductor/modules/gmail/
├── manifest.yml
├── schema/user_config.json
├── schema/secrets.json
├── scripts/oauth-authorize.ts
├── scripts/email-reader.ts
└── README.md
```

**Deliverables:**
- Module imports and collects credentials (email, client_id, client_secret)
- OAuth2 loopback flow works (validate_config hook)
- Tokens stored encrypted in secrets table
- `email_reader` capability registered

### Phase 2: Capability Function Infrastructure

**Files to modify:**
```
conductor/backend/src/hooks/executor.ts    # Load capability functions into context
conductor/backend/src/hooks/types.ts       # Add capabilities to HookContext
```

**Deliverables:**
- Hook executor can inject capability function interfaces into `context.capabilities`
- Gmail module's `email-reader.ts` functions are callable from other modules' hooks

### Phase 3: Gmail API Integration

**Core email functions:**
- `searchEmails(query)` — Gmail search with pagination
- `waitForEmail(query, options)` — Poll for new email
- `getEmailBody(messageId)` — Full message content

**Testing:**
- Unit tests with mocked Gmail API responses
- Integration test with real Gmail account (manual, documented)

### Phase 4: Namecheap Integration

**Update namecheap module to optionally consume `email_reader`:**
- If capability available: automate verification email flow
- If not available: fall back to manual API key configuration
- Update `requires.capabilities` to make `email_reader` optional (soft dependency)

## Testing Strategy

**Unit tests:**
- OAuth2 token exchange and refresh logic (mocked HTTP)
- Email search and parsing (mocked Gmail API responses)
- Capability function injection into hook context

**Integration tests:**
- OAuth2 loopback server starts and stops cleanly
- Full flow with test Gmail account (manual verification, documented steps)
- Token refresh when access token expires

**Manual testing checklist:**
- [ ] Create GCP project and OAuth credentials
- [ ] Run `conductor module deploy gmail`
- [ ] Browser opens, authorize, tokens stored
- [ ] `conductor hook run gmail validate_config --debug` succeeds
- [ ] From namecheap hook: `emailReader.searchEmails('...')` returns results

## Risks and Mitigations

**Risk 1: Google OAuth2 requires app verification for sensitive scopes**
- `gmail.readonly` is a "restricted" scope — requires Google verification for published apps
- **Mitigation:** Conductor uses "Desktop application" credential type with user's own GCP project. No app verification needed for self-use.

**Risk 2: Token revocation**
- User could revoke access in Google Account settings
- **Mitigation:** Clear error message with re-authorization instructions

**Risk 3: Rate limits**
- Gmail API: 250 quota units/second, ~50 requests/second for message.list
- **Mitigation:** Our polling (every 5s for 2 minutes) is well within limits

**Risk 4: Email parsing fragility**
- Verification emails change format over time
- **Mitigation:** Provide raw HTML/text to consuming modules — they own the parsing. Gmail module just reads emails, doesn't interpret them.

## Success Criteria

- [ ] `gmail` module imports, configures, and deploys successfully
- [ ] OAuth2 flow works via browser loopback
- [ ] `searchEmails` and `waitForEmail` return correct results
- [ ] Another module's hook can call email_reader functions via context
- [ ] Namecheap module can read verification emails when email_reader is available
- [ ] Namecheap module falls back gracefully when email_reader is not available
