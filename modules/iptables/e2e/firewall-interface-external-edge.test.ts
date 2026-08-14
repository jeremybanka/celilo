/**
 * The other half of interface classification: a firewall that DOES own the
 * public edge (openspec/changes/firewall-interface-classification, §11.2/§11.7).
 *
 * The `direct-internet` topology puts fw-main straight on `isp-external` with a
 * publicly routable address and no upstream router. Its companion test
 * (`firewall-interface-classification.test.ts`) runs the `default` topology,
 * where fw-main holds only RFC 1918 legs and delegates the external half
 * upstream. Both shapes, or the classifier is only half tested — and the half
 * left untested would be the one where getting it wrong severs the fleet from
 * the internet.
 *
 * WHAT THIS PINS DOWN. `external` is the RESIDUAL role: publicly routable and
 * matching no declared zone. It is never subnet-matched, because no operator
 * declares a subnet for the internet. So the WAN leg here has exactly the same
 * "no declared subnet contains it" property as the alien segment in the
 * companion test, and the ONLY thing separating them is routability. Get that
 * distinction wrong in either direction and the damage is severe: treat the WAN
 * leg as alien and celilo isolates the firewall's own internet connection;
 * treat an alien segment as external and celilo silently adopts a cable nobody
 * declared as its public edge.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { externalWanIp, network, progress, publicResolverIp } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const IPTABLES_MODULE_DIR = join(import.meta.dir, '..');
const KNOT_MODULE_DIR = join(import.meta.dir, '..', '..', 'knot-unbound-internal');

const DOMAIN = 'iamtheinternet.org';
const DNS_IP = '10.226.10.53';
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

/** The legs this topology wires, plus the WAN. */
const EXPECTED_ZONE_LEGS = ['internal', 'dmz', 'app', 'secure'] as const;

/**
 * The interface holding a given address, read off the box.
 *
 * Parsed in JS rather than with `awk '{print $2}'`: `net.exec` wraps the command
 * in a host-side `bash -c "…"`, so single quotes terminate the wrapping early
 * and `$2` is expanded by the OUTER shell to empty. The pipeline then returns
 * nothing and the assertion built on it becomes vacuous.
 */
async function ifaceHolding(net: NetworkHandle, address: string): Promise<string> {
  const addrs = await net.exec('fw-main', 'ip -o addr show scope global');
  const escaped = address.replace(/\./g, '\\.');
  const match = new RegExp(`^\\d+:\\s+(\\S+)\\s+inet\\s+${escaped}\\b`, 'm').exec(addrs.stdout);
  if (!match) throw new Error(`no interface on fw-main holds ${address}:\n${addrs.stdout}`);
  return match[1] as string;
}

describe('interface classification on a firewall that owns the external edge', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(stage: string) {
    if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('the public leg converges as the external edge, not as something alien', async () => {
    try {
      net = await network().topology('direct-internet').dmz({ 'dns-int': DNS_IP }).start();

      progress('publishing local modules', 'modules published');
      await net.publishModule(IPTABLES_MODULE_DIR);
      await net.publishModule(KNOT_MODULE_DIR);

      progress('deploying the firewall', 'firewall deployed');
      await net.deployFirewall();

      // The premise: fw-main really does hold the public address. If this is
      // false the test proves nothing about `external`.
      const addrs = await net.exec('fw-main', 'ip -o addr show scope global');
      expect(addrs.stdout).toContain(externalWanIp());

      progress('adding the dmz machine', 'machine added');
      await net.celilo(
        `machine add ${DNS_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
      );

      progress('configuring the resolver', 'resolver configured');
      await net.celilo('module import namecheap');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module deploy namecheap');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);

      // THE ASSERTION, and it is the whole test: this converge must SUCCEED.
      // The WAN leg matches no declared subnet, exactly like an alien segment.
      // Only its routability separates them, so a classifier that resolved that
      // the wrong way would refuse here — on the firewall's own uplink.
      progress('converging the firewall', 'converge complete');
      await net.celilo('module deploy knot-unbound-internal', 240_000);

      progress.done('the public leg was accepted as the external edge');
    } catch (err) {
      stageError = `converge: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  test('the baseline covers the WAN leg alongside every zone leg', async () => {
    requireStage('converge');

    const baseline = await net.celilo('module config get iptables interface_baseline');
    const names = (baseline.stdout.split('=')[1] ?? '')
      .trim()
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);

    // One more than the default topology: the zone legs plus the edge. If the
    // WAN leg were being dropped rather than classified, the count is where it
    // would show.
    expect(names.length).toBe(EXPECTED_ZONE_LEGS.length + 1);
    expect(new Set(names).size).toBe(names.length);

    // And the interface that actually holds the public address is one of them.
    const wanIface = await ifaceHolding(net, externalWanIp());
    expect(names).toContain(wanIface);

    // The operator-facing surface says the same thing: that leg is the WAN
    // edge, not something alien. Strip ANSI and clack's `│  ` gutter first.
    const listed = await net.celilo('firewall interface list');
    const lines = listed.stdout
      // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI is the point
      .replace(/\x1b\[[0-9;]*m/g, '')
      .split('\n')
      .map((l) => l.replace(/^[\s│|]+/, ''));
    expect(lines.some((l) => l.startsWith(wanIface) && l.includes('the WAN edge'))).toBe(true);
    expect(lines.some((l) => l.includes('ALIEN'))).toBe(false);
  }, 60_000);

  test('owning the edge means translating out of it', async () => {
    requireStage('converge');

    const wanIface = await ifaceHolding(net, externalWanIp());

    // A firewall that owns its edge NATs out of it. On the default topology the
    // same assertion would be false — there the translation happens upstream —
    // which is what makes this a real difference between the two shapes rather
    // than a restatement of the test above.
    const nat = await net.exec('fw-main', 'iptables-save -t nat');
    expect(nat.stdout).toMatch(new RegExp(`-A POSTROUTING .*-o ${wanIface} -j MASQUERADE`));

    // The edge is never isolated: it is the default route, and D11 says the
    // default route leaves through `internal` or `external`.
    const filter = await net.exec('fw-main', 'iptables-save -t filter');
    expect(filter.stdout).not.toContain(`-A INPUT -i ${wanIface} -j DROP`);
    expect(filter.stdout).not.toContain(`-A FORWARD -i ${wanIface} -j DROP`);
  }, 60_000);

  test('a converge with nothing changed renders the identical ruleset (§11.7)', async () => {
    requireStage('converge');

    const rules = (dump: string): string[] =>
      dump
        .split('\n')
        .filter((l) => l.startsWith('-A') || l.startsWith(':'))
        .map((l) => l.replace(/\[\d+:\d+\]/g, ''));

    const before = await net.exec('fw-main', 'iptables-save -t filter');
    const beforeNat = await net.exec('fw-main', 'iptables-save -t nat');

    progress('converging again with nothing changed', 'second converge complete');
    await net.celilo('module deploy knot-unbound-internal', 240_000);

    expect(rules((await net.exec('fw-main', 'iptables-save -t filter')).stdout)).toEqual(
      rules(before.stdout),
    );
    expect(rules((await net.exec('fw-main', 'iptables-save -t nat')).stdout)).toEqual(
      rules(beforeNat.stdout),
    );
  }, 300_000);
});
