/**
 * Namecheap API Access Setup Hook (container_created)
 *
 * Runs after infrastructure (e.g., dns-external VPS) is created.
 * Uses saved cookies from the validate_config login session to make
 * direct API calls (no Playwright needed):
 * 1. Enable API access (returns API key)
 * 2. Whitelist the VPS IP address
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HookContext } from '../../../backend/src/hooks/types';
import { createAuthenticatedSession } from './namecheap-browser';

const NC_API_BASE = 'https://ap.www.namecheap.com/api/v1/ncpl/apiaccess/ui';

interface SetupOutputs {
  api_key: string;
}

interface NcApiResponse {
  __type: string;
  ApiKey?: string | null;
  Warnings: unknown[];
  Errors: Array<{ Message: string }>;
  Success: boolean;
}

/**
 * Build a cookie header string from saved Playwright cookies
 */
function buildCookieHeader(
  cookies: Array<{ name: string; value: string; domain?: string }>,
  requestDomain: string,
): string {
  return cookies
    .filter((c) => {
      // Cookie domain ".www.namecheap.com" matches "ap.www.namecheap.com"
      const cookieDomain = c.domain?.replace(/^\./, '') || '';
      return requestDomain === cookieDomain || requestDomain.endsWith(`.${cookieDomain}`);
    })
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

/**
 * Extract the CSRF token from saved cookies
 */
function extractCsrfToken(
  cookies: Array<{ name: string; value: string }>,
): string | undefined {
  return cookies.find((c) => c.name === 'x-ncpl-csrf')?.value;
}

/**
 * Make an authenticated API call to Namecheap's internal API
 */
async function ncApiCall(
  endpoint: string,
  body: Record<string, unknown>,
  cookies: Array<{ name: string; value: string; domain?: string }>,
  logger: HookContext['logger'],
): Promise<NcApiResponse> {
  const cookieHeader = buildCookieHeader(cookies, 'ap.www.namecheap.com');
  const csrfToken = extractCsrfToken(cookies);

  if (!csrfToken) {
    throw new Error('No CSRF token found in cookies. Re-deploy namecheap to refresh session.');
  }

  const headers: Record<string, string> = {
    accept: '*/*',
    'content-type': 'application/json',
    origin: 'https://ap.www.namecheap.com',
    referer: 'https://ap.www.namecheap.com/settings/tools/apiaccess/',
    cookie: cookieHeader,
    'x-ncpl-rcsrf': csrfToken,
  };

  logger.info(`API call: ${endpoint}`);
  const response = await fetch(`${NC_API_BASE}/${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(`Namecheap API returned HTTP ${response.status}: ${await response.text()}`);
  }

  const data = (await response.json()) as NcApiResponse;

  if (!data.Success) {
    const errors = data.Errors.map((e) => e.Message).join('; ');
    // "API access is already enabled" is not a real error
    if (errors.includes('already enabled')) {
      logger.info('API access is already enabled');
      return data;
    }
    throw new Error(`Namecheap API error: ${errors}`);
  }

  return data;
}

export default async function setupApiAccess(
  context: HookContext,
): Promise<SetupOutputs> {
  const vps_ip = context.vps_ip as string;
  const secrets = context.secrets as { password: string };
  const { logger } = context;
  const screenshotDir = context.screenshotDir as string;
  const cookiePath = join(screenshotDir, '..', 'cookies.json');

  // Load saved cookies from the validate_config login session
  if (!existsSync(cookiePath)) {
    throw new Error(
      'No saved session cookies found. Deploy namecheap first to create a login session:\n' +
        '  conductor plugin deploy namecheap',
    );
  }

  let cookies: Array<{ name: string; value: string; domain?: string }>;
  try {
    cookies = JSON.parse(readFileSync(cookiePath, 'utf-8'));
    logger.info(`Loaded ${cookies.length} cookies from saved session`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to load cookies: ${msg}`);
  }

  // Step 1: Enable API access (returns API key)
  // If cookies are expired (401), refresh via Playwright login and retry
  logger.info('Enabling API access...');
  let onResponse: NcApiResponse;
  try {
    onResponse = await ncApiCall('On', { password: secrets.password }, cookies, logger);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('401') || msg.includes('Unauthorized')) {
      logger.warn('Session expired. Logging in to refresh cookies...');
      const session = await createAuthenticatedSession(context);
      await session.close();

      // Reload refreshed cookies
      cookies = JSON.parse(readFileSync(cookiePath, 'utf-8'));
      logger.info(`Reloaded ${cookies.length} fresh cookies`);
      onResponse = await ncApiCall('On', { password: secrets.password }, cookies, logger);
    } else {
      throw error;
    }
  }

  let apiKey = onResponse.ApiKey;

  if (!apiKey) {
    // API was already enabled — we need to get the key another way.
    // The "On" endpoint returns null ApiKey when already enabled.
    // Turn it off and back on to get the key.
    logger.info('API already enabled but key not returned. Toggling to retrieve key...');
    await ncApiCall('Off', { password: secrets.password }, cookies, logger);
    const retryResponse = await ncApiCall('On', { password: secrets.password }, cookies, logger);
    apiKey = retryResponse.ApiKey;

    if (!apiKey) {
      throw new Error(
        'Could not retrieve API key from Namecheap after toggling API access.\n' +
          'Please check your Namecheap account manually at:\n' +
          'https://ap.www.namecheap.com/settings/tools/apiaccess/',
      );
    }
  }

  logger.success(`API key: ${apiKey.substring(0, 8)}...`);

  // Step 2: Whitelist the VPS IP address
  logger.info(`Whitelisting VPS IP: ${vps_ip}...`);
  try {
    await ncApiCall(
      'AddIpAddress',
      {
        accountPassword: secrets.password,
        name: `conductor-${vps_ip}`,
        ipAddress: vps_ip,
      },
      cookies,
      logger,
    );
    logger.success(`VPS IP ${vps_ip} whitelisted`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('already') || msg.includes('exists')) {
      logger.info(`VPS IP ${vps_ip} already whitelisted`);
    } else {
      throw new Error(`Failed to whitelist VPS IP: ${msg}`);
    }
  }

  logger.success('Namecheap API access configured');
  return { api_key: apiKey };
}
