/**
 * Enrolling and revoking clients through `control_plane_vpn`, end to end.
 *
 * This is the capability half of `wireguard-manager`: what a consumer can do to
 * the admin tunnel, and — more importantly — what it CANNOT. The manager's own
 * app and UI are not what is under test here, so the consumer is a pair of
 * throwaway fixtures (`hello-vpn-alpha`, `hello-vpn-beta`) that do nothing but
 * call the capability. Two of them, because one cannot answer "does revoking
 * alpha leave beta alone?".
 *
 * THE ASSERTION THAT MATTERS is the last one: revoking the final registered
 * client leaves ZERO registered peers and the tunnel keeps serving the peer the
 * operator declared by hand. That is celilo#765 — where an empty list meant
 * "adopt whatever is running", the last peer could not be revoked at all, and a
 * hand-added peer rode along on every deploy unreported.
 *
 * WHY EVERY STAGE REDEPLOYS WIREGUARD. `revokeClient` and `registerClient` only
 * rewrite the provider's `registered_peers` config; they do not touch the box.
 * The tunnel is re-rendered by the provider's own deploy, so "the peer left the
 * box" is only true after one. Asserting before it would be asserting a thing
 * celilo does not claim.
 *
 * Assertions are made against the LIVE interface (`wg show wg0 peers`) rather
 * than the rendered file wherever the claim is about what the tunnel is serving.
 * The rendered file is the right source for "nothing ASKED for this"; the live
 * interface is the right source for "this peer is gone".
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const MODULES_DIR = join(import.meta.dir, '..', '..');
const WIREGUARD_DIR = join(MODULES_DIR, 'wireguard');
const ALPHA_DIR = join(MODULES_DIR, 'hello-vpn-alpha');
const BETA_DIR = join(MODULES_DIR, 'hello-vpn-beta');

const VPN_SUBNET = '10.255.255.0/24';
const VPN_SERVER = '10.255.255.1/24';
const LISTEN_PORT = 51820;
const CADDY_IP = '10.226.10.10';
/** The firewall IS the VPN host — the tunnel terminates where the ruleset is rendered. */
const FIREWALL_IP = '10.226.1.254';

/**
 * The operator's own peer, declared by hand and deliberately OUTSIDE the pool.
 * `validate_config` refuses a declared peer inside `client_pool`, because the two
 * allocators cannot see each other — the range is divided, not negotiated.
 */
const OPERATOR_PEER_IP = '10.255.255.10';

/** The range consumers may allocate from. A strict subset of the client subnet. */
const CLIENT_POOL = '10.255.255.128/25';
const ALPHA_IP = '10.255.255.130';
const BETA_IP = '10.255.255.131';

let net: NetworkHandle;
let stageError: string | null = null;
let operatorKey = '';
let alphaKey = '';
let betaKey = '';

function requireStage(stage: string): void {
  if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
}

