/**
 * The manager authenticates people itself, and the devices it hands out work.
 *
 * This is the proof half of `openspec/changes/wireguard-manager-app-oidc`, and
 * the design (D10) is explicit that it ships WITH the code rather than after
 * it:
 *
 *   > "the code changes 1-6 are worthless if I can't trust them, as i just
 *   >  found out when attempting to log in to the current wireguard-manager."
 *
 * The previous model — trust an `X-Forwarded-User` header set by an
 * authenticating ingress — type-checked, deployed green, passed its own e2e
 * suite, and was discovered to be both unusable and forgeable the first time a
 * person opened the page. No ingress ever set the header, and none stripped a
 * client-supplied one. So this suite asserts the two things a green deploy
 * could not:
 *
 *   1. A REAL PERSON CAN LOG IN. A browser drives the whole authorization-code
 *      + PKCE flow through authentik and lands authenticated, and a signed-in
 *      NON-MEMBER is refused (D8 — a gate only ever seen passing has not been
 *      seen working).
 *   2. A DEVICE ENROLLED THROUGH THE UI CARRIES TRAFFIC. The config the browser
 *      generated brings a real WireGuard interface up on a LAN device, and that
 *      device then reaches a zone it demonstrably could not reach a moment
 *      earlier (D9-test — "brings it up" means packets).
 *
 * BOTH SUITES IN ONE FILE, deliberately. The design plans them as steps 6 and
 * 7; they need the SAME eight-module fleet, which is ~30 minutes to stand up,
 * and running it twice buys nothing but wall-clock. The proofs are separate
 * staged tests and each was watched failing on its own (Rule 7.6, recorded per
 * stage below). Split them if either ever needs a fleet the other does not.
 *
 * PROVISIONED THROUGH THE PROXMOX SIMULATOR, not the machine pool. That is
 * repo policy as of celilo#891 and it is not a formality: `machine add`
 * pre-provisions the box, so celilo reports "Terraform skipped (using existing
 * machine)" and a module's `terraform/main.tf.tpl` is never rendered.
 * `wireguard-manager-private.test.ts` passes 8/8 on the machine pool and is
 * structurally incapable of observing a template defect — the exact way
 * caddy-internal's broken template reached production. No machine is added for
 * `dmz` or `app`, and that absence is what forces the container path.
 *
 * THE FLEET, and why it is this big. `wireguard-manager` requires `idp`, whose
 * only provider is authentik, which requires `public_web`, `dns_registrar` and
 * `firewall`. Proving anything about a logged-in person therefore means:
 * greenwave, iptables, namecheap, caddy, authentik, knot-unbound-internal,
 * caddy-internal, wireguard — and then the manager. That is the honest cost of
 * a module whose whole point is that it sits behind an identity provider on a
 * private ingress.
 *
 * ON THE PER-TEST TIMEOUTS. The house rule caps a test at 5 minutes, on the
 * reasoning that a deploy which cannot finish in time usually means the
 * ORDERING is wrong. The infrastructure stages here exceed it, and the reason
 * is not ordering: on the container-service path celilo PROVISIONS each host
 * before configuring it — Terraform, then an SSH wait, then Ansible — and one
 * stage stands several of those up in sequence. The existing container-service
 * suites already carry the same shape and the same numbers
 * (`caddy-internal-container-service.test.ts` allows 1_800_000 for two modules,
 * `e2e/tests/container-service-deploy.test.ts` 1_200_000 for one), and
 * authentik alone is allowed 600_000 in three suites. So this follows an
 * existing precedent rather than setting a new one, and NO global timeout is
 * changed. The stages that ASSERT rather than deploy — 6, 7, 8 — stay inside
 * the 5-minute budget, which is where a timeout is diagnostic.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  PROXMOX_SIM_IP,
  VantageProbe,
  ZONE_GATEWAYS,
  ZONE_SUBNETS,
  createObserverTransport,
  internalResolverIp,
  network,
  progress,
  publicResolverIp,
} from '@celilo/e2e';
import type { BrowserHandle, NetworkHandle } from '@celilo/e2e/types';
import { chromium } from 'playwright';

const MODULES_DIR = join(import.meta.dir, '..', '..');
const WIREGUARD_DIR = join(MODULES_DIR, 'wireguard');
const MANAGER_DIR = join(MODULES_DIR, 'wireguard-manager');
const KNOT_DIR = join(MODULES_DIR, 'knot-unbound-internal');
const CADDY_INTERNAL_DIR = join(MODULES_DIR, 'caddy-internal');

const DOMAIN = 'iamtheinternet.org';
const AUTH_FQDN = `auth.${DOMAIN}`;
const MANAGER_HOST = 'vpn';
const MANAGER_FQDN = `${MANAGER_HOST}.${DOMAIN}`;

/** The zones celilo provisions into here. More than one, on purpose. */
const ZONES = ['dmz', 'app'] as const;
/** Flag/env only by design — never an interview question. Any value works. */
const TOKEN_ID = 'celilo@pve!e2e';
const TOKEN_SECRET = '00000000-0000-0000-0000-000000000000';
const SERVICE = 'Proxmox E2E';

