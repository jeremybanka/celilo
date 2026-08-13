/**
 * Technitium — reassert_dhcp_dns hook.
 *
 * Periodic re-assertion of the DNS server this resolver hands out over DHCP.
 * `on_install` sets it once; some routers regenerate the value on their own
 * schedule and silently undo that write, so the manifest subscribes this hook
 * to `timer.tick.1m`.
 *
 * Measured on an Axon Q1000K (celilo#739): the router recomputes
 * `Device.DHCPv4.Server.Pool.1.DNSServers` from its own upstream resolver list
 * roughly every 15 minutes, AND again on any config commit, replacing the
 * resolver we set with `<router-ip>,<ISP resolver>`. The write itself succeeds
 * and reads back correct, so nothing on the celilo side ever noticed: only the
 * value served to a client renewing later was wrong. Leases were 3600s, so
 * which clients got a bad resolver was pure timing.
 *
 * Why a minute rather than 5m or 15m: the drift is ~15 minutes, and a client
 * renewing inside the wrong-value window keeps the bad resolver for a full
 * lease. The tick interval IS the worst-case exposure, so it wants to be well
 * under the drift period rather than near it.
 *
 * Reads before writing, so the ordinary minute costs one query and no
 * mutation. That matters beyond politeness on the same device: on the Q1000K a
 * config commit is itself a recompute trigger, so a hook that wrote
 * unconditionally every minute would provoke the very drift it exists to
 * repair.
 *
 * Failure is loud (throws → failed delivery in `celilo events`) but the next
 * tick is the retry — hence max_attempts 1 in the manifest, matching
 * namecheap's ddns-refresh. Backoff retries would overlap the following tick.
 */

import { defineHook } from '@celilo/capabilities';
import type { DeployedSystem, DhcpServerCapability, HookLogger } from '@celilo/capabilities';
import type { TechnitiumConfig } from '../celilo/types';
import { dhcpDnsTarget } from './on-install';

export interface ReassertDhcpDnsDeps {
  config: Pick<TechnitiumConfig, 'dns_ingress_ip'>;
  systems: DeployedSystem[];
  logger: HookLogger;
  dhcp?: DhcpServerCapability;
}

export async function reassertDhcpDns(deps: ReassertDhcpDnsDeps): Promise<void> {
  const { config, systems, logger, dhcp } = deps;

  if (!dhcp) {
    logger.info('No dhcp_server capability -- nothing to re-assert');
    return;
  }

  const wanted = dhcpDnsTarget(config, systems);
  if (!wanted) {
    logger.warn('No deployed system and no dns_ingress_ip -- cannot determine the DNS to hand out');
    return;
  }

  const current = await dhcp.getDnsServers();
  if (current.length === 1 && current[0] === wanted) return;

  logger.warn(`DHCP DNS drifted to [${current.join(', ')}] -- re-asserting ${wanted}`);
  await dhcp.setDnsServers([wanted]);

  // Read back through the capability rather than trusting the write. This is a
  // weak check by construction -- it runs milliseconds later, so it proves the
  // device accepted the value, not that the value survives. Detecting a LATER
  // revert is what the tick is for.
  const after = await dhcp.getDnsServers();
  if (!(after.length === 1 && after[0] === wanted)) {
    throw new Error(
      `DHCP DNS re-assertion did not take: wanted [${wanted}], device reports [${after.join(', ')}]`,
    );
  }
  logger.success(`DHCP DNS re-asserted: ${wanted}`);
}

// The `hook:` field is deliberately omitted, unlike the sibling hooks here.
// It is optional, carries no runtime meaning (the executor dispatches on the
// manifest's `hooks:` key and never reads it), and exists only to opt into a
// typed return value from the contract registry — which this hook, returning
// void, has no use for. Naming it would mean naming `'reassert_dhcp_dns'` in
// `HookName`, and a module resolves @celilo/capabilities from npm rather than
// the workspace (modules run their bundled copy, celilo#173). The name lands in
// the shared union in this same change, so between here and the next
// capabilities release the module would not compile against the copy it
// actually runs. Add `hook: 'reassert_dhcp_dns'` once a release carrying it is
// published and this module's bundled dep has been bumped to it.
export default defineHook<TechnitiumConfig, [], ['dhcp_server']>({
  requires: [],
  optional: ['dhcp_server'],
  handler: async ({ config, systems, capabilities, logger }) =>
    reassertDhcpDns({ config, systems, logger, dhcp: capabilities.dhcp_server }),
});
