import { defineHook } from '@celilo/capabilities';
import { join } from 'node:path';
import type { CeliloWebsiteConfig } from '../celilo/types';

// scripts/ is one level below the module root, so dist/ is ../site/dist
const distDir = join(import.meta.dir, '..', 'site', 'dist');

export default defineHook<CeliloWebsiteConfig, [], ['public_web', 'dns_registrar'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'dns_registrar'],
  handler: async ({ config, logger, capabilities }) => {
    if (!capabilities.public_web) {
      throw new Error(
        'public_web capability not available — deploy a Caddy module first',
      );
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
  },
});