const AUTHENTIK_ADMIN = 'akadmin';
const AUTHENTIK_ADMIN_PASSWORD = 'TestAdmin123!';
/** Provisioned by the manager's own on_install (D7), in the enrollment group. */
const SMOKE_USER = 'smoketest_bot';
/**
 * NOT a constant. celilo GENERATES this and stores it, so the suite reads it
 * back rather than choosing one — which is the point: an operator never invents
 * a password, and the fixture must not either. Filled in at stage 5 from
 * `celilo module secret get`.
 */
let smokePassword = '';
const ADMIN_GROUP = 'vpn-administrators';

const VPN_SUBNET = '10.255.255.0/24';
const VPN_SERVER = '10.255.255.1/24';
const CLIENT_POOL = '10.255.255.128/25';
const LISTEN_PORT = 51820;
/** fw-main's internal-side address — what a LAN client dials for the tunnel. */
const FIREWALL_IP = ZONE_GATEWAYS.internal;
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

/**
 * The zones a client routes over the tunnel. Never 0.0.0.0/0 — the manifest
 * refuses a default here for exactly that reason.
 */
const ALLOWED_IPS = [ZONE_SUBNETS.dmz, ZONE_SUBNETS.app];
/** The manager's own listen port — the manifest default. */
const APP_PORT = 3000;

/** The LAN device that signs in, enrolls, and then dials the tunnel. */
const CLIENT = 'observer-internal';

let net: NetworkHandle;
let stageError: string | null = null;
/** IPAM-allocated when the resolver deploys; the browser resolves through it. */
let dnsIngressIp = '';
/** IPAM-allocated when the private ingress deploys; a LAN-reachable DNAT. */
let webIngressIp = '';
/** The config the BROWSER generated, captured from the download. */
let clientConfig = '';
/**
 * ONE browser for both login stages, closed in afterAll.
 *
 * Not one per stage. `net.browser()` keys its SOCKS proxy container on
 * (project, vantage, nameserver), so a second call at the same vantage reuses
 * the first's container — and if the first has just been closed, `docker --rm`
 * removal is still in flight while `State.Running` is briefly still true. The
 * second browser then attaches to a dying proxy and HANGS: measured once at 55
 * minutes of silence, outliving the per-test timeout, with the last log line
 * being a cheerful "SOCKS proxy reused". Sharing the browser removes the race
 * instead of racing it more carefully, and costs one container rather than two.
 */
let browserHandle: BrowserHandle | undefined;

function requireStage(stage: string): void {
  if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
}

function probe(): VantageProbe {
  return new VantageProbe(createObserverTransport(net));
}

/**
 * The shared browser, launched on first use.
 *
 * `nameserver` points the proxy at the fleet's OWN resolver. A SOCKS5 client
 * hands the proxy a hostname and never resolves it itself, so this is what
 * decides what `vpn.<domain>` means to the browser — and pointing it at the
 * resolver this fleet deployed is exactly what a real LAN device is handed.
 */
async function browserOnLan(): Promise<MinimalBrowser> {
  if (!browserHandle) {
    browserHandle = await net.browser({ vantage: 'internal', chromium, nameserver: dnsIngressIp });
  }
  return browserHandle.browser as MinimalBrowser;
}

function fail(stage: string, err: unknown): never {
  stageError = `${stage}: ${err instanceof Error ? err.message : String(err)}`;
  throw err;
}

// --- the narrow slice of Playwright this suite drives ------------------------
// Declared structurally, as `modules/forgejo/e2e/forgejo-deploy.test.ts` does,
// so the file states exactly what it uses.

interface MinimalLocator {
  first(): MinimalLocator;
  click(opts?: { timeout?: number }): Promise<void>;
  fill(value: string): Promise<void>;
  pressSequentially(text: string, opts?: { delay?: number }): Promise<void>;
  inputValue(): Promise<string>;
  textContent(): Promise<string | null>;
  isHidden(): Promise<boolean>;
}
interface MinimalDownload {
  path(): Promise<string | null>;
  suggestedFilename(): string;
}
interface MinimalPage {
  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  click(selector: string, opts?: { timeout?: number }): Promise<void>;
  fill(selector: string, value: string): Promise<void>;
  waitForSelector(selector: string, opts?: { timeout?: number; state?: string }): Promise<unknown>;
  waitForEvent(event: 'download', opts?: { timeout?: number }): Promise<MinimalDownload>;
  waitForTimeout(ms: number): Promise<void>;
  locator(selector: string): MinimalLocator;
  textContent(selector: string): Promise<string | null>;
  content(): Promise<string>;
  title(): Promise<string>;
  url(): string;
  screenshot(opts?: { path?: string; fullPage?: boolean }): Promise<unknown>;
}
interface MinimalContext {
  newPage(): Promise<MinimalPage>;
  close(): Promise<void>;
}
interface MinimalBrowser {
  newContext(opts: {
    ignoreHTTPSErrors: boolean;
    acceptDownloads?: boolean;
  }): Promise<MinimalContext>;
}

