/**
 * Gmail Poll Test Hook
 *
 * Tests both search and polling in isolation.
 * Run with: celilo hook run gmail test_poll --debug
 * Or with: celilo hook run gmail test_poll -- query="from:someone" wait=true
 */

import type { HookContext } from '@celilo/capabilities';
import { createEmailReader } from './email-reader';

export default async function testPoll(context: HookContext): Promise<Record<string, unknown>> {
  const config = context.config as { client_id: string };
  const secrets = context.secrets as {
    client_secret: string;
    refresh_token: string;
  };
  const { logger } = context;
  const query = (context.query as string) || 'newer_than:1d';
  const shouldWait = (context.wait as string) === 'true';

  if (!secrets.refresh_token) {
    throw new Error('No refresh token. Redeploy gmail module.');
  }

  logger.info(`Creating email reader with client_id=${config.client_id.substring(0, 15)}...`);
  logger.info(`refresh_token present: ${!!secrets.refresh_token}`);

  const reader = createEmailReader({
    clientId: config.client_id,
    clientSecret: secrets.client_secret,
    refreshToken: secrets.refresh_token,
  });

  // Test 1: Basic search
  logger.info(`--- Test 1: searchEmails("${query}") ---`);
  try {
    const results = await reader.searchEmails(query, 5);
    logger.success(`Found ${results.length} email(s):`);
    for (const email of results) {
      logger.info(`  [${email.id}] ${email.date.toISOString().slice(0, 16)} | ${email.from}`);
      logger.info(`    Subject: ${email.subject}`);
    }

    // Test 1b: Get body of first email
    if (results.length > 0) {
      logger.info(`--- Test 1b: getEmailBody("${results[0].id}") ---`);
      const body = await reader.getEmailBody(results[0].id);
      logger.info(`  Has HTML: ${!!body.html} (${body.html?.length || 0} chars)`);
      logger.info(`  Has text: ${!!body.text} (${body.text?.length || 0} chars)`);
      if (body.text) {
        logger.info(`  First 500 chars: ${body.text.substring(0, 500).replace(/\n/g, ' ')}`);
      }
      if (body.html) {
        // Strip HTML tags to get readable text
        const stripped = body.html
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

        // Look for verification code patterns:
        // 1. Large/bold text that's just digits (usually styled prominently)
        const boldCodeMatch = body.html.match(
          /(?:font-size:\s*\d{2,}px|font-weight:\s*(?:bold|[6-9]\d{2})|class="[^"]*code[^"]*")[^>]*>[\s]*(\d{4,8})[\s]*</i,
        );
        if (boldCodeMatch) {
          logger.info(`  Verification code (styled): ${boldCodeMatch[1]}`);
        }

        // 2. Text near "code", "verification", "confirm"
        const contextMatch = stripped.match(
          /(?:code|verification|confirm)[^a-zA-Z]{0,30}(\d{4,8})/i,
        );
        if (contextMatch) {
          logger.info(`  Verification code (context): ${contextMatch[1]}`);
        }

        // 3. Standalone large numbers not likely dates/zip codes
        const allNumbers = stripped.match(/\b(\d{4,8})\b/g) || [];
        const filtered = allNumbers.filter((n) => {
          const num = Number.parseInt(n);
          // Filter out likely years, zip codes, css values
          return num >= 1000 && num <= 99999999 && num !== 2026 && num !== 2025 && n.length <= 6;
        });
        if (filtered.length > 0) {
          logger.info(`  Candidate codes: ${filtered.join(', ')}`);
        }

        // Show text around "code" keyword for manual inspection
        const codeIdx = stripped.toLowerCase().indexOf('code');
        if (codeIdx >= 0) {
          const context = stripped.substring(Math.max(0, codeIdx - 50), codeIdx + 100);
          logger.info(`  Context around "code": ...${context}...`);
        }
      }
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`searchEmails failed: ${msg}`);
    throw error;
  }

  // Test 2: Polling (if requested)
  if (shouldWait) {
    logger.info('--- Test 2: waitForEmail (polling) ---');
    logger.info('Send yourself an email NOW. Waiting up to 60s...');

    const startTime = new Date();

    try {
      const email = await reader.waitForEmail(query, {
        after: startTime,
        timeout: 60000,
        interval: 5000,
        onPoll: (attempt: number, elapsedMs: number) => {
          logger.info(`  Poll attempt ${attempt} (${Math.round(elapsedMs / 1000)}s elapsed)...`);
        },
      });

      logger.success(`Got email: ${email.subject} from ${email.from}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`waitForEmail failed: ${msg}`);
    }
  } else {
    logger.info('Skipping poll test (pass wait=true to enable)');
  }

  return { tested: true };
}
