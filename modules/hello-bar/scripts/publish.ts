import { join } from 'node:path';
import { defineHook } from '@celilo/capabilities';
import type { HookLogger, PublicWebCapability } from '@celilo/capabilities';
import type { HelloBarConfig } from '../celilo/types';

// scripts/ is one level below the module root, so the site is ../site
const defaultSourceDir = join(import.meta.dir, '..', 'site');

export interface HelloPublishDeps {
  config: HelloBarConfig;
  logger: HookLogger;
  capabilities: { public_web?: PublicWebCapability };
  /** Overridable for tests so we can assert on the value without touching disk. */
  sourceDir?: string;
}

export async function helloPublish(deps: HelloPublishDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const sourceDir = deps.sourceDir ?? defaultSourceDir;

  if (!capabilities.public_web) {
    throw new Error('public_web capability not available — deploy a Caddy module first');
  }

  const hostname = config.domain;
  const path = config.path;

  logger.info(`Publishing hello-bar at https://${hostname}${path} from ${sourceDir}`);

  const result = await capabilities.public_web.publishStaticSite({
    path,
    sourceDir,
    hostname,
  });

  if (!result.success) {
    throw new Error(`Failed to publish hello-bar to ${hostname}${path}`);
  }

  logger.success(`Published ${result.filesUploaded} file(s) to ${hostname}${path}`);
}

export default defineHook<HelloBarConfig, [], ['public_web', 'dns_registrar'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['public_web', 'dns_registrar'],
  handler: async ({ config, logger, capabilities }) =>
    helloPublish({ config, logger, capabilities }),
});
