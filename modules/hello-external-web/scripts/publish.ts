import { join } from 'node:path';
import { defineHook } from '@celilo/capabilities';
import type { ExternalWebCapability, HookLogger } from '@celilo/capabilities';
import type { HelloExternalWebConfig } from '../celilo/types';

// scripts/ is one level below the module root, so the site is ../site
const defaultSourceDir = join(import.meta.dir, '..', 'site');

export interface ExternalPublishDeps {
  config: HelloExternalWebConfig;
  logger: HookLogger;
  capabilities: { external_web?: ExternalWebCapability };
  /** Overridable for tests so we can assert on the value without touching disk. */
  sourceDir?: string;
}

export async function externalPublish(deps: ExternalPublishDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const sourceDir = deps.sourceDir ?? defaultSourceDir;

  if (!capabilities.external_web) {
    throw new Error(
      'external_web capability not available — deploy an external_web provider ' +
        '(e.g. generic-cpanel-hosting-provider) first',
    );
  }

  logger.info(`Publishing at https://${config.domain}${config.route} from ${sourceDir}`);

  const result = await capabilities.external_web.publishStaticSite({
    path: config.route,
    sourceDir,
    hostname: config.domain,
  });

  if (!result.success) {
    throw new Error(`Failed to publish to ${config.domain}${config.route}`);
  }

  logger.success(`Published ${result.filesUploaded} file(s) to ${config.domain}${config.route}`);
}

export default defineHook<HelloExternalWebConfig, ['external_web'], [], 'on_install'>({
  hook: 'on_install',
  requires: ['external_web'],
  handler: async ({ config, logger, capabilities }) =>
    externalPublish({ config, logger, capabilities }),
});
