/**
 * Namecheap API Access Setup Hook (container_created)
 *
 * Runs after infrastructure (e.g., dns-external VPS) is created.
 * Uses shared authenticated session to:
 * 1. Retrieve the API key from Namecheap's API access page
 * 2. Whitelist the VPS IP address for API access
 */

import type { HookContext } from '../../../backend/src/hooks/types';
import { createAuthenticatedSession } from './namecheap-browser';

interface SetupOutputs {
  api_key: string;
}

export default async function setupApiAccess(
  context: HookContext,
): Promise<SetupOutputs> {
  const vps_ip = context.vps_ip as string;
  const { logger } = context;

  const session = await createAuthenticatedSession(context);
  const { page } = session;

  try {
    // Navigate to API access settings
    logger.info('Navigating to API settings...');
    await page.goto(
      'https://ap.www.namecheap.com/settings/tools/apiaccess/',
      { timeout: 15000, waitUntil: 'domcontentloaded' },
    );

    // Check if API access is enabled
    const apiEnabled = await page.$('[data-api-enabled="true"]');
    if (!apiEnabled) {
      await session.close();
      throw new Error(
        'Namecheap API access is not enabled.\n' +
          'Please enable it at: https://ap.www.namecheap.com/settings/tools/apiaccess/\n' +
          'Note: API access requires account balance or recent purchases.',
      );
    }

    // Retrieve existing API key
    logger.info('Retrieving API key...');
    const apiKeyElement = await page.$('#apikey-value, [data-apikey]');
    let apiKey: string | undefined;
    if (apiKeyElement) {
      const text = await apiKeyElement.textContent();
      apiKey = text?.trim();
    }

    if (!apiKey) {
      await session.screenshot('no-api-key');
      await session.close();
      throw new Error(
        'Could not retrieve API key from Namecheap.\n' +
          'Please verify API access is enabled and an API key exists at:\n' +
          'https://ap.www.namecheap.com/settings/tools/apiaccess/',
      );
    }

    logger.info(`API key retrieved: ${apiKey.substring(0, 8)}...`);

    // Whitelist the VPS IP address
    logger.info(`Whitelisting VPS IP: ${vps_ip}...`);
    await page.goto(
      'https://ap.www.namecheap.com/settings/tools/apiaccess/whitelisted-ips',
      { timeout: 15000, waitUntil: 'domcontentloaded' },
    );

    // Check if IP is already whitelisted
    const pageContent = await page.content();
    if (pageContent.includes(vps_ip)) {
      logger.info(`VPS IP ${vps_ip} already whitelisted`);
    } else {
      const addButton = await page.$(
        '[data-action="add-ip"], #add-ip-btn, .add-ip',
      );
      if (addButton) {
        await addButton.click();
        const ipInput = await page.$(
          'input[name="ip"], #ip-address, input[placeholder*="IP"]',
        );
        if (ipInput) {
          await ipInput.fill(vps_ip);
          const saveButton = await page.$(
            '[data-action="save"], #save-btn, button[type="submit"]',
          );
          if (saveButton) {
            await saveButton.click();
            await page.waitForLoadState('networkidle');
            logger.success(`VPS IP ${vps_ip} whitelisted`);
          }
        }
      } else {
        logger.warn(
          `Could not find IP whitelist controls. Please manually whitelist ${vps_ip} at:\n` +
            'https://ap.www.namecheap.com/settings/tools/apiaccess/whitelisted-ips',
        );
      }
    }

    await session.saveCookies();
    await session.close();
    logger.success('Namecheap API access configured');

    return { api_key: apiKey };
  } catch (error) {
    await session.screenshot('setup-api-access-failure');
    await session.close();
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to configure Namecheap API access: ${message}`);
  }
}
