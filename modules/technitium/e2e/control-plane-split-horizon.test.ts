/**
 * The split-horizon view for celilo's OWN control plane (celilo#786).
 *
 * THE ONE ZONE NO TEST COULD REACH. `technitium-pipeline` asserts the
 * split-horizon views in detail, but its topology puts celilo-mgr on the
 * internal LAN, so `network.secure-mgmt.subnet` is never set and the
 * `secure-mgmt` view is never built. `celilo-mgmt/e2e/control-plane-network`
 * builds the only `secure-mgmt` topology in the suite and deploys no resolver —
 * its own docstring says so, deferring the DNS half to a test that did not
 * exist. Between them the two halves were never in the same room.
 *
 * What that hid: `secure_mgmt_subnet` derives from
 * `$system:network.secure-mgmt.subnet`, and `$system:` derivation matched keys
 * as `[a-zA-Z0-9_.]+` — no hyphen. It looked up `network.secure-mgmt` as
 * `network.secure`, threw, and the throw was discarded because the variable is
 * optional. So the value was always undefined, the view was never built, and
 * the whole suite stayed green over a code path that had never once run.
 *
 * The production consequence is on the record in
 * `dns-internal-functions.ts`: celilo-mgr queried the resolver for a fronted
 * hostname, matched NO view, and got the natIp — a hairpin off the fleet's own
 * WAN address that its network cannot make — so `apt-get update` against the
 * celilo-hosted apt repo timed out, three layers from the cause.
 *
 * So this asserts the REAL signal, from the box that actually has the problem:
 * celilo-mgr, on its own control-plane network, resolving a caddy-fronted name
 * and getting caddy's in-zone address rather than the natIp default. The
 * assertion fails if the view is absent, whether that is a broken derivation, a
 * dropped table entry, or a rendering regression.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  VantageProbe,
  createObserverTransport,
  internalNatIp,
  network,
  progress,
  publicResolverIp,
} from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const TECHNITIUM_MODULE_DIR = join(import.meta.dir, '..');
const CADDY_MODULE_DIR = join(import.meta.dir, '..', '..', 'caddy');
const IPTABLES_MODULE_DIR = join(import.meta.dir, '..', '..', 'iptables');
const CELILO_MGMT_MODULE_DIR = join(import.meta.dir, '..', '..', 'celilo-mgmt');

const DOMAIN = 'iamtheinternet.org';
const FRONTED_HOST = `www.${DOMAIN}`;
const DNS_DMZ_IP = '10.226.10.53';
const CADDY_DMZ_IP = '10.226.10.10'; // caddy's zone-routable address = the in-zone answer
const NAT_IP = internalNatIp(); // the default answer — and the wrong one from here

describe('the control plane resolves through its own split-horizon view', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(stage: string) {
    if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  // Stage 0: the topology this test exists for — celilo-mgr OFF the internal
  // LAN, on its own control-plane network, with the resolver and caddy in the
  // dmz. Deploying celilo-mgmt is what tells celilo where its control plane is;
  // the firewall's trusted sources derive from that, and without it the
  // management box's query would be dropped before any view could answer it.
  test('start network with celilo-mgr on its own control plane', async () => {
    try {
      net = await network()
        .topology('default')
        .managementZone('secure-mgmt')
        .dmz({ 'dns-int': DNS_DMZ_IP, caddy: CADDY_DMZ_IP })
        .start();

      // Precondition, not decoration: on the ordinary topology celilo-mgr sits
      // on the internal LAN, `network.secure-mgmt.subnet` is never written, and
      // every assertion below would pass vacuously by matching the internal view.
      progress('asserting celilo-mgr is off the internal LAN', 'topology confirmed');
      const mgmtSubnet = await net.celilo('system config get network.secure-mgmt.subnet');
      expect(mgmtSubnet.stdout).toContain('10.226.120.');
      const addr = await net.exec('management', 'ip -4 -o addr show scope global');
      expect(addr.stdout).toContain('10.226.120.');
      expect(addr.stdout).not.toContain('10.226.1.');

      progress('publishing local modules', 'modules published');
      await net.publishModule(TECHNITIUM_MODULE_DIR);
      await net.publishModule(CADDY_MODULE_DIR);
      await net.publishModule(IPTABLES_MODULE_DIR);
      await net.publishModule(CELILO_MGMT_MODULE_DIR);

      progress('self-deploying celilo-mgmt', 'control plane registered');
      await net.celilo('machine add 127.0.0.1 --zone secure-mgmt --earmark celilo-mgmt');
      await net.celilo('module import celilo-mgmt');
      await net.celilo('module config set celilo-mgmt install_docker false');
      await net.celilo('module config set celilo-mgmt install_terraform false');
      await net.celilo('module config set celilo-mgmt db_path /root/.local/share/celilo/celilo.db');
      await net.celilo('module deploy celilo-mgmt', 240_000);

      progress.done('control plane on its own network');
    } catch (err) {
      stageError = `network: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // Stage 1: the fleet around it — firewall (declares the dmz), the upstream
  // router that owns the public edge on this topology, and the two dmz machines.
  test('deploy the firewall and register the dmz machines', async () => {
    try {
      requireStage('network');

      progress('deploying firewall', 'firewall deployed');
      await net.deployFirewall();
      await net.deployGreenwave();

      progress('adding dmz machines', 'machines added');
      await net.celilo(
        `machine add ${DNS_DMZ_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz --earmark technitium`,
      );
      await net.celilo(
        `machine add ${CADDY_DMZ_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz --earmark caddy`,
      );

      progress('importing + configuring modules', 'modules configured');
      await net.celilo('module import namecheap');
      // technitium declares a base-module aspect; the approval interview is
      // unanswerable headlessly without this.
      await net.celilo('module import technitium --accept-aspects');
      await net.celilo('module import caddy');

      await net.celilo(`module secret set namecheap ddns_passwords '{"${DOMAIN}":"test123"}'`);
      await net.celilo(`module config set technitium upstream_dns ${publicResolverIp()}`);
      await net.celilo('module config set technitium hostname dns-int');
      await net.celilo(`module config set technitium domain ${DOMAIN}`);
      await net.celilo('module secret set technitium admin_password technitium-admin-pass');
      await net.celilo('module secret set technitium api_token test-api-token');

      await net.celilo('module config set caddy hostname www');
      await net.celilo(`module config set caddy hostnames '${JSON.stringify([FRONTED_HOST])}'`);
      await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
      await net.configureAcme();

      // The registrar has to be DEPLOYED, not merely configured: caddy requires
      // the `dns_registrar` capability, and celilo resolves that from deployed
      // providers. Configuring namecheap and stopping there fails caddy's
      // validation in under a second with "Deploy provider modules first" —
      // which reads like a missing config value rather than a missing deploy.
      progress('deploying the registrar', 'registrar deployed');
      await net.celilo('module deploy namecheap', 120_000);

      progress.done('fleet configured');
    } catch (err) {
      stageError = `fleet: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // Stage 2: the resolver. Its config carries `secure_mgmt_subnet`, derived from
  // the control-plane network — the value that was always undefined.
  test('deploy the resolver, which reads the control-plane network', async () => {
    try {
      requireStage('fleet');

      progress('deploying technitium', 'technitium deployed');
      await net.celilo('module deploy technitium', 240_000);

      // Assert the derivation landed BEFORE asserting what it produces. If this
      // is empty the DNS failure below is a derivation bug, not a view bug, and
      // saying so here saves the next reader a layer of digging.
      const cfg = await net.celilo('module show-config technitium', { check: false });
      expect(cfg.stdout).toContain('10.226.120.');

      progress.done('resolver deployed with the control-plane network in config');
    } catch (err) {
      stageError = `resolver: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // Stage 3: caddy fronts the hostname. Its registration fires the resolver's
  // reconcile_views, which is what builds the Split Horizon APP record.
  test('deploy caddy, which fronts the hostname and triggers the views', async () => {
    try {
      requireStage('resolver');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 240_000);

      progress.done('fronted hostname registered');
    } catch (err) {
      stageError = `caddy: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // Stage 4: the assertion this whole file exists for.
  test('celilo-mgr resolves the fronted host to caddy in-zone, not the natIp hairpin', async () => {
    requireStage('caddy');
    const probe = new VantageProbe(createObserverTransport(net));

    // `management` is the real management container, not an injected observer —
    // the box that had the production failure, with its real routing table.
    progress('asserting management → caddy dmz IP', 'control-plane view correct');
    await probe.assertResolvesTo({
      from: 'management',
      name: FRONTED_HOST,
      method: 'dns',
      server: DNS_DMZ_IP,
      expected: CADDY_DMZ_IP,
    });

    // And say plainly what the failure would have been, so a regression reads as
    // the known bug rather than as a mystery: no view → the natIp default → a
    // hairpin the control-plane network cannot make.
    expect(CADDY_DMZ_IP).not.toBe(NAT_IP);

    progress.done('the control plane has its own split-horizon view (celilo#786)');
  }, 120_000);
});
