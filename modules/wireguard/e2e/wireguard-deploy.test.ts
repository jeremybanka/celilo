/**
 * The admin VPN, end to end.
 *
 * What this suite exists to prove is one property: **VPN reach is produced by
 * the firewall's rendered ruleset, so a converge re-emits it instead of removing
 * it.** Before this change the VPN's rules belonged to no module, every converge
 * wiped them, and a shell script on the live firewall re-added them every second.
 *
 * So the load-bearing assertions read `/etc/iptables/rules.v4` — celilo's
 * RENDERED output — not the live table. A rule can be in the live table because
 * something out of band put it there; a rule in `rules.v4` is there because the
 * converge emitted it.
 *
 * The tests share one network and run in order; each stays inside the 5-minute
 * per-test budget.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { externalWanIp, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const VPN_SUBNET = '10.255.255.0/24';
const VPN_SERVER = '10.255.255.1/24';
const VPN_CLIENT_IP = '10.255.255.10';
const LISTEN_PORT = 51820;
const CADDY_IP = '10.226.10.10';
/** The firewall IS the VPN host — the tunnel terminates where the ruleset is rendered. */
const FIREWALL_IP = '10.226.1.254';
const WIREGUARD_MODULE_DIR = join(import.meta.dir, '..');

let net: NetworkHandle;
let clientPrivateKey = '';
let clientPublicKey = '';
let serverPublicKeyAfterFirstDeploy = '';

/** Reach rules the RENDERED ruleset grants the VPN subnet. */
async function renderedVpnReach(): Promise<string[]> {
  const r = await net.exec(
    'fw-main',
    `grep -- '-s ${VPN_SUBNET} -d ' /etc/iptables/rules.v4 || true`,
  );
  return r.stdout.split('\n').filter((l) => l.trim().length > 0);
}

async function serverPublicKey(): Promise<string> {
  return (await net.exec('fw-main', 'wg show wg0 public-key')).stdout.trim();
}