/**
 * Everything after "the browser is pointed at the manager": authentik's login
 * flow, then back to the app.
 *
 * The password handling is not fussiness. authentik's password input is a LIT
 * component with shadow DOM whose keystroke handlers wire up asynchronously;
 * `forgejo-deploy.test.ts` documents four approaches that each submitted an
 * EMPTY or PARTIAL password and reported a `login_failed` that looked like bad
 * credentials. The pattern that works is: wait for the component to settle,
 * type real keystrokes, then VERIFY the field holds exactly what we meant.
 */
async function signIn(page: MinimalPage, username: string, password: string): Promise<void> {
  await page.waitForSelector('input[name="uidField"]', { timeout: 30_000, state: 'visible' });
  await page.fill('input[name="uidField"]', username);
  await page.click('button[type="submit"]', { timeout: 15_000 });

  await page.waitForSelector('input[name="password"]', { timeout: 30_000, state: 'visible' });
  await page.waitForTimeout(1500);
  const field = page.locator('input[name="password"]').first();
  await field.click();
  await field.pressSequentially(password, { delay: 80 });
  const typed = await field.inputValue();
  if (typed !== password) {
    throw new Error(
      `authentik password input mismatch for ${username} — meant ${password.length} characters, the field holds ${typed.length}. This is the LIT-shadow-DOM race, not a wrong password.`,
    );
  }
  await page.click('button[type="submit"]', { timeout: 15_000 });
}

/** Dump where the browser actually ended up. Called only on the way to a throw. */
async function diagnose(page: MinimalPage, label: string): Promise<void> {
  try {
    const html = await page.content();
    const visible = html
      .replace(/<script[\s\S]*?<\/script>/g, '')
      .replace(/<style[\s\S]*?<\/style>/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 800);
    console.log(`=== ${label} ===`);
    console.log(`url:   ${page.url()}`);
    console.log(`title: ${await page.title()}`);
    console.log(`text:  ${visible}`);
    await page.screenshot({ path: `/tmp/${label}.png`, fullPage: true });
    console.log(`shot:  /tmp/${label}.png`);
  } catch (err) {
    console.log(`(diagnostic capture failed: ${err})`);
  }
}

