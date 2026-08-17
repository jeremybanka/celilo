/**
 * E2E test: celilo-website deploys an Astro static site via Caddy's public_web capability.
 *
 * Topology: default — greenwave owns the WAN, fw-main is downstream with only
 * RFC1918 legs and delegates exposure upstream. The production shape.
 *   fw-main  10.226.1.254   iptables NAT + external routing
 *   caddy    dmz, PROVISIONED — celilo creates the host, see below
 *
 * **Caddy's host is not declared here.** This suite runs on the
 * CONTAINER-SERVICE path (celilo#815): no machine is added for `dmz`, so
 * placement selects the Proxmox simulator, IPAM allocates the address, and
 * Terraform provisions the box the site is served from. Nothing below refers to
 * caddy's address — it is allocated at deploy time and is not the test's
 * business.
 *
 * Dependency order: namecheap → iptables → caddy → celilo-website
 *
 * What this verifies:
 *   - Module packages correctly (Astro build runs during publishModule)
 *   - on_install hook calls publishStaticSite with the correct domain
 *   - Static files land on the caddy host and are served over HTTPS
 *   - The home page HTML contains expected content
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  PROXMOX_SIM_IP,
  ZONE_GATEWAYS,
  ZONE_SUBNETS,
  assertFrontedServicePositives,
  network,
  progress,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULE_DIR = join(import.meta.dir, '..');
const DOMAIN = 'iamtheinternet.org';
const PEBBLE_CERT = '/usr/local/share/ca-certificates/pebble-acme-root.crt';
/** The zone caddy is placed in, and therefore the one the service provisions to. */
const ZONE = 'dmz';
/** Credentials are flag/env only by design; the fake reports whoever the token claims to be. */
const TOKEN_ID = 'celilo@pve!e2e';
const TOKEN_SECRET = '00000000-0000-0000-0000-000000000000';

describe('celilo-website deploy', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(label: string) {
    if (stageError) throw new Error(`Skipped ${label} — prior stage failed (${stageError})`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: deploy ─────────────────────────────────────────────────────────

  test('stage 1: publish module, stand up infra, deploy celilo-website', async () => {
    try {
      net = await network()
        .topology('default')
        .managementZone('secure-mgmt')
        .withProxmoxSim()
        .observe('publicInternet')
        .start();

      progress('publishing celilo-website to e2e registry', 'module published');
      await net.publishModule(MODULE_DIR);

      // BEFORE the firewall, necessarily: its trusted sources are derived from
      // where celilo-mgmt is deployed, and celilo-mgr lives on `secure-mgmt`
      // here because that is where the simulator is.
      progress('registering the control plane', 'control plane registered');
      await net.registerControlPlane();

      // Honest model: the firewall provides the dmz zone before any dmz
      // service is placed.
      progress('deploying firewall (provides dmz)', 'firewall deployed');
      await net.deployFirewall();

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      // No `machine add` for dmz. Placement prefers a container service over the
      // pool, so the ABSENCE of a machine is what selects the container path —
      // adding one back would silently return this suite to the old path.
      progress('staging interview answers', 'responder attached');
      await net.respondWith({
        interview: {
          'service-add:proxmox.name': 'Proxmox E2E',
          'service-add:proxmox.zones': [ZONE],
          'service-add:proxmox.ip_address': PROXMOX_SIM_IP,
          'service-add:proxmox.port': '8006',
          'service-add:proxmox.default_target_node': 'pve1',
          'service-add:proxmox.storage': 'local-lvm',
          'service-add:proxmox.lxc_template': 'ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
          'service-add:proxmox.vm_template_build': false,
          'service-add:proxmox.vm_template_manual': '',
        },
      });

      progress('adding the proxmox container service', 'service added');
      await net.celilo(
        `service add proxmox --api-token-id '${TOKEN_ID}' --api-token-secret '${TOKEN_SECRET}'`,
        120_000,
      );

      progress('configuring the zone network', 'zone configured');
      const subnet = ZONE_SUBNETS[ZONE];
      await net.celilo('system config set network.bridge vmbr0', 60_000);
      await net.celilo(`system config set network.${ZONE}.subnet "${subnet}"`, 60_000);
      await net.celilo(
        `system config set network.${ZONE}.gateway "${ZONE_GATEWAYS[ZONE]}"`,
        60_000,
      );
      await net.celilo(`system config set network.${ZONE}.vlan ${subnet.split('.')[2]}`, 60_000);

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import caddy');
      await net.celilo('module import celilo-website');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module config set caddy hostname www');
      // Include both www. and apex — the website registers a route on the
      // apex, and we pre-stage caddy.hostnames here so the cross-module
      // ensure interview doesn't fire and try to extend it in-flight.
      await net.celilo(`module config set caddy hostnames '["www.${DOMAIN}","${DOMAIN}"]'`);
      await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
      await net.configureAcme();
      await net.celilo(`module config set celilo-website domain ${DOMAIN}`);

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      progress('deploying celilo-website', 'celilo-website deployed');
      await net.celilo('module deploy celilo-website', 120_000);

      progress.done('all modules deployed');
    } catch (err) {
      stageError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }, 300_000);

  // ── Stage 2: DNS and TLS ────────────────────────────────────────────────────

  test('stage 2: DNS resolves and TLS certificate is issued', async () => {
    requireStage('deploy');

    progress('verifying DNS for iamtheinternet.org', 'DNS resolves');
    await net.waitFor(
      async () => {
        const ip = await net.dig(DOMAIN);
        return ip.length > 0;
      },
      30_000,
      `DNS resolution for ${DOMAIN}`,
    );

    progress('verifying ACME certificate', 'certificate issued');
    await net.waitFor(
      async () => {
        // `exec('caddy', ...)` would name a compose service that does not exist
        // here: celilo provisioned this host, so it is not in the project.
        const result = await net.execOnModuleHost(
          'caddy',
          'find /var/lib/caddy -name "*.crt" 2>/dev/null',
        );
        return result.stdout.trim().length > 0;
      },
      60_000,
      'ACME certificate issuance',
    );

    progress.done('DNS resolves and TLS cert issued');
  }, 120_000);

  // ── Stage 3: content ────────────────────────────────────────────────────────

  test('stage 3: static site is served over HTTPS and contains expected content', async () => {
    requireStage('deploy');

    progress('verifying HTTPS response from internet', 'site responds over HTTPS');
    await net.waitFor(
      async () => {
        const result = await net.exec(
          'fw-ext',
          `curl -sf --max-time 5 --cacert ${PEBBLE_CERT} https://${DOMAIN}/ 2>&1`,
        );
        return result.exitCode === 0 && result.stdout.length > 0;
      },
      60_000,
      'HTTPS response from iamtheinternet.org',
    );

    progress('verifying site content', 'content verified');
    const page = await net.exec(
      'fw-ext',
      `curl -sf --max-time 10 --cacert ${PEBBLE_CERT} https://${DOMAIN}/`,
    );
    expect(page.exitCode).toBe(0);
    expect(page.stdout.toLowerCase()).toContain('celilo');

    // Positive vantage assertion (ISS-0117): from the public internet, the apex resolves to
    // a public IP and serves valid HTTPS (real cert). Direct-internet topology has no home
    // LAN, so there is no internalDevice/natIp seat to assert here.
    progress('asserting public vantage', 'public vantage asserted');
    await assertFrontedServicePositives(net, { fqdn: DOMAIN });

    progress.done('static site verified');
  }, 120_000);
});