describe('wireguard admin VPN', () => {
  afterAll(async () => {
    await net?.stop();
  });

  // 7.5 — the NO-OP property. Before any wireguard module exists the rendered
  // ruleset grants no VPN reach. This is what makes composing `trustedSubnets`
  // safe to ship ahead of the module that contributes to it.
  test('renders no VPN reach before the module exists', async () => {
    net = await network()
      .topology('default')
      .dmz({ caddy: CADDY_IP })
      .observe('publicInternet')
      .start();

    progress('deploying firewall (provides dmz, app, secure)', 'firewall deployed');
    await net.deployFirewall();

    // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
    // legs and owns no external edge, so `exposeService` delegates the public half
    // to greenwave — the box that actually knows the fleet's address.
    await net.deployGreenwave();

    expect(await renderedVpnReach()).toEqual([]);
  }, 300_000);

  // 7.1 — deploying the module puts the reach in the RENDERED ruleset.
  test('deploying the module renders reach into every managed zone', async () => {
    progress('publishing + importing wireguard', 'module imported');
    await net.publishModule(WIREGUARD_MODULE_DIR);
    await net.celilo('module import wireguard');

    // fw-main is already in the machine pool — deployFirewall added it.

    // THE FIREWALL HAS NO WIREGUARD ON IT YET, and that is the point. The image
    // used to bake `wireguard-tools` in, so this suite proved the tunnel worked
    // on the one kind of host that could not exercise installation: the module
    // ran `wg --version`, found it, and moved on. On a real firewall the deploy
    // failed and told the operator to go install wireguard by hand, over the
    // access the VPN was being deployed to give them.
    const before = await net.exec(
      'fw-main',
      'command -v wg >/dev/null 2>&1 && echo PRESENT || echo ABSENT',
    );
    expect(before.stdout).toContain('ABSENT');

    // A peer whose private key the test holds, so the tunnel can be dialled.
    const pub = await net.exec(
      'observer-public',
      'umask 077; wg genkey > /tmp/client.key; wg pubkey < /tmp/client.key',
    );
    clientPublicKey = pub.stdout.trim();
    clientPrivateKey = (await net.exec('observer-public', 'cat /tmp/client.key')).stdout.trim();
    expect(clientPublicKey).toHaveLength(44);

    await net.celilo(`module config set wireguard host_ip ${FIREWALL_IP}`);
    await net.celilo('module config set wireguard interface wg0');
    await net.celilo(`module config set wireguard listen_port ${LISTEN_PORT}`);
    // The VPN's range is celilo's, not the module's — so it is defined as a
    // network and the module reads it. `module config set wireguard
    // client_subnet` no longer exists as a way to choose it
    // (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
    await net.celilo(`system config set network.control-plane-vpn.subnet ${VPN_SUBNET}`);
    await net.celilo(`module config set wireguard server_address ${VPN_SERVER}`);
    await net.celilo(
      `module config set wireguard peers '${JSON.stringify([
        {
          name: 'admin-laptop',
          public_key: clientPublicKey,
          allowed_ips: `${VPN_CLIENT_IP}/32`,
          persistent_keepalive: 25,
        },
      ])}'`,
    );

    progress('deploying wireguard', 'wireguard deployed');
    await net.celilo('module deploy wireguard', 240_000);

    const reach = await renderedVpnReach();
    expect(reach.some((l) => l.includes('-d 10.226.10.0/24'))).toBe(true);
    expect(reach.some((l) => l.includes('-d 10.226.20.0/24'))).toBe(true);
    expect(reach.some((l) => l.includes('-d 10.226.30.0/24'))).toBe(true);

    // ONE declaration, held by celilo, which firewall trust and the internal
    // resolver's views both consume — and which the deploy read rather than
    // wrote. It survives the deploy untouched.
    const vpnKey = await net.celilo('system config get network.control-plane-vpn.subnet');
    expect(vpnKey.stdout).toContain(VPN_SUBNET);
    const clientSubnet = await net.celilo('module config get wireguard client_subnet');
    expect(clientSubnet.stdout).toContain(VPN_SUBNET);

    // ...and exposes its listen port like any other service.
    const rendered = (await net.exec('fw-main', 'cat /etc/iptables/rules.v4')).stdout;
    expect(rendered).toContain(`--dport ${LISTEN_PORT}`);

    serverPublicKeyAfterFirstDeploy = await serverPublicKey();
    expect(serverPublicKeyAfterFirstDeploy).toHaveLength(44);
  }, 300_000);

  // 7.3 — REAL SIGNAL. Dial the tunnel from the public internet and reach a
  // service in a segmented zone. A rule string is not evidence; a packet is.
  test('the module installed wireguard on a host that did not have it', async () => {
    const after = await net.exec(
      'fw-main',
      'command -v wg >/dev/null 2>&1 && echo PRESENT || echo ABSENT',
    );
    expect(after.stdout).toContain('PRESENT');
  }, 60_000);

  test('a public-internet client dials in and reaches a dmz host over the tunnel', async () => {
    // The WAN address comes from the topology constant, not a literal: this
    // grep hardcoded the old `100.100.` prefix and the renumber to TEST-NET-3
    // left it behind, so it matched nothing and the endpoint became empty.
    //
    // The endpoint is the FLEET's public address, and on this topology that is
    // greenwave's — not fw-main's. fw-main is downstream with only RFC1918 legs,
    // so `exposeService` delegated the public half upstream and greenwave DNATs
    // 51820/UDP down to fw-main's natIp. Looking for the WAN address on fw-main
    // finds nothing, correctly, and the endpoint would come out empty.
    //
    // `grep -oF`, not `-oE`: a fixed-string match needs no dot escaping. The
    // escaped-regex form of this line has been wrong twice — once left behind by
    // the TEST-NET-3 renumber, once over-escaped in the repair (`\\.` reaches the
    // shell as a literal backslash). Nothing here needs a regex.
    //
    // No `$N` field references either: `net.exec` wraps the command in a host
    // shell, which expands `$4` to empty BEFORE the container sees it.
    const expectedWanIp = externalWanIp();
    const externalIp = (
      await net.exec(
        'fw-isp',
        `ip -4 -o addr show scope global | grep -oF '${expectedWanIp}' | head -1`,
      )
    ).stdout.trim();
    expect(externalIp).toBe(expectedWanIp);

    const conf = [
      '[Interface]',
      `PrivateKey = ${clientPrivateKey}`,
      `Address = ${VPN_CLIENT_IP}/32`,
      '',
      '[Peer]',
      `PublicKey = ${serverPublicKeyAfterFirstDeploy}`,
      `Endpoint = ${externalIp}:${LISTEN_PORT}`,
      // The managed zones only — NOT 0.0.0.0/0, which would blackhole the
      // container's own network and make the failure look like a VPN problem.
      'AllowedIPs = 10.226.10.0/24,10.226.20.0/24,10.226.30.0/24',
      'PersistentKeepalive = 25',
    ].join('\n');

    progress('dialling the VPN from the public internet', 'tunnel up');
    // Delivered base64: `net.exec` wraps the command for a host shell, where a
    // JSON-escaped `\n` survives as a LITERAL backslash-n. Writing the config
    // that way produced a single unparseable line — and because the failure was
    // in setup, it surfaced 90s later as "handshake timeout", pointing at the
    // VPN instead of at the here-doc. Base64 is one shell-safe token with no
    // newlines to mangle.
    const confB64 = Buffer.from(conf, 'utf8').toString('base64');
    const up = await net.exec(
      'observer-public',
      `mkdir -p /etc/wireguard && echo ${confB64} | base64 -d > /etc/wireguard/wg0.conf && chmod 600 /etc/wireguard/wg0.conf && wg-quick up wg0`,
      90_000,
    );
    // Assert the SETUP succeeded, so its failure reports itself rather than
    // masquerading as a timeout in the assertion that follows.
    expect(up.exitCode).toBe(0);
    const wgUp = await net.exec('observer-public', 'wg show wg0');
    expect(wgUp.exitCode).toBe(0);

    await net.waitFor(
      async () => {
        const hs = await net.exec('observer-public', 'wg show wg0 latest-handshakes');
        return /\t[1-9]\d*/.test(hs.stdout);
      },
      90_000,
      'VPN handshake',
      async () => (await net.exec('observer-public', 'wg show')).stdout,
    );

    progress('reaching the dmz host from inside the tunnel', 'reached over VPN');
    const ping = await net.exec('observer-public', `ping -c 3 -W 5 -I wg0 ${CADDY_IP}`, 60_000);
    expect(ping.exitCode).toBe(0);
  }, 300_000);

  // 7.7 — adopt-in-place. Redeploying must not regenerate the server key or drop
  // the session: on the real fleet the tunnel is the operator's recovery path and
  // may be the channel the change is applied over.
  test('redeploying adopts the running tunnel — same key, session survives', async () => {
    const handshakeBefore = (
      await net.exec('observer-public', 'wg show wg0 latest-handshakes')
    ).stdout.trim();
    expect(handshakeBefore).not.toBe('');

    progress('redeploying wireguard over the live tunnel', 'redeployed in place');
    await net.celilo('module run-hook wireguard on_install', 240_000);

    expect(await serverPublicKey()).toBe(serverPublicKeyAfterFirstDeploy);

    const peers = (await net.exec('fw-main', 'wg show wg0 peers')).stdout;
    expect(peers).toContain(clientPublicKey);

    // The session itself is still carrying traffic — not merely re-established.
    const ping = await net.exec('observer-public', `ping -c 2 -W 5 -I wg0 ${CADDY_IP}`, 60_000);
    expect(ping.exitCode).toBe(0);
  }, 300_000);

  // 7.2 — THE core promise. An UNRELATED module triggers a converge; the reach
  // must come back with it, because the converge EMITS it. This is the exact
  // regression fw-keeper.sh existed to paper over.
  test('reach survives a converge driven by an unrelated module', async () => {
    progress('deploying an unrelated module (converges the firewall)', 'converge complete');
    await net.celilo('module import namecheap');
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
    );
    await net.celilo('module deploy namecheap', 120_000);

    const reach = await renderedVpnReach();
    expect(reach.length).toBeGreaterThanOrEqual(3);

    // And no out-of-band process is holding it up.
    const keeper = await net.exec('fw-main', 'pgrep -af fw-keeper || echo NO_KEEPER');
    expect(keeper.stdout).toContain('NO_KEEPER');

    // Still real, not merely rendered.
    const ping = await net.exec('observer-public', `ping -c 2 -W 5 -I wg0 ${CADDY_IP}`, 60_000);
    expect(ping.exitCode).toBe(0);
  }, 300_000);

  /**
   * §11.5 of firewall-interface-classification.
   *
   * The test above proves the tunnel survives a converge. This one proves WHY,
   * and the distinction is now load-bearing rather than pedantic.
   *
   * `wg0` holds 10.255.255.1 — an address no zone declares. That is precisely
   * the shape of an alien interface, and once the firewall has a recorded
   * baseline, an interface celilo cannot attribute is ISOLATED: DROP rules and
   * the link taken down. Applied to `wg0` that shuts down the admin VPN, which
   * for a remote operator is the way back in.
   *
   * What stops it is ordering: the module declares the VPN subnet as system
   * config BEFORE it creates the interface (§9.1), so by the time any converge
   * reads the interface table there is a declaration covering `wg0`. Move that
   * write after the interface — the obvious refactor, since it reads like
   * bookkeeping — and celilo shuts the tunnel down on the next converge a
   * completely unrelated module happens to trigger.
   *
   * So: assert `wg0` is IN the baseline and carries no isolation rules. Reach
   * surviving is the symptom; attribution is the cause, and only the cause can
   * regress silently.
   */
  test('wg0 is attributed, not isolated, on a firewall with a baseline', async () => {
    const baseline = await net.celilo('module config get iptables interface_baseline');
    const names = (baseline.stdout.split('=')[1] ?? '')
      .trim()
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);

    // A baseline must EXIST — otherwise the firewall is still in onboarding,
    // where an unattributable interface refuses rather than isolates, and this
    // test would be passing over the wrong regime entirely.
    expect(names.length).toBeGreaterThan(0);
    expect(names).toContain('wg0');

    const filter = await net.exec('fw-main', 'iptables-save -t filter');
    expect(filter.stdout).not.toContain('-A INPUT -i wg0 -j DROP');
    expect(filter.stdout).not.toContain('-A FORWARD -i wg0 -j DROP');
    expect(filter.stdout).not.toContain('-A FORWARD -o wg0 -j DROP');

    // And the link is still up, which is the other half of isolation.
    const link = await net.exec('fw-main', 'ip -o link show wg0');
    expect(link.stdout).toContain('UP');
  }, 60_000);

  /**
   * celilo#765 — REVOKING THE LAST PEER.
   *
   * The one case that was impossible before, and the one most likely to regress.
   * The module branched on `peers.length > 0` and, seeing an empty list, appended
   * the running config's `[Peer]` blocks back onto the render. So deleting the
   * second-to-last peer worked and deleting the LAST one silently did nothing —
   * the operator saw a clean deploy and the revoked client kept its tunnel.
   *
   * Asserted on the LIVE interface (`wg show wg0 peers`), not on the rendered
   * file: a peer removed from the config but still loaded in the kernel is still
   * connected, and that is the whole defect.
   *
   * Deliberately last before the uninstall — it disconnects the client the
   * earlier tests dial in with, so nothing after it can use the tunnel.
   */
  test('revoking the LAST peer removes it from the running interface', async () => {
    const before = (await net.exec('fw-main', 'wg show wg0 peers')).stdout;
    expect(before).toContain(clientPublicKey);

    // celilo CLAIMED the tunnel on the first deploy, and that claim is what
    // makes the revocation below unambiguous. Asserted rather than assumed: if
    // the key is missing, the deploy would refuse instead of revoking, and the
    // failure would point at the revocation rather than at the missing claim.
    const claim = await net.celilo('module config get wireguard registered_peers');
    expect(claim.stdout).toContain('registered_peers');

    progress('revoking the only peer', 'peer revoked');
    await net.celilo(`module config set wireguard peers '[]'`);
    await net.celilo('module run-hook wireguard on_install', 240_000);

    const after = (await net.exec('fw-main', 'wg show wg0 peers')).stdout.trim();
    expect(after).not.toContain(clientPublicKey);
    expect(after).toBe('');

    // The interface itself survives the revocation — it is still the operator's
    // recovery path, and `wg syncconf` must not have torn it down.
    expect((await net.exec('fw-main', 'ip -o link show wg0')).stdout).toContain('UP');

    // And the revocation is real: the client can no longer reach the dmz host it
    // was reaching two tests ago. `|| true` on the ping so a non-zero exit is the
    // assertion rather than a thrown command.
    const ping = await net.exec(
      'observer-public',
      `ping -c 2 -W 5 -I wg0 ${CADDY_IP} >/dev/null 2>&1 && echo REACHED || echo BLOCKED`,
      60_000,
    );
    expect(ping.stdout).toContain('BLOCKED');
  }, 300_000);

  // 7.4 — withdrawal removes the reach, and the converge stops emitting it.
  test('uninstalling withdraws the reach and restores the no-op baseline', async () => {
    progress('removing wireguard', 'reach withdrawn');
    await net.celilo('module remove wireguard --force', 180_000);

    expect(await renderedVpnReach()).toEqual([]);

    // Withdrawal must remove the VPN's reach and NOTHING else. Asserted against
    // what the ruleset should contain, not against a "baseline" snapshot: before
    // the first converge, `rules.v4` holds an `iptables-save` dump written by
    // ensureEgressNat, not a rendered set — comparing the two is apples to
    // oranges, and a test that captured it would pass for the wrong reason.
    const reachLines = (await net.exec('fw-main', 'cat /etc/iptables/rules.v4')).stdout
      .split('\n')
      .filter((l) => /^-A FORWARD -s .* -d .* -j ACCEPT$/.test(l));

    // Control-plane trust survives — the withdrawal did not take celilo's own
    // management reach with it.
    expect(reachLines.filter((l) => l.includes('-s 10.226.1.0/24 -d '))).toHaveLength(3);
    // The data-plane tier matrix is intact.
    expect(reachLines).toContain('-A FORWARD -s 10.226.10.0/24 -d 10.226.20.0/24 -j ACCEPT');
    expect(reachLines).toContain('-A FORWARD -s 10.226.20.0/24 -d 10.226.30.0/24 -j ACCEPT');
    // ...and nothing at all is trusted from the VPN range any more.
    expect(reachLines.filter((l) => l.includes(VPN_SUBNET))).toEqual([]);

    // The UDP DNAT goes too, and this half is the one that changed hands
    // (openspec/changes/consumer-removal-cleanup, D12): wireguard's own
    // `on_uninstall` used to call `firewall.unexposeService`, and no longer
    // does — the FIREWALL withdraws it, from its `on_consumer_removed` hook.
    // The assertion is deliberately the same as before, against real iptables
    // output: if the migration is wrong, the rule is simply still here.
    const natRules = (await net.exec('fw-main', 'iptables -t nat -L PREROUTING -n')).stdout;
    expect(natRules).not.toContain(`dpt:${LISTEN_PORT}`);

    progress.done('VPN reach is rendered, survives converge, and is real');
  }, 300_000);
});
