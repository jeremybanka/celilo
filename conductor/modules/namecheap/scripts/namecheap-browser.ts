/**
 * Shared Namecheap browser automation utilities
 *
 * Provides authenticated Namecheap browser sessions with:
 * - Cookie persistence (skip login on subsequent runs)
 * - Email verification via email_reader capability
 * - Debug mode (visible browser, extended timeouts)
 * - Screenshot capture on failure
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HookContext, HookLogger } from '../../../backend/src/hooks/types';

export interface EmailReaderInterface {
  waitForEmail(
    query: string,
    options?: {
      timeout?: number;
      interval?: number;
      after?: Date;
      onPoll?: (attempt: number, elapsedMs: number) => void;
    },
  ): Promise<{
    id: string;
    from: string;
    subject: string;
    body: { html?: string; text?: string };
  }>;
}

export interface NamecheapSession {
  page: Awaited<ReturnType<Awaited<ReturnType<typeof import('playwright')>>['chromium']['launch']>> extends { newPage: () => Promise<infer P> } ? P : never;
  browser: Awaited<ReturnType<Awaited<ReturnType<typeof import('playwright')>>['chromium']['launch']>>;
  browserContext: { cookies: () => Promise<unknown[]>; addCookies: (cookies: unknown[]) => Promise<void>; setDefaultTimeout: (ms: number) => void; newPage: () => Promise<unknown> };
  logger: HookLogger;
  cookiePath: string;
  screenshotDir: string;
  debug: boolean;
  close: () => Promise<void>;
  saveCookies: () => Promise<void>;
  screenshot: (name: string) => Promise<string | undefined>;
}

/**
 * Save browser cookies to disk
 */
