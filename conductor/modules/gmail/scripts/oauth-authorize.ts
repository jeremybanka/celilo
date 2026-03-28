/**
 * Gmail OAuth2 Authorization Hook (validate_config)
 *
 * Performs the OAuth2 loopback authorization flow:
 * 1. Starts temporary HTTP server on localhost
 * 2. Opens browser to Google's OAuth2 consent screen
 * 3. Captures auth code from redirect
 * 4. Exchanges code for tokens
 * 5. Returns refresh_token for storage
 *
 * Requires: email_address, client_id (config), client_secret (secret)
 */

import { createServer } from 'node:http';
import { URL } from 'node:url';
import type { HookContext } from '../../../backend/src/hooks/types';

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1';

interface OAuthTokens {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
}

/**
 * Start a temporary HTTP server to capture the OAuth2 callback
 */
function startCallbackServer(): Promise<{ port: number; getCode: () => Promise<string>; close: () => void }> {
  return new Promise((resolve) => {
    let resolveCode: (code: string) => void;
    let rejectCode: (error: Error) => void;
    const codePromise = new Promise<string>((res, rej) => {
      resolveCode = res;
      rejectCode = rej;
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://localhost`);

      if (url.pathname === '/callback') {
        const code = url.searchParams.get('code');
        const error = url.searchParams.get('error');

        if (error) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`
            <html><body style="font-family: sans-serif; padding: 40px; text-align: center;">
              <h2 style="color: #d32f2f;">Authorization Failed</h2>
              <p>Error: ${error}</p>
              <p>You can close this window.</p>
            </body></html>
          `);
          rejectCode(new Error(`OAuth authorization denied: ${error}`));
        } else if (code) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`
            <html><body style="font-family: sans-serif; padding: 40px; text-align: center;">
              <h2 style="color: #2e7d32;">Authorization Successful</h2>
              <p>Conductor has been authorized to read your Gmail.</p>
              <p>You can close this window.</p>
            </body></html>
          `);
          resolveCode(code);
        } else {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          res.end('Missing code parameter');
        }
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      }
    });

    // Listen on random available port
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        port,
        getCode: () => codePromise,
        close: () => server.close(),
      });
    });
  });
}

/**
 * Exchange authorization code for tokens
 */
async function exchangeCodeForTokens(
  code: string,
  clientId: string,
  clientSecret: string,
  redirectUri: string,
): Promise<OAuthTokens> {
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Token exchange failed (${response.status}): ${error}`);
  }

  return response.json() as Promise<OAuthTokens>;
}

/**
 * Verify the token works by listing 1 message
 */
async function verifyGmailAccess(accessToken: string, emailAddress: string): Promise<void> {
  const response = await fetch(
    `${GMAIL_API_BASE}/users/me/messages?maxResults=1`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Gmail API verification failed (${response.status}): ${error}`);
  }

  // Verify we're accessing the right account
  const profileResponse = await fetch(
    `${GMAIL_API_BASE}/users/me/profile`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  );

  if (profileResponse.ok) {
    const profile = await profileResponse.json() as { emailAddress: string };
    if (profile.emailAddress !== emailAddress) {
      throw new Error(
        `Authorized account (${profile.emailAddress}) does not match configured email (${emailAddress}).`,
      );
    }
  }
}

export default async function oauthAuthorize(
  context: HookContext,
): Promise<{ refresh_token: string }> {
  const config = context.config as { email_address: string; client_id: string };
  const secrets = context.secrets as { client_secret: string };
  const { logger } = context;

  // Start callback server
  logger.info('Starting OAuth2 callback server...');
  const callback = await startCallbackServer();
  const redirectUri = `http://127.0.0.1:${callback.port}/callback`;

  // Build authorization URL
  const authParams = new URLSearchParams({
    client_id: config.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GMAIL_READONLY_SCOPE,
    access_type: 'offline',        // Request refresh token
    prompt: 'consent',             // Force consent to ensure refresh token
    login_hint: config.email_address,
  });

  const authUrl = `${GOOGLE_AUTH_URL}?${authParams}`;

  // Open browser
  logger.info('Opening browser for Google authorization...');
  logger.info(`If browser does not open, visit: ${authUrl}`);

  try {
    const { exec } = await import('node:child_process');
    const platform = process.platform;
    const openCmd = platform === 'darwin' ? 'open' :
                    platform === 'win32' ? 'start' : 'xdg-open';
    exec(`${openCmd} "${authUrl}"`);
  } catch {
    logger.warn('Could not open browser automatically.');
  }

  // Wait for callback — log periodic keepalive to prevent idle timeout
  logger.info('Waiting for authorization (complete in browser)...');
  const keepalive = setInterval(() => {
    logger.info('Still waiting for browser authorization...');
  }, 15000);
  if (keepalive.unref) keepalive.unref();

  let code: string;
  try {
    code = await callback.getCode();
  } finally {
    clearInterval(keepalive);
    callback.close();
  }

  logger.info('Authorization code received. Exchanging for tokens...');

  // Exchange code for tokens
  const tokens = await exchangeCodeForTokens(
    code,
    config.client_id,
    secrets.client_secret,
    redirectUri,
  );

  if (!tokens.refresh_token) {
    throw new Error(
      'No refresh token received. This can happen if the app was previously authorized.\n' +
      'Revoke access at https://myaccount.google.com/permissions and try again.',
    );
  }

  // Verify access works
  logger.info('Verifying Gmail API access...');
  await verifyGmailAccess(tokens.access_token, config.email_address);

  // Smoke test: search for recent emails to prove reading works
  logger.info('Testing email search...');
  const { createEmailReader } = await import('./email-reader');
  const reader = createEmailReader({
    clientId: config.client_id,
    clientSecret: secrets.client_secret,
    refreshToken: tokens.refresh_token,
  });

  const recent = await reader.searchEmails('newer_than:1d', 3);
  if (recent.length > 0) {
    logger.success(`Email search works — found ${recent.length} recent email(s):`);
    for (const email of recent) {
      logger.info(`  ${email.from}: ${email.subject}`);
    }
  } else {
    logger.success('Email search works (no emails in the last 24h)');
  }

  logger.success(`Gmail access verified for ${config.email_address}`);
  return { refresh_token: tokens.refresh_token };
}