/** Peers the tunnel is ACTUALLY serving, read off the live interface. */
async function livePeers(): Promise<string[]> {
  const out = await net.exec('fw-main', 'wg show wg0 peers');
  return out.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** celilo's own record of what it registered THROUGH the capability. */
async function registeredPeers(): Promise<string> {
  const out = await net.celilo('module config get wireguard registered_peers', { check: false });
  return out.stdout;
}

/**
 * Re-render the tunnel from `peers` ∪ `registered_peers` (design D3).
 *
 * `wg syncconf`, never `wg-quick down` — the tunnel being reconfigured is the
 * operator's own access to this box.
 */
async function redeployTunnel(): Promise<void> {
  await net.celilo('module deploy wireguard', 240_000);
}

describe('clients enroll and revoke through control_plane_vpn', () => {
  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: a tunnel with one hand-declared peer ─────────────────────────
  test('stage 1: the tunnel deploys with an operator-declared peer', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ caddy: CADDY_IP })
        .observe('publicInternet')
        .start();

      progress('deploying firewall', 'firewall deployed');
      await net.deployFirewall();
      // The UPSTREAM firewall. On `default`fw-main holds only RFC1918 legs and
      // owns no external edge, so `exposeService` delegates the public half to
      // greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('publishing modules', 'modules published');
      await net.publishModule(WIREGUARD_DIR);
      await net.publishModule(ALPHA_DIR);
      await net.publishModule(BETA_DIR);

      progress('generating client keys', 'keys generated');
      // Real keypairs, generated the way a client would. Only the public half
      // ever reaches celilo — which is the property the whole design rests on.
      for (const name of ['operator', 'alpha', 'beta']) {
        await net.exec('observer-public', `umask 077; wg genkey > /tmp/${name}.key`);
      }
      operatorKey = (
        await net.exec('observer-public', 'wg pubkey < /tmp/operator.key')
      ).stdout.trim();
      alphaKey = (await net.exec('observer-public', 'wg pubkey < /tmp/alpha.key')).stdout.trim();
      betaKey = (await net.exec('observer-public', 'wg pubkey < /tmp/beta.key')).stdout.trim();
      expect(operatorKey).toHaveLength(44);
      expect(alphaKey).toHaveLength(44);
      expect(betaKey).toHaveLength(44);

      progress('configuring wireguard', 'wireguard configured');
      await net.celilo('module import wireguard');
      await net.celilo(`module config set wireguard host_ip ${FIREWALL_IP}`);
      await net.celilo('module config set wireguard interface wg0');
      await net.celilo(`module config set wireguard listen_port ${LISTEN_PORT}`);
      // The VPN's range is celilo's, not the module's, so it is DECLARED as a
      // network and the module reads it.
      await net.celilo(`system config set network.control-plane-vpn.subnet ${VPN_SUBNET}`);
      await net.celilo(`module config set wireguard server_address ${VPN_SERVER}`);
      await net.celilo(`module config set wireguard client_pool ${CLIENT_POOL}`);
      await net.celilo(
        `module config set wireguard peers '${JSON.stringify([
          {
            name: 'operator-laptop',
            public_key: operatorKey,
            allowed_ips: `${OPERATOR_PEER_IP}/32`,
            persistent_keepalive: 25,
          },
        ])}'`,
      );

      progress('deploying wireguard', 'tunnel up');
      await redeployTunnel();

      const peers = await livePeers();
      expect(peers).toContain(operatorKey);
      expect(peers).toHaveLength(1);

      progress.done('tunnel serving one hand-declared peer');
    } catch (err) {
      stageError = `tunnel: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // ── Stage 2 (task 7.1): a consumer enrolls through the capability ──────────
  test('stage 2: a consumer enrolls a client and it reaches the box', async () => {
    requireStage('tunnel');

    progress('deploying hello-vpn-alpha', 'alpha enrolled');
    await net.celilo('module import hello-vpn-alpha');
    await net.celilo(`module config set hello-vpn-alpha client_public_key ${alphaKey}`);
    await net.celilo(`module config set hello-vpn-alpha client_address ${ALPHA_IP}`);
    await net.celilo('module deploy hello-vpn-alpha', 120_000);

    // celilo has recorded it, under `registered_peers` — SEPARATE from the
    // operator's `peers`, so a machine can never rewrite what a human typed.
    const registered = await registeredPeers();
    expect(registered).toContain(alphaKey);
    expect(registered).not.toContain(operatorKey);

    await redeployTunnel();

    const peers = await livePeers();
    expect(peers).toContain(alphaKey);
    // The union, not a replacement: the operator's peer is still served.
    expect(peers).toContain(operatorKey);
    expect(peers).toHaveLength(2);

    progress.done('the enrolled client is on the tunnel, beside the declared peer');
  }, 300_000);

  // ── Stage 3: a second consumer, so scoping can be checked at all ──────────
  test('stage 3: a second consumer enrolls without disturbing the first', async () => {
    requireStage('tunnel');

    progress('deploying hello-vpn-beta', 'beta enrolled');
    await net.celilo('module import hello-vpn-beta');
    await net.celilo(`module config set hello-vpn-beta client_public_key ${betaKey}`);
    await net.celilo(`module config set hello-vpn-beta client_address ${BETA_IP}`);
    await net.celilo('module deploy hello-vpn-beta', 120_000);
    await redeployTunnel();

    const peers = await livePeers();
    expect(peers).toContain(alphaKey);
    expect(peers).toContain(betaKey);
    expect(peers).toContain(operatorKey);
    expect(peers).toHaveLength(3);

    progress.done('two enrolled clients and one declared peer');
  }, 300_000);

  // ── Stage 4: revocation is scoped to the consumer that asked ──────────────
  test('stage 4: removing one consumer revokes only its own client', async () => {
    requireStage('tunnel');

    progress('removing hello-vpn-beta', 'beta revoked');
    await net.celilo('module remove hello-vpn-beta --force', 180_000);
    await redeployTunnel();

    const peers = await livePeers();
    expect(peers).not.toContain(betaKey);
    expect(peers).toContain(alphaKey);
    expect(peers).toContain(operatorKey);
    expect(peers).toHaveLength(2);

    progress.done("beta is gone and nobody else's client moved");
  }, 300_000);

  // ── Stage 5 (task 7.2): the LAST client — celilo#765 ──────────────────────
  test('stage 5: revoking the LAST registered client removes it from the box', async () => {
    requireStage('tunnel');

    // The regression this whole change exists to prevent. Before
    // import-on-adopt, an empty registered set meant "adopt whatever is
    // running", so the last peer could not be revoked: the render carried
    // forward the very peer that had just been removed.
    progress('removing hello-vpn-alpha', 'last client revoked');
    await net.celilo('module remove hello-vpn-alpha --force', 180_000);

    const registered = await registeredPeers();
    expect(registered).not.toContain(alphaKey);

    await redeployTunnel();

    const peers = await livePeers();
    expect(peers).not.toContain(alphaKey);
    // ZERO registered clients, and the operator's own peer untouched — the
    // tunnel the operator reaches this box through is still up. That pairing is
    // the whole point: "revoke everything the capability registered" must never
    // mean "cut the operator off".
    expect(peers).toContain(operatorKey);
    expect(peers).toHaveLength(1);

    progress.done('the last enrolled client is gone; the operator keeps their access');
  }, 300_000);

  // ── Stage 6: a consumer cannot reach an operator's peer ───────────────────
  test('stage 6: a consumer cannot revoke a peer the operator declared', async () => {
    requireStage('tunnel');

    // Re-enroll alpha, then point it at the OPERATOR's key and remove it. Its
    // revoke hook asks the capability to revoke that key. The capability can
    // only reach what it registered, so the answer must be "not found" and the
    // operator's peer must survive — asserted rather than assumed, because this
    // is the one thing a buggy consumer could do that an operator could not undo
    // from the far side of a tunnel that just went down.
    progress('re-enrolling alpha, aimed at the operator key', 'attempt refused');
    await net.celilo('module import hello-vpn-alpha');
    await net.celilo(`module config set hello-vpn-alpha client_public_key ${alphaKey}`);
    await net.celilo(`module config set hello-vpn-alpha client_address ${ALPHA_IP}`);
    await net.celilo('module deploy hello-vpn-alpha', 120_000);

    await net.celilo(`module config set hello-vpn-alpha client_public_key ${operatorKey}`);
    await net.celilo('module remove hello-vpn-alpha --force', 180_000);
    await redeployTunnel();

    const peers = await livePeers();
    expect(peers).toContain(operatorKey);

    progress.done("the operator's peer is out of the capability's reach");
  }, 300_000);
});