async function saveCookiesToDisk(
  browserContext: NamecheapSession['browserContext'],
  cookiePath: string,
  logger: HookLogger,
): Promise<void> {
  try {
    const cookies = await browserContext.cookies();
    const domains = [
      ...new Set(
        cookies.map((c: { domain?: string }) => c.domain).filter(Boolean),
      ),
    ];
    writeFileSync(cookiePath, JSON.stringify(cookies, null, 2));
    logger.success(`Saved ${cookies.length} cookies to ${cookiePath}`);
    logger.info(`  Domains: ${domains.join(', ')}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`Failed to save cookies: ${msg}`);
  }
}

/**
 * Create an authenticated Namecheap browser session.
 *
 * Handles the full login flow:
 * 1. Try saved cookies first (instant if valid)
 * 2. Login with username/password
 * 3. Handle email verification if triggered (requires email_reader capability)
 * 4. Save cookies on success for future sessions
 *
 * Returns a session object with an authenticated page ready for navigation.
 */
export async function createAuthenticatedSession(
  context: HookContext,
): Promise<NamecheapSession> {
  const { chromium } = await import('playwright');
  const config = context.config as { username: string };
  const secrets = context.secrets as { password: string };
  const { logger } = context;
  const debug = context.debug as boolean;
  const screenshotDir = context.screenshotDir as string;
  const emailReader = context.capabilities?.email_reader as
    | EmailReaderInterface
    | undefined;

  const cookiePath = join(screenshotDir, '..', 'cookies.json');

  if (debug) {
    logger.info('Debug mode: launching visible browser');
  }
  if (emailReader) {
    logger.info('Email reader available — can handle verification emails');
  }

  const browser = await chromium.launch({ headless: !debug });
  const browserContext =
    browser.contexts()[0] || (await browser.newContext());

  if (debug) {
    browserContext.setDefaultTimeout(300_000);
  }

  // Helper functions bound to this session
  const session: NamecheapSession = {
    page: null as unknown as NamecheapSession['page'], // Set after authentication
    browser,
    browserContext,
    logger,
    cookiePath,
    screenshotDir,
    debug,
    close: async () => {
      await browser.close().catch(() => {});
    },
    saveCookies: async () => {
      await saveCookiesToDisk(browserContext, cookiePath, logger);
    },
    screenshot: async (name: string) => {
      try {
        const path = join(screenshotDir, `${name}.png`);
        await session.page.screenshot({ path, fullPage: true });
        logger.info(`Screenshot saved: ${path}`);
        return path;
      } catch {
        return undefined;
      }
    },
  };

  // Try to load saved cookies
  logger.info(`Cookie path: ${cookiePath}`);
  if (existsSync(cookiePath)) {
    try {
      const savedCookies = JSON.parse(readFileSync(cookiePath, 'utf-8'));
      const domains = [
        ...new Set(
          savedCookies
            .map((c: { domain?: string }) => c.domain)
            .filter(Boolean),
        ),
      ];
      logger.info(
        `Injecting ${savedCookies.length} cookies (domains: ${domains.join(', ')})`,
      );
      await browserContext.addCookies(savedCookies);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`Could not load saved cookies: ${msg}`);
    }
  } else {
    logger.info('No saved cookies found — will do full login');
  }

  const page = (await browserContext.newPage()) as NamecheapSession['page'];
  session.page = page;

  // Test saved session
  if (existsSync(cookiePath)) {
    logger.info('Testing saved session...');
    await page.goto('https://ap.www.namecheap.com/', {
      timeout: 15000,
      waitUntil: 'domcontentloaded',
    });
    const testUrl = page.url();
    logger.info(`Session test URL: ${testUrl}`);

    if (
      testUrl.includes('ap.www.namecheap.com') &&
      !testUrl.includes('/login') &&
      !testUrl.includes('/twofa')
    ) {
      logger.success('Saved session is still valid — skipping login');
      await session.saveCookies();
      return session;
    }
    logger.info('Saved session expired, logging in fresh');
  }

  // Full login flow
  logger.info('Loading Namecheap login page...');
  await page.goto('https://www.namecheap.com/myaccount/login/', {
    timeout: 30000,
    waitUntil: 'domcontentloaded',
  });

  logger.info('Waiting for login form...');
  await page.waitForSelector('input.nc_username', {
    state: 'visible',
    timeout: 8000,
  });

  logger.info(`Entering credentials for ${config.username}...`);
  // Use type() instead of fill() to trigger input/change events
  // that Namecheap's validateLogin() JS listens for to enable the submit button
  const usernameInput = await page.$('input.nc_username');
  const passwordInput = await page.$('input.nc_password');
  if (!usernameInput || !passwordInput) {
    throw new Error('Could not find username or password input fields');
  }
  await usernameInput.click();
  await usernameInput.fill('');
  await page.keyboard.type(config.username, { delay: 20 });
  await passwordInput.click();
  await passwordInput.fill('');
  await page.keyboard.type(secrets.password, { delay: 20 });

  // Wait for submit button to become enabled (validation JS runs after typing)
  logger.info('Waiting for login form validation...');
  await page.waitForSelector(
    'input[type="submit"]:not([disabled]), button[type="submit"]:not([disabled]), button.nc_login_btn:not([disabled])',
    { timeout: 5000 },
  ).catch(() => {
    logger.warn('Submit button still disabled after 5s — clicking with force');
  });

  const submitTime = new Date();
  const loginUrl = page.url();

  logger.info('Submitting login...');
  const [_nav] = await Promise.all([
    page
      .waitForNavigation({ timeout: 15000, waitUntil: 'domcontentloaded' })
      .catch(() => null),
    page.click(
      'button.nc_login_btn, input[type="submit"], button[type="submit"]',
      { force: true }, // Force click even if still disabled (as fallback)
    ),
  ]);

  const currentUrl = page.url();
  const navigated = currentUrl !== loginUrl;
  logger.info(`URL after login: ${currentUrl} (navigated: ${navigated})`);

  // Check for login error
  if (!navigated || currentUrl.includes('/login')) {
    const errorEl = await page.$(
      '.nc_error, .error-message, .alert-danger',
    );
    if (errorEl) {
      const errorText = await errorEl.textContent();
      await session.close();
      throw new Error(
        `Invalid Namecheap credentials.${errorText ? ` Server said: "${errorText.trim()}"` : ''}\nPlease check your username and password.`,
      );
    }

    if (!navigated) {
      const pageContent = await page.content();
      if (
        pageContent.includes('verification') ||
        pageContent.includes('verify') ||
        pageContent.includes('check your email')
      ) {
        await handleEmailVerification(
          session,
          emailReader,
          config.username,
          submitTime,
        );
        return session;
      }

      await session.close();
      throw new Error('Login did not succeed — page did not navigate.');
    }
  }

  // Check where we landed
  if (currentUrl.includes('/dashboard') || currentUrl.includes('ap.www.namecheap.com')) {
    logger.success('Login successful');
    await session.saveCookies();
    return session;
  }

  if (
    currentUrl.includes('/twofa') ||
    currentUrl.includes('/2fa') ||
    currentUrl.includes('/device') ||
    currentUrl.includes('/security') ||
    currentUrl.includes('/verify')
  ) {
    logger.info('Detected 2FA/device verification page');
    await handleEmailVerification(
      session,
      emailReader,
      config.username,
      submitTime,
    );
    return session;
  }

  if (
    currentUrl.includes('/myaccount') &&
    !currentUrl.includes('/login')
  ) {
    logger.success('Login successful');
    await session.saveCookies();
    return session;
  }

  await session.close();
  throw new Error(
    `Login redirected to unexpected page: ${currentUrl}\n` +
      'This may indicate a CAPTCHA or other challenge.',
  );
}

/**
 * Handle Namecheap's email verification flow
 */
async function handleEmailVerification(
  session: NamecheapSession,
  emailReader: EmailReaderInterface | undefined,
  username: string,
  submitTime: Date,
): Promise<void> {
  const { page, logger } = session;

  logger.warn('Namecheap requires email verification (untrusted browser)');

  if (!emailReader) {
    await session.close();
    throw new Error(
      'Namecheap requires email verification for this browser, but the email_reader capability is not available.\n\n' +
        'Options:\n' +
        '  1. Deploy the gmail module first for automatic email verification:\n' +
        '       conductor module import modules/gmail\n' +
        '       conductor module deploy gmail\n' +
        '     Then re-deploy namecheap.\n\n' +
        '  2. Provide your API key manually (create at https://ap.www.namecheap.com/settings/tools/apiaccess/):\n' +
        '       conductor module config set namecheap api_key <your-key>',
    );
  }

  logger.info('Waiting for Namecheap verification email...');
  const email = await emailReader.waitForEmail(
    'from:namecheap.com subject:(confirmation OR verification OR security)',
    {
      after: submitTime,
      timeout: 120000,
      interval: 5000,
      onPoll: (attempt: number, elapsedMs: number) => {
        logger.info(
          `Polling for verification email... (attempt ${attempt}, ${Math.round(elapsedMs / 1000)}s elapsed)`,
        );
      },
    },
  );

  logger.info(`Verification email received: ${email.subject}`);

  // Extract verification code
  const body = email.body.html || email.body.text || '';
  const stripped = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');

  const codeMatch =
    stripped.match(/minutes:\s*([a-zA-Z0-9]{4,8})\s/i) ||
    stripped.match(/code[^a-zA-Z0-9]{0,200}:\s*([a-zA-Z0-9]{4,8})\s/i) ||
    stripped.match(/verification[^a-zA-Z0-9]{0,100}([a-zA-Z0-9]{6})\s/i);

  if (!codeMatch) {
    logger.warn('Could not extract verification code from email body');
    const codeIdx = stripped.toLowerCase().indexOf('code');
    if (codeIdx >= 0) {
      logger.info(
        `Email context: ...${stripped.substring(Math.max(0, codeIdx - 30), codeIdx + 80)}...`,
      );
    }
    await session.close();
    throw new Error('Could not extract verification code from email.');
  }

  const code = codeMatch[1];
  logger.info(`Found verification code: ${code}`);

  // Enter code
  const codeInput = await page.$(
    '#codeInput, input[data-ncid="verification-devicecode"], input[placeholder*="verification code"]',
  );
  if (!codeInput) {
    await session.screenshot('no-code-input');
    await session.close();
    throw new Error('Could not find verification code input field.');
  }

  await codeInput.fill(code);
  await page.waitForTimeout(500);

  // Submit code
  await page
    .waitForSelector('button[data-ncid="continue"]:visible', {
      timeout: 5000,
    })
    .catch(() => null);
  const submitBtn =
    (await page.$('button[data-ncid="continue"]:visible')) ||
    (await page.$('button.gb-btn--primary[type="submit"]:visible'));

  if (!submitBtn) {
    await session.screenshot('no-submit-button');
    await session.close();
    throw new Error('Could not find submit button for verification code.');
  }

  await submitBtn.scrollIntoViewIfNeeded();
  logger.info('Submitting verification code...');

  const [_nav] = await Promise.all([
    page
      .waitForNavigation({ timeout: 15000, waitUntil: 'domcontentloaded' })
      .catch(() => null),
    submitBtn.click(),
  ]);

  await page.waitForTimeout(3000);

  const postUrl = page.url();
  logger.info(`URL after verification: ${postUrl}`);

  if (
    postUrl.includes('/dashboard') ||
    postUrl.includes('ap.www.namecheap.com') ||
    (postUrl.includes('/myaccount') &&
      !postUrl.includes('/login') &&
      !postUrl.includes('/twofa'))
  ) {
    await session.saveCookies();
    logger.success('Email verification completed — login successful');
    return;
  }

  // Check for rejection
  const content = await page.content();
  const visibleText = content
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .toLowerCase();

  if (
    visibleText.includes('invalid code') ||
    visibleText.includes('expired') ||
    visibleText.includes('incorrect code')
  ) {
    await session.close();
    throw new Error(
      'Verification code was rejected (may have expired). Try deploying again.',
    );
  }

  await session.screenshot('post-verification');
  await session.close();
  throw new Error(
    `Verification code submitted but login state unclear (URL: ${postUrl}).`,
  );
}
