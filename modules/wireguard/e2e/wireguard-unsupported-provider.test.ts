/**
 * 7.6 — the loud-failure path.
 *
 * Trusted-source registration is OPTIONAL for a firewall provider: `iptables`
 * renders its own ruleset and can grant zone-wide reach; `greenwave` drives a
 * consumer ISP router through its web UI and cannot. The contract forbids
 * satisfying it with a silent no-op, because a discarded registration produces
 * a VPN that believes it has reach it does not have — no route, and no error at
 * the point of failure.
 *
 * So: deploy greenwave as the ONLY firewall provider, then try to deploy the
 * wireguard module. It must fail, naming the provider and the subnet, and it
 * must not report success.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { greenwaveRouterIp, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const VPN_SUBNET = '10.255.255.0/24';
const WIREGUARD_MODULE_DIR = join(import.meta.dir, '..');

describe('wireguard against a firewall that cannot grant reach', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  });

  test('fails loudly rather than deploying a VPN with no reach', async () => {
    // No `deployFirewall()` — greenwave is deliberately the only provider, so
    // the firewall capability resolves to the one that cannot register a
    // trusted source.
    net = await network().internal({ 'vpn-host': '10.226.1.60' }).start();

    progress('deploying greenwave as the only firewall', 'greenwave deployed');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    await net.celilo('machine add 10.226.1.60 --ssh-user root');
    await net.celilo('module import greenwave');
    await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module deploy greenwave', 180_000);

    progress('publishing + configuring wireguard', 'wireguard configured');
    await net.publishModule(WIREGUARD_MODULE_DIR);
    await net.celilo('module import wireguard');
    await net.celilo('module config set wireguard host_ip 10.226.1.60');
    await net.celilo('module config set wireguard interface wg0');
    await net.celilo('module config set wireguard listen_port 51820');
    // celilo owns the VPN's range; the module requires it and reads it
    // (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
    // Defining it here is what the ensure interview would otherwise ask for.
    await net.celilo(`system config set network.control-plane-vpn.subnet ${VPN_SUBNET}`);

    progress('attempting wireguard deploy (expect a named failure)', 'deploy refused');
    const deploy = await net.celilo('module deploy wireguard', {
      check: false,
      timeoutMs: 180_000,
    });

    expect(deploy.exitCode).not.toBe(0);

    const output = deploy.stdout + deploy.stderr;
    // Naming both halves is the point: WHICH provider, and WHAT could not be
    // granted. "deploy failed" would leave an operator no better off.
    expect(output).toContain('greenwave');
    expect(output).toContain(VPN_SUBNET);

    // And the refusal changed nothing about the network. It is celilo's, it was
    // defined before the module ran, and a module that fails — or one that
    // succeeds — has no path to rewrite it.
    const vpnKey = await net.celilo('system config get network.control-plane-vpn.subnet');
    expect(vpnKey.stdout).toContain(VPN_SUBNET);

    progress.done('unsupported provider fails loudly, naming provider and subnet');
  }, 300_000);
});
