/**
 * Publishes the fixture site through whichever ingress is available.
 *
 * `private_web ?? public_web` with NO branching after it. That single line is a
 * requirement of the private_web spec ("the same consumer code can target
 * either ingress"), and the reason the contract reuses public_web's request
 * types rather than defining parallel ones. If this file ever needs an `if`,
 * the two capabilities have drifted.
 */

import { join } from 'node:path';
import { defineHook } from '@celilo/capabilities';
import type { HookLogger, PrivateWebCapability, PublicWebCapability } from '@celilo/capabilities';
import type { HelloPrivateBarConfig } from '../celilo/types';

const defaultSourceDir = join(import.meta.dir, '..', 'site');

export interface HelloPrivatePublishDeps {
  config: HelloPrivateBarConfig;
  logger: HookLogger;
  capabilities: { private_web?: PrivateWebCapability; public_web?: PublicWebCapability };
  sourceDir?: string;
}

export async function helloPrivatePublish(deps: HelloPrivatePublishDeps): Promise<void> {
  const { config, logger, capabilities } = deps;
  const sourceDir = deps.sourceDir ?? defaultSourceDir;

  const web = capabilities.private_web ?? capabilities.public_web;
  if (!web) {
    throw new Error(
      'no web ingress available — deploy caddy-internal (private_web) or caddy (public_web) first',
    );
  }

  const result = await web.publishStaticSite({ path: config.path, sourceDir });
  if (!result.success) {
    throw new Error(`hello-private-bar: failed to publish at ${config.path}`);
  }
  logger.success(
    `hello-private-bar: published ${result.filesUploaded} file(s) at ${web.defaultHostname}${config.path}`,
  );
}

export default defineHook<HelloPrivateBarConfig, ['private_web'], ['public_web'], 'on_install'>({
  hook: 'on_install',
  requires: ['private_web'],
  optional: ['public_web'],
  handler: async ({ config, logger, capabilities }) =>
    helloPrivatePublish({ config, logger, capabilities }),
});
