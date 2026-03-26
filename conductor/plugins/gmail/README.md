# Gmail Email Reader Plugin

Provides the `email_reader` capability via the Gmail API. Other plugins use this to read emails programmatically (e.g., verification codes, notifications).

## Prerequisites

- A Gmail account
- A Google Cloud project with Gmail API enabled

## Google Cloud Setup (one-time)

1. **Create a project**: https://console.cloud.google.com/projectcreate
2. **Enable Gmail API**: https://console.cloud.google.com/apis/library/gmail.googleapis.com
3. **Configure OAuth consent screen**: https://console.cloud.google.com/apis/credentials/consent
   - User Type: External
   - App name: "Conductor" (or anything)
   - Add your Gmail address as a test user
4. **Create OAuth credentials**: https://console.cloud.google.com/apis/credentials
   - Create Credentials → OAuth client ID
   - Application type: Desktop app
   - Name: "Conductor CLI"
   - Note the **Client ID** and **Client Secret**

## Deploy

```bash
conductor plugin import plugins/gmail
conductor plugin deploy gmail
```

You'll be prompted for:
- **Client Secret** — OAuth2 client secret from Google Cloud Console
- **Email Address** — Your Gmail address (must end in @gmail.com)
- **Client ID** — OAuth2 client ID from Google Cloud Console

The deploy will:
1. Open your browser to Google's OAuth2 consent screen
2. You authorize read-only access to your Gmail
3. The plugin verifies access by searching recent emails
4. OAuth tokens are stored encrypted

## How It Works

### OAuth2 Loopback Flow

The plugin starts a temporary HTTP server on localhost, opens your browser to Google's consent screen, and captures the authorization code from the redirect. This is the standard "Desktop app" OAuth2 flow.

### Scope

Only `gmail.readonly` is requested — the plugin can read emails but cannot modify, delete, or send them.

### Token Refresh

The refresh token is stored encrypted and used to automatically get new access tokens when they expire (typically every hour). You should never need to re-authorize unless you revoke access.

### Capability Functions

Other plugins access email reading via `context.capabilities.email_reader`:

```typescript
const reader = context.capabilities.email_reader;
const email = await reader.waitForEmail('from:support@example.com', {
  timeout: 120000,
  interval: 5000,
  onPoll: (attempt, elapsed) => logger.info(`Polling... attempt ${attempt}`),
});
```

Available functions:
- `searchEmails(query, maxResults)` — Gmail search syntax
- `waitForEmail(query, options)` — Poll until matching email arrives
- `getEmailBody(messageId)` — Get full email content (HTML + text)

## Troubleshooting

### "No refresh token received"

**Cause:** The app was previously authorized. Google only sends a refresh token on the first authorization.

**Fix:** Revoke access and re-deploy:
1. Go to https://myaccount.google.com/permissions
2. Remove "Conductor" (or your app name)
3. `conductor plugin remove gmail && conductor plugin import plugins/gmail && conductor plugin deploy gmail`

### "This app is blocked"

**Cause:** Your Gmail address isn't listed as a test user on the OAuth consent screen.

**Fix:** Add your email at https://console.cloud.google.com/apis/credentials/consent under "Test users".

### "Token refresh failed"

**Cause:** Refresh token was revoked or expired.

**Fix:** Re-deploy to re-authorize:
```bash
conductor plugin remove gmail
conductor plugin import plugins/gmail
conductor plugin deploy gmail
```
