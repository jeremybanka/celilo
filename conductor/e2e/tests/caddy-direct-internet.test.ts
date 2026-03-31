import { afterAll, describe, expect, it } from 'vitest';
import { network } from '../src/network-builder';
import type { NetworkHandle } from '../src/types';

/**
 * Test: fw-main with direct internet access
 *
 * When fw-main has an interface on the ISP network (100.100.0.0/24),
 * it can route directly to the internet without going through fw-isp.
 * The iptables module should:
 * - NOT delegate port forwarding to fw-isp/greenwave
 * - Create DNAT rules directly on fw-main's external interface
 * - Register DNS with the public IP from fw-main's external interface
 *
 * This requires:
 * - NetworkBuilder support for adding fw-main to isp-external network
 * - iptables module detecting it has an external interface (has_external capability data)
 * - Modified firewall chain that doesn't delegate upstream when has_external is true
 */
describe('caddy with direct internet (fw-main on isp-external)', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  it.todo('deploys caddy without greenwave port forwarding when fw-main has external interface');
  // TODO: Requires NetworkBuilder changes to support custom fw-main network config
  // and iptables module changes to detect has_external capability
});
