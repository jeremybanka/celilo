/**
 * Gmail Email Reader - Capability Functions
 *
 * Provides email reading functions that other modules can consume
 * via the email_reader capability. Uses Gmail API with OAuth2.
 */

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export interface EmailSummary {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  snippet: string;
  date: Date;
}

export interface EmailBody {
  html?: string;
  text?: string;
}

export interface Email extends EmailSummary {
  body: EmailBody;
}

export interface WaitOptions {
  /** Maximum time to wait in milliseconds (default: 120000 — 2 minutes) */
  timeout?: number;
  /** Polling interval in milliseconds (default: 5000 — 5 seconds) */
  interval?: number;
  /** Only consider emails received after this timestamp */
  after?: Date;
  /** Called on each poll attempt (for logging/keepalive) */
  onPoll?: (attempt: number, elapsedMs: number) => void;
}

interface GmailCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

interface TokenCache {
  accessToken: string;
  expiresAt: number;
}

let tokenCache: TokenCache | null = null;

/**
 * Get a valid access token, refreshing if needed
 */
async function getAccessToken(creds: GmailCredentials): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.expiresAt - 60_000) {
    return tokenCache.accessToken;
  }

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Token refresh failed (${response.status}): ${error}`);
  }

  const data = (await response.json()) as { access_token: string; expires_in: number };
  tokenCache = {
    accessToken: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };

  return data.access_token;
}

/**
 * Make an authenticated Gmail API request
 */
async function gmailFetch(
  creds: GmailCredentials,
  path: string,
  params?: Record<string, string | string[]>,
): Promise<unknown> {
  const token = await getAccessToken(creds);
  const url = new URL(`${GMAIL_API_BASE}/users/me/${path}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (Array.isArray(value)) {
        for (const v of value) {
          url.searchParams.append(key, v);
        }
      } else {
        url.searchParams.set(key, value);
      }
    }
  }

  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Gmail API error (${response.status}): ${error}`);
  }

  return response.json();
}

/**
 * Parse email headers from Gmail API message format
 */
function parseHeaders(headers: Array<{ name: string; value: string }>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const header of headers) {
    result[header.name.toLowerCase()] = header.value;
  }
  return result;
}

/**
 * Decode base64url-encoded email body
 */
function decodeBase64Url(data: string): string {
  const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(base64, 'base64').toString('utf-8');
}

/**
 * Extract body parts from a Gmail message
 */
function extractBody(payload: {
  mimeType?: string;
  body?: { data?: string };
  parts?: Array<{ mimeType?: string; body?: { data?: string }; parts?: unknown[] }>;
}): EmailBody {
  const result: EmailBody = {};

  if (payload.body?.data) {
    const decoded = decodeBase64Url(payload.body.data);
    if (payload.mimeType === 'text/html') {
      result.html = decoded;
    } else if (payload.mimeType === 'text/plain') {
      result.text = decoded;
    }
  }

  if (payload.parts) {
    for (const part of payload.parts) {
      if (part.mimeType === 'text/html' && part.body?.data) {
        result.html = decodeBase64Url(part.body.data);
      } else if (part.mimeType === 'text/plain' && part.body?.data) {
        result.text = decodeBase64Url(part.body.data);
      } else if (part.parts) {
        // Nested multipart
        const nested = extractBody(part as typeof payload);
        if (nested.html) result.html = nested.html;
        if (nested.text) result.text = nested.text;
      }
    }
  }

  return result;
}

/**
 * Create an email reader instance with the given credentials
 */
export function createEmailReader(creds: GmailCredentials) {
  return {
    /**
     * Search for emails matching a Gmail search query
     */
    async searchEmails(query: string, maxResults = 5): Promise<EmailSummary[]> {
      const listResult = (await gmailFetch(creds, 'messages', {
        q: query,
        maxResults: String(maxResults),
      })) as { messages?: Array<{ id: string; threadId: string }> };

      if (!listResult.messages || listResult.messages.length === 0) {
        return [];
      }

      const summaries: EmailSummary[] = [];
      for (const msg of listResult.messages) {
        const full = (await gmailFetch(creds, `messages/${msg.id}`, {
          format: 'metadata',
          metadataHeaders: ['From', 'Subject', 'Date'],
        })) as {
          id: string;
          threadId: string;
          snippet: string;
          internalDate?: string;
          payload?: { headers?: Array<{ name: string; value: string }> };
        };

        const headers = parseHeaders(full.payload?.headers || []);
        summaries.push({
          id: full.id,
          threadId: full.threadId,
          from: headers.from || '',
          subject: headers.subject || '',
          snippet: full.snippet || '',
          date: full.internalDate
            ? new Date(Number(full.internalDate))
            : new Date(headers.date || 0),
        });
      }

      return summaries;
    },

    /**
     * Wait for an email matching the query to arrive
     */
    async waitForEmail(query: string, options: WaitOptions = {}): Promise<Email> {
      const timeout = options.timeout ?? 120_000;
      const interval = options.interval ?? 5_000;
      const after = options.after ?? new Date(Date.now() - 300_000);

      // Back up the 'after' time by 5 minutes to handle clock skew / processing delay
      const adjustedAfter = new Date(after.getTime() - 300_000);
      const epochSeconds = Math.floor(adjustedAfter.getTime() / 1000);

      // Use a broad time-only query first, then filter matches client-side
      const timeQuery = 'newer_than:10m';
      const verbose = process.env.CELILO_DEBUG === '1';
      const debugLog = verbose
        ? (msg: string) => process.stderr.write(`[email-reader] ${msg}\n`)
        : (_msg: string) => {};

      const startTime = Date.now();
      const deadline = startTime + timeout;
      let attempt = 0;
      const seenIds = new Set<string>();

      while (Date.now() < deadline) {
        attempt++;
        options.onPoll?.(attempt, Date.now() - startTime);

        // Fetch recent emails (broad query)
        const allRecent = await this.searchEmails(timeQuery, 10);
        debugLog(`attempt ${attempt}: found ${allRecent.length} recent email(s)`);

        for (const email of allRecent) {
          if (seenIds.has(email.id)) continue;
          seenIds.add(email.id);
          debugLog(`  NEW: [${email.id}] ${email.from} — "${email.subject}"`);
        }

        // Now check with the actual query
        const matchQuery = `${query} after:${epochSeconds}`;
        const matches = await this.searchEmails(matchQuery, 1);
        debugLog(`  Matched "${query}": ${matches.length} result(s)`);
        if (matches.length > 0) {
          debugLog(
            `  MATCH FOUND: [${matches[0].id}] ${matches[0].from} — "${matches[0].subject}"`,
          );
          const body = await this.getEmailBody(matches[0].id);
          return { ...matches[0], body };
        }
        await new Promise((resolve) => setTimeout(resolve, interval));
      }

      throw new Error(
        `Timed out waiting for email matching "${query}" (waited ${Math.round(timeout / 1000)}s)`,
      );
    },

    /**
     * Get the full body of an email by message ID
     */
    async getEmailBody(messageId: string): Promise<EmailBody> {
      const message = (await gmailFetch(creds, `messages/${messageId}`, {
        format: 'full',
      })) as {
        payload: {
          mimeType?: string;
          body?: { data?: string };
          parts?: Array<{ mimeType?: string; body?: { data?: string }; parts?: unknown[] }>;
        };
      };

      return extractBody(message.payload);
    },
  };
}
