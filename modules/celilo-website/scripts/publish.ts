import { defineHook } from '@celilo/capabilities';
import { join } from 'node:path';
import type { HookLogger, PublicWebCapability } from '@celilo/capabilities';
import type { CeliloWebsiteConfig } from '../celilo/types';

// scripts/ is one level below the module root, so dist/ is ../site/dist
const defaultDistDir = join(import.meta.dir, '..', 'site', 'dist');

export interface WebsitePublishDeps {
  config: CeliloWebsiteConfig;
  logger: HookLogger;
  capabilities: { public_web?: PublicWebCapability };
  /** Overridable for tests so we can assert on the value without touching disk. */
  distDir?: string;
}

export async function websitePublish(deps: WebsitePublishDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const distDir = deps.distDir ?? defaultDistDir;

  if (!capabilities.public_web) {
    throw new Error('public_web capability not available — deploy a Caddy module first');
  }

  const domain = config.domain || 'celilo.computer';

  logger.info(`Publishing ${domain} from ${distDir}`);

  const result = await capabilities.public_web.publishStaticSite({
    path: '/',
    sourceDir: distDir,
    customDomain: domain,
  });

  if (!result.success) {
    throw new Error(`Failed to publish static site to ${domain}`);
  }

  logger.success(`Published ${result.filesUploaded} files to ${domain}`);
}

export default defineHook<
  CeliloWebsiteConfig,
  [],
  ['public_web', 'dns_registrar'],
  'on_install'
>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'dns_registrar'],
  handler: async ({ config, logger, capabilities }) =>
    websitePublish({ config, logger, capabilities }),
});