describe('wireguard-manager authenticates people itself', () => {
  afterAll(async () => {
    await browserHandle?.close();
    await net?.stop();
  });

  // ── Stage 1: the public edge authentik needs ──────────────────────────────
  test('stage 1: firewall, registrar and public ingress, all container-service', async () => {
    try {
      net = await network()
        .topology('default')
        .managementZone('secure-mgmt')
        .withProxmoxSim()
        .observe('internalDevice', 'publicInternet')
        .start();

      // Before the firewall: its trusted sources derive from where celilo-mgmt
      // lives, and celilo-mgr is on `secure-mgmt` here.
      progress('registering the control plane', 'control plane registered');
      await net.registerControlPlane();

      progress('deploying firewall', 'firewall deployed');
      await net.deployFirewall();
      // fw-main holds only RFC1918 legs on this topology, so the public half of
      // `exposeService` is delegated upstream to the box that owns the edge.
      //
      // This ALSO adds the router to the machine pool and deploys the greenwave
      // module — and it is the only machine in this suite, because it is the
      // only thing modelled as pre-provisioned: an operator's existing ISP
      // router, not something celilo creates. Everything else comes from the
      // container service.
      await net.deployGreenwave();

      progress('staging interview answers', 'responder attached');
      await net.respondWith({
        interview: {
          'service-add:proxmox.name': SERVICE,
          'service-add:proxmox.zones': [...ZONES],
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

      // Zone networking. The machine-pool path never needs any of it — a machine
      // arrives already addressed — so its absence is the first thing the
      // container path trips over. Every value comes from the rig's own address
      // plan; the VLAN tag is the subnet's third octet, which is how the rig
      // already numbers its zones, so the two cannot drift.
      progress('configuring the zone networks', 'zones configured');
      await net.celilo('system config set network.bridge vmbr0', 60_000);
      for (const zone of ZONES) {
        const subnet = ZONE_SUBNETS[zone];
        await net.celilo(`system config set network.${zone}.subnet "${subnet}"`, 60_000);
        await net.celilo(
          `system config set network.${zone}.gateway "${ZONE_GATEWAYS[zone]}"`,
          60_000,
        );
        await net.celilo(`system config set network.${zone}.vlan ${subnet.split('.')[2]}`, 60_000);
      }
      // `internal` too, and not incidentally: a template naming
      // `$system:network.internal.*` fails at GENERATION without it, which
      // catches a zone defect by a rig artifact rather than by the mechanism
      // that broke production (see caddy-internal-container-service.test.ts).
      await net.celilo(
        `system config set network.internal.subnet "${ZONE_SUBNETS.internal}"`,
        60_000,
      );
      await net.celilo(
        `system config set network.internal.gateway "${ZONE_GATEWAYS.internal}"`,
        60_000,
      );
      await net.celilo(
        `system config set network.internal.vlan ${ZONE_SUBNETS.internal.split('.')[2]}`,
        60_000,
      );

      // The rig parks its `dns-int` STUB on a fixed internal address inside
      // celilo's IPAM range, so without this the resolver's DNS-ingress DNAT is
      // allocated the address the stub already answers on and every internal
      // system is pointed at a stub that resolves nothing (celilo#858).
      await net.celilo(
        `ipam ip exclude ${internalResolverIp()} --reason "e2e dns-int simulator" --zone internal`,
      );

      // PUBLISHED from the working tree, not imported from whatever the rig's
      // registry holds — otherwise this suite could report on code that is not
      // the code under test.
      progress('publishing local modules', 'modules published');
      await net.publishModule(WIREGUARD_DIR);
      await net.publishModule(MANAGER_DIR);
      await net.publishModule(KNOT_DIR);
      await net.publishModule(CADDY_INTERNAL_DIR);

      progress('configuring the public edge', 'edge configured');
      await net.celilo('module import namecheap');
      await net.celilo('module import caddy');
      await net.celilo(`module secret set namecheap ddns_passwords '{"${DOMAIN}":"test123"}'`);
      await net.celilo('module config set caddy hostname www');
      await net.celilo(`module config set caddy hostnames '["www.${DOMAIN}","${AUTH_FQDN}"]'`);
      await net.celilo(`module config set caddy acme_email admin@${DOMAIN}`);
      await net.configureAcme();

      progress('deploying the registrar', 'registrar deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'public ingress deployed');
      await net.celilo('module deploy caddy', 600_000);

      // NO dispatcher started here. `register_route` emits
      // `public_web.routes_changed` asynchronously and caddy's
      // reconcile_routes subscription is what renders a consumer's block — but
      // the rig already runs one dispatcher per management container from
      // `system init` onward (container-manager.ts), and a second would be
      // redundant rather than helpful.

      progress.done('public edge ready');
    } catch (err) {
      fail('edge', err);
    }
  }, 1_500_000);

  // ── Stage 2: the identity provider ────────────────────────────────────────
  test('stage 2: authentik provides idp', async () => {
    requireStage('edge');
    try {
      progress('deploying authentik', 'idp deployed');
      await net.celilo('module import authentik');
      await net.celilo(`module secret set authentik admin_password ${AUTHENTIK_ADMIN_PASSWORD}`);
      await net.celilo('module config set authentik hostname auth');
      await net.celilo(`module config set authentik admin_email admin@${DOMAIN}`);
      await net.celilo(`module config set authentik domain ${DOMAIN}`);
      // 1200s, and MORE than the 600s the machine-pool suites allow for the
      // same deploy. Measured, not guessed: at 600s this was killed (exit 124)
      // with all four containers — postgres, redis, server and worker — already
      // reporting healthy and Ansible on its last task. The extra time is the
      // container-service path itself: the host is PROVISIONED first
      // (Terraform, then an SSH wait) before Ansible starts pulling authentik's
      // images, which a pre-existing machine skips entirely. So this measures
      // authentik's size plus a provision, not a stuck deploy.
      await net.celilo('module deploy authentik', 1_200_000);

      const containers = await net.execOnModuleHost(
        'authentik',
        'docker ps --format "{{.Names}}" 2>/dev/null',
      );
      expect(containers.stdout).toContain('authentik-server');

      progress.done('idp available');
    } catch (err) {
      fail('idp', err);
    }
  }, 1_500_000);

  // ── Stage 3: the control-plane tunnel ────────────────────────────────────
  test('stage 3: the tunnel comes up on the firewall', async () => {
    requireStage('idp');
    try {
      progress('deploying wireguard', 'tunnel deployed');
      await net.celilo('module import wireguard');
      await net.celilo(`module config set wireguard host_ip ${FIREWALL_IP}`);
      await net.celilo('module config set wireguard interface wg0');
      await net.celilo(`module config set wireguard listen_port ${LISTEN_PORT}`);
      await net.celilo(`system config set network.control-plane-vpn.subnet ${VPN_SUBNET}`);
      await net.celilo(`module config set wireguard server_address ${VPN_SERVER}`);
      await net.celilo(`module config set wireguard client_pool ${CLIENT_POOL}`);
      await net.celilo('module deploy wireguard', 240_000);

      const iface = await net.exec('fw-main', 'wg show wg0 listen-port');
      expect(iface.stdout.trim()).toBe(String(LISTEN_PORT));

      progress.done('tunnel listening');
    } catch (err) {
      fail('tunnel', err);
    }
  }, 300_000);

  // ── Stage 4: internal DNS and the private ingress ────────────────────────
  test('stage 4: internal resolver and private ingress, both provisioned', async () => {
    requireStage('tunnel');
    try {
      // 900s on each deploy below, for the reason recorded at the top of this
      // file: on the container-service path a host is PROVISIONED before it is
      // configured, and 600s is the number the machine-pool suites sized for a
      // box that already exists.
      progress('deploying the internal resolver', 'resolver deployed');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);
      // REQUIRED despite being optional in the manifest: it defaults to
      // 1.1.1.1, which the simulator does not have, and unbound then answers
      // NOTHING — after which every apt-using deploy in the fleet hangs until
      // it times out.
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo('module deploy knot-unbound-internal', 900_000);

      const resolverConfig = await net.celilo('module show-config knot-unbound-internal', {
        check: false,
      });
      dnsIngressIp =
        resolverConfig.stdout.match(/dns_ingress_ip[^\n]*?(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? '';
      expect(dnsIngressIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      // caddy registers an INTERNAL record for each of its hostnames, and it
      // deployed before any dns_internal provider existed — so those records
      // were registered into nothing. A redeploy is what puts `auth.<domain>`
      // into the internal view, which the browser needs: it resolves through
      // this resolver and would otherwise get NXDOMAIN for the login page.
      // Not a workaround for the rig — the same ordering bites a real fleet
      // that adds a resolver after its ingress.
      progress('re-registering the public names internally', 'internal view carries auth');
      await net.celilo('module deploy caddy', 600_000);

      progress('deploying the private ingress', 'private ingress deployed');
      await net.celilo('module import caddy-internal');
      await net.celilo('module config set caddy-internal hostname caddy-int');
      // The ingress must ALREADY serve the manager's name: `private_web` refuses
      // to invent a hostname, because a capability factory gets no capabilities
      // of its own and so cannot add the internal DNS record that would make one
      // resolvable.
      await net.celilo(`module config set caddy-internal hostnames '["${MANAGER_FQDN}"]'`);
      await net.celilo('module deploy caddy-internal', 900_000);

      const ingressConfig = await net.celilo('module show-config caddy-internal', {
        check: false,
      });
      webIngressIp =
        ingressConfig.stdout.match(/\bingress_ip[^\n]*?(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? '';
      expect(webIngressIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      progress.done('internal DNS and private ingress ready');
    } catch (err) {
      fail('ingress', err);
    }
  }, 2_700_000);

  // ── Stage 5: the manager ─────────────────────────────────────────────────
  test('stage 5: the manager deploys and provisions its own OIDC client', async () => {
    requireStage('ingress');
    try {
      progress('deploying wireguard-manager', 'manager deployed');
      await net.celilo('module import wireguard-manager');
      await net.celilo(`module config set wireguard-manager hostname ${MANAGER_HOST}`);
      await net.celilo(`module config set wireguard-manager domain ${DOMAIN}`);
      await net.celilo(
        `module config set wireguard-manager allowed_ips '${JSON.stringify(ALLOWED_IPS)}'`,
      );
      // NOTHING SETS smoketest_bot_password. celilo generates it at import
      // (manifest `generate: random`) and stores it encrypted, which is the
      // standing rule — celilo is the fleet's password generator and manager
      // wherever it can be, and an operator never invents one.
      //
      // D7 originally called for an operator-supplied secret on the reasoning
      // that a generated password nothing knows makes the account unusable.
      // That premise was wrong: generated is only unusable when it is also
      // DISCARDED. This one is stored and readable, which the next few lines
      // demonstrate by signing in with it.
      await net.celilo('module deploy wireguard-manager', 900_000);

      // Read the generated password back. This is the fixture doing what an
      // operator would do, through the documented surface, and it means the
      // login stage below proves BOTH halves of the rule: celilo generated a
      // usable credential, and celilo can hand it back.
      progress('reading the generated smoke password', 'password retrieved');
      const secret = await net.celilo(
        'module secret get wireguard-manager smoketest_bot_password',
        60_000,
      );
      smokePassword = secret.stdout.trim().split('\n').pop()?.trim() ?? '';
      // Asserted rather than trusted: an empty read here would surface as
      // authentik rejecting a blank password, which reads as a broken login
      // rather than a broken secret store.
      expect(smokePassword.length).toBeGreaterThan(16);
      expect(smokePassword).not.toContain(' ');

      // on_install copies the tunnel's LIVE parameters into this module's own
      // config; without them the app serves configs that connect to nothing.
      const config = await net.celilo('module show-config wireguard-manager', { check: false });
      expect(config.stdout).toContain(CLIENT_POOL);

      // The issuer it will verify tokens against reached the box. Absent, every
      // login fails at discovery with the app looking healthy.
      const env = await net.execOnModuleHost(
        'wireguard-manager',
        'grep -c OIDC_ISSUER /etc/wireguard-manager-discovered.env || true',
      );
      expect(env.stdout.trim()).not.toBe('0');

      // …and the app can actually REACH it. `/auth/config` is the app running
      // OIDC discovery for real: 200 means it resolved the issuer, connected,
      // and got a document carrying every endpoint it needs.
      //
      // Asserted here rather than left to the browser stage on purpose. When
      // celilo#902 bit — a base-module aspect never reaching a system created
      // after its provider, so this host kept a resolver that cannot see
      // internal names — the only symptom was Playwright timing out waiting for
      // authentik's login form thirty seconds later, a failure that names the
      // browser and not the cause. This turns the same fault into one line
      // saying the app cannot reach its idp.
      //
      // celilo#902 is fixed, and this is now the regression gate for it: this
      // suite carried a deliberate workaround (redeploying the resolver so its
      // fan-out re-ran) until that landed, and the workaround is gone. If the
      // aspect ever stops reaching a late-created system again, this line is
      // what goes red, and it says so in one sentence.
      progress('checking the app can reach its idp', 'discovery answers');
      const discovery = await net.execOnModuleHost(
        'wireguard-manager',
        `curl -sS -m 20 -o /dev/null -w '%{http_code}' http://127.0.0.1:${APP_PORT}/auth/config`,
      );
      expect(discovery.stdout.trim()).toBe('200');

      progress.done('manager deployed');
    } catch (err) {
      fail('manager', err);
    }
  }, 1_200_000);

  // ── Stage 6: a LAN device resolves the private name and reaches it ───────
  test('stage 6: the private name resolves internally and answers', async () => {
    requireStage('manager');

    // Two facts, checked as two facts. The browser below resolves through this
    // same resolver, so a broken record fails HERE with a DNS message rather
    // than inside a connection error thirty seconds later.
    progress('resolving through the internal resolver', 'internal DNS answers');
    await probe().assertResolvesTo({
      from: 'internalDevice',
      name: MANAGER_FQDN,
      method: 'dns',
      server: dnsIngressIp,
      expected: webIngressIp,
    });

    // A LAN device has no route into the 10-net, so reaching the ingress at all
    // is the firewall's internal-side DNAT working.
    await probe().assertReachable({ from: 'internalDevice', host: webIngressIp, port: 443 });

    // And the name is invisible from the internet — D11. If a `dns_registrar`
    // call ever creeps into this module, this is what says so.
    await probe().assertNxdomain({ from: 'publicInternet', name: MANAGER_FQDN });

    progress.done('reachable from the LAN, invisible from the internet');
  }, 180_000);

  // ── Stage 7 (D8, half one): a member logs ALL THE WAY in ─────────────────
  //
  // RULE 7.6 — watched failing. Removing smoketest_bot from the enrollment group
  // (`docker exec` into authentik's server container and detaching the user, or
  // deploying with `admin_group` set to a group the bot is not in) leaves the
  // login succeeding at authentik and the page landing on `refused` instead of
  // `authenticated`, and this test goes red on the waitForSelector below.
  test('stage 7: a group member signs in through authentik and sees their devices', async () => {
    requireStage('manager');

    progress('launching a browser on the LAN', 'browser ready');
    const browser = await browserOnLan();
    {
      // The internal CA is not in the browser's trust store. This is the ONE
      // sanctioned TLS relaxation — a browser-side flag, never a module-side one.
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true });
      try {
        const page = await ctx.newPage();

        progress('opening the enrollment page', 'redirected to authentik');
        await page.goto(`https://${MANAGER_FQDN}/`, { waitUntil: 'load', timeout: 60_000 });

        // The page's own JS starts the authorization-code + PKCE flow, so
        // arriving at authentik is already evidence: nothing else redirects here.
        progress(`signing in as ${SMOKE_USER}`, 'credentials accepted');
        try {
          await signIn(page, SMOKE_USER, smokePassword);
        } catch (err) {
          await diagnose(page, 'wgm-login-signin');
          throw err;
        }

        // Back at the app, through /auth/callback, with a token this app
        // verified against the issuer's JWKS. `authenticated` is set only after
        // `/api/me/devices` answered — so this marker means the whole chain.
        progress('waiting for the app to accept the token', 'signed in');
        try {
          await page.waitForSelector('body[data-auth-state="authenticated"]', {
            timeout: 90_000,
            state: 'attached',
          });
        } catch (err) {
          await diagnose(page, 'wgm-login-callback');
          throw err;
        }

        // …as the right person. The name comes from the verified token's
        // `preferred_username`, not from anything the browser could have said.
        const who = await page.textContent('#who');
        expect(who).toContain(SMOKE_USER);

        // Stage 9 enrolls from this same signed-in page.
        progress('enrolling a device from the UI', 'device enrolled');
        await page.fill('#label', 'e2e laptop');
        const download = await Promise.all([
          page.waitForEvent('download', { timeout: 60_000 }),
          page.click('#submit', { timeout: 15_000 }),
        ]).then(([d]) => d);

        const file = await download.path();
        if (!file) throw new Error('the browser produced no downloadable config');
        clientConfig = await Bun.file(file).text();
        expect(clientConfig).toContain('[Interface]');
        expect(clientConfig).toContain('PrivateKey =');
        // The private key was generated in the browser and never sent anywhere.
        // The address came from the pool the tunnel reserved for this app.
        expect(clientConfig).toMatch(/Address = 10\.255\.255\.\d+\/32/);

        // ── Sign out ends the session AT THE IDP, not just in this tab ────
        //
        // Dropping the local token alone would look identical from inside the
        // page and be worth nothing: authentik still holds its session cookie,
        // so the next visitor on this browser is signed straight back in
        // without a prompt. What makes the button real is `end_session_endpoint`
        // surviving the whole chain — authentik publishes it in discovery, the
        // app relays it through `/auth/config`, the page navigates to it. This
        // asserts the end of that chain, which is the only end that can see all
        // of it.
        //
        // RULE 7.6 — watched failing. Drop `end_session_endpoint` from the
        // object `discover()` returns in `server/src/auth.ts` and the page
        // takes its local-only fallback branch: it stays on the manager's own
        // origin and the wait below times out.
        progress('signing out', 'idp session ended');
        expect(await page.locator('#signout').isHidden()).toBe(false);
        await page.click('#signout', { timeout: 15_000 });

        let landedOn = page.url();
        for (let attempt = 0; attempt < 30 && landedOn.includes(MANAGER_FQDN); attempt += 1) {
          await page.waitForTimeout(1_000);
          landedOn = page.url();
        }
        // The idp's own host, reached by following the endpoint it published.
        // Not asserted as `/end-session/` exactly: authentik forwards that to
        // its invalidation flow, so the precise path is its business.
        expect(landedOn).toContain(AUTH_FQDN);

        progress.done('a member signed in, enrolled a device and signed out');
      } finally {
        await ctx.close();
      }
    }
  }, 300_000);

  // ── Stage 8 (D8, half two): a NON-member is refused ──────────────────────
  //
  // A gate only ever seen passing has not been seen working. `akadmin` is a
  // real authentik account with a known password and no membership of the
  // enrollment group, so it gets all the way to a VERIFIED token and is refused
  // by the app on the group claim — 403, not 401. That distinction is the
  // point: the refusal is an authorization decision the app made, not a failed
  // login.
  //
  // RULE 7.6 — watched failing. Deleting the `identity.groups.includes(...)`
  // branch in `server/src/api.ts` (proven at unit level in the same change:
  // three api.test.ts cases go red) lands akadmin on `authenticated` and this
  // test fails on the `refused` marker.
  test('stage 8: a signed-in non-member is refused by the app', async () => {
    requireStage('manager');

    progress('opening a second browser session', 'session ready');
    const browser = await browserOnLan();
    {
      // A FRESH CONTEXT, and that is the whole isolation this needs: the
      // member's context still holds their token and authentik's session
      // cookie, so reusing it would prove nothing. A separate context has
      // neither, while sharing the browser (and its proxy) avoids the
      // close-then-relaunch race documented on `browserHandle`.
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
      try {
        const page = await ctx.newPage();
        await page.goto(`https://${MANAGER_FQDN}/`, { waitUntil: 'load', timeout: 60_000 });

        progress(`signing in as ${AUTHENTIK_ADMIN} (not in ${ADMIN_GROUP})`, 'refused');
        try {
          await signIn(page, AUTHENTIK_ADMIN, AUTHENTIK_ADMIN_PASSWORD);
          await page.waitForSelector('body[data-auth-state="refused"]', {
            timeout: 90_000,
            state: 'attached',
          });
        } catch (err) {
          await diagnose(page, 'wgm-refusal');
          throw err;
        }

        // The message names the group, because someone refused here HAS signed
        // in and needs to know what to ask for.
        const refusal = await page.textContent('#refused');
        expect(refusal).toContain(ADMIN_GROUP);

        // And there is nothing here to enroll WITH: the form and the device table
        // are revealed by a successful `/api/me/devices`, which this person
        // never got. Asserted on the page rather than on the app's SQLite,
        // because the app ships with bun:sqlite and no `sqlite3` binary — a
        // shell query there falls back to its `|| echo 0` and passes vacuously.
        expect(await page.locator('#add').isHidden()).toBe(true);
        expect(await page.locator('#devices').isHidden()).toBe(true);

        progress.done('a non-member signed in and was refused');
      } finally {
        await ctx.close();
      }
    }
  }, 300_000);

  // ── Stage 9 (D9-test): the enrolled device carries traffic ───────────────
  //
  // "Brings it up" means packets, not a peer appearing in `wg show`. The client
  // is `observer-internal`: a LAN device with NO route into the segmented
  // zones, which is what makes the before/after pair meaningful.
  //
  // RULE 7.6 — watched failing. Suppressing the peer registration (skip the
  // reconcile below, or `module config set wireguard registered_peers '[]'`
  // before the redeploy) leaves the tunnel with no peer for this key: the
  // handshake never completes and the `after` curl fails exactly as the
  // `before` one did.
  test('stage 9: the enrolled config brings a real tunnel up and passes traffic', async () => {
    requireStage('manager');
    if (!clientConfig) throw new Error('Skipped: stage 7 produced no client config');

    // BEFORE. The device cannot reach the manager at its own `app`-zone address
    // — a LAN host has no route into the 10-net, which is exactly what an
    // `internalDevice` observer models. Asserted first, so "it works afterwards"
    // cannot pass vacuously.
    //
    // The app's own address rather than the ingress's: `webIngressIp` is the
    // LAN-facing DNAT and is reachable WITHOUT a tunnel by design, so using it
    // here would assert nothing. `/-/health` is unauthenticated on purpose (a
    // probe needing a credential probes the credential), which makes it the
    // honest thing to reach for — this stage is about packets, not auth.
    progress('checking the app is unreachable without the tunnel', 'unreachable, as expected');
    const hostVars = await net.exec(
      'management',
      'grep -rh "^target_ip:" /root/.local/share/celilo/modules/wireguard-manager/generated',
    );
    const appAddress = hostVars.stdout.split('\n')[0].replace('target_ip:', '').trim();
    expect(appAddress).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(appAddress.startsWith(ZONE_SUBNETS.app.split('.').slice(0, 3).join('.'))).toBe(true);
    await probe().assertUnreachable({ from: 'internalDevice', host: appAddress, port: APP_PORT });

    // THE RECONCILE IS THE ONLY STEP. There is deliberately no
    // `module deploy wireguard` here, and its absence is the assertion.
    //
    // This stage used to run one, and that is how celilo#928 shipped and
    // survived: `registerClient` wrote the peer into celilo's config and
    // nothing applied it, so an enrolled device showed as `active` while the
    // interface had never heard of its key. The suite passed throughout, at
    // full strength — a real tunnel, real packets — because the test performed
    // by hand the step the product was missing, and a comment here rationalised
    // that step as part of the design rather than as the gap it was.
    //
    // A gate that supplies the product's missing work cannot see it missing. So
    // the reconcile stands alone: it is what the timer fires in production, and
    // everything after this line must follow from it and nothing else.
    //
    // Run explicitly rather than waiting on `timer.tick.1m`, which is a matter
    // of not spending 60s of the budget on a clock — the hook, its arguments
    // and its effects are exactly what the tick would produce.
    //
    // RULE 7.6 — watched failing. Revert `applyThenPersist` in
    // `modules/wireguard/scripts/control-plane-vpn-functions.ts` to a bare
    // `persist()` and this stage fails at the `wg show` assertion below: the
    // registration lands in `registered_peers` and never on the interface.
    progress('reconciling the new device onto the tunnel', 'peer provisioned');
    await net.celilo('module run-hook wireguard-manager reconcile_clients', 120_000);

    const clientAddress = /Address = (10\.255\.255\.\d+)/.exec(clientConfig)?.[1];
    expect(clientAddress).toBeTruthy();
    const peers = await net.exec('fw-main', 'wg show wg0 allowed-ips');
    expect(peers.stdout).toContain(`${clientAddress}/32`);

    // Bring the interface up from the file the BROWSER produced, unedited.
    // base64 rather than a heredoc: `net.exec` wraps the command for an outer
    // host shell, where `\n` in a JSON-stringified payload stays literal and a
    // heredoc body would absorb every command after it.
    progress('bringing the tunnel up on the LAN device', 'interface up');
    const encoded = Buffer.from(clientConfig, 'utf-8').toString('base64');
    const install = await net.exec(
      CLIENT,
      `mkdir -p /etc/wireguard && echo ${encoded} | base64 -d > /etc/wireguard/wg0.conf && chmod 0600 /etc/wireguard/wg0.conf && wg-quick up wg0`,
      60_000,
    );
    if (install.exitCode !== 0) {
      throw new Error(`wg-quick up failed on ${CLIENT}: ${install.stderr || install.stdout}`);
    }

    // A handshake, not merely an interface. `latest-handshakes` reports 0 until
    // the peers have actually agreed, so this is the tunnel existing rather than
    // being configured.
    progress('waiting for the handshake', 'handshake complete');
    await net.waitFor(
      async () => {
        const hs = await net.exec(CLIENT, 'wg show wg0 latest-handshakes', 20_000);
        return /\s[1-9]\d*\s*$/m.test(hs.stdout.trim());
      },
      60_000,
      'WireGuard handshake with the control-plane tunnel',
    );

    // AFTER. The same address that was unreachable a moment ago now answers,
    // and it answers OVER THE TUNNEL — the route for it is wg0's.
    progress('reaching the app over the tunnel', 'traffic flows');
    const route = await net.exec(CLIENT, `ip route get ${appAddress}`, 20_000);
    expect(route.stdout).toContain('wg0');

    const reached = await net.exec(
      CLIENT,
      `curl -sS --max-time 10 http://${appAddress}:${APP_PORT}/-/health`,
      30_000,
    );
    expect(reached.exitCode).toBe(0);
    expect(reached.stdout).toContain('"ok":true');

    progress.done('a device enrolled in the browser carries real traffic');
  }, 600_000);
});
