/**
 * celilo-apt-repo — on_install hook.
 *
 * Runs after the Ansible role has installed reprepro + the
 * apt-publish Bun server inside the LXC. Remaining work:
 *
 *   1. Register the apt-repo's public FQDN with the dns_registrar
 *      capability so apt.celilo.computer resolves to the firewall's
 *      external IP.
 *   2. Register a reverse_proxy route on the public_web capability
 *      so https://apt.celilo.computer/ → http://<container_ip>:<internal_port>.
 *      Caddy handles HTTPS termination + the routing.
 *
 * The apt_publish capability declared in manifest.yml is wired
 * automatically by the framework — modules don't have to do anything
 * special to expose it. Consumers (celilo-mgmt's build-bus handler)
 * receive `endpoint` + `upload_token` via the resolved capability.
 */

import { defineHook } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsRegistrarCapability,
  HookLogger,
  PublicWebCapability,
} from '@celilo/capabilities';
import type { CeliloAptRepoConfig } from '../celilo/types';

export interface AptRepoSetupDeps {
  config: CeliloAptRepoConfig;
  /** The module's deployed system(s); the apt-repo deploys exactly one. */
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: {
    public_web: PublicWebCapability;
    dns_registrar: DnsRegistrarCapability;
  };
}

export async function aptRepoSetup(deps: AptRepoSetupDeps): Promise<void> {
  const { config, systems, logger, capabilities } = deps;

  // The apt-repo's own container — its CIDR-stripped IPv4 is Caddy's
  // reverse-proxy targetHost (openspec/specs/module-systems-addressing/spec.md).
  const self = systems[0];
  if (!self) {
    throw new Error('celilo-apt-repo on_install: no deployed system recorded for the container');
  }
  const containerIp = self.ipv4_address;

  // Caddy reverse-proxy route: apt.celilo.computer → container:port.
  //
  // We do NOT call dns_registrar.registerHost ourselves. The
  // `public_web.register_route` call below threads the hostname
  // through caddy's `managed_hostname` machinery, which handles
  // both adding the FQDN to Caddy's served set AND triggering the
  // public-DNS A-record registration with the firewall's external
  // IP. Calling dns_registrar directly here would either duplicate
  // caddy's work or — worse — clobber the right IP with the
  // namecheap sim's 0.0.0.0 sentinel (see e2e debugging notes).
  logger.info(
    `Registering reverse_proxy route ${config.hostname} → ${containerIp}:${config.internal_port}`,
  );
  await capabilities.public_web.register_route({
    type: 'reverse_proxy',
    path: '/',
    hostname: config.hostname,
    targetHost: containerIp,
    targetPort: config.internal_port,
  });

  logger.success(
    `celilo-apt-repo ready at https://${config.hostname} (publish endpoint: /-/publish)`,
  );
}

export default defineHook<
  CeliloAptRepoConfig,
  ['public_web', 'dns_registrar'],
  [],
  'on_install'
>({
  hook: 'on_install',
  requires: ['public_web', 'dns_registrar'],
  optional: [],
  handler: async ({ config, systems, logger, capabilities }) =>
    aptRepoSetup({ config, systems, logger, capabilities }),
});
