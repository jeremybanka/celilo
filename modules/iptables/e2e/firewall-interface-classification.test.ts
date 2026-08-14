/**
 * Interface classification, end to end, on the production shape
 * (openspec/changes/firewall-interface-classification, §11.1/11.3/11.4/11.6/11.7).
 *
 * The DEFAULT topology: fw-main holds internal/dmz/app/secure legs and no WAN,
 * routing out through fw-isp. That is what the fleet looks like, so it is what
 * the classifier is tested against.
 *
 * The narrative these tests walk is the whole design, in order:
 *
 *   1. celilo has never converged this firewall and finds an interface nothing
 *      declares. It REFUSES and applies nothing. It cannot know whether that
 *      cable is a forgotten test lead or the operator's only way in.
 *   2. The operator resolves it. Now celilo understands every interface, and
 *      records that fact as the baseline.
 *   3. A NEW undeclared interface appears afterwards. That is a different
 *      claim — the box was understood and something changed — so it is
 *      isolated rather than refused.
 *
 * WHAT TRIGGERS A CONVERGE. Deploying `iptables` does NOT: its `on_install`
 * writes the zone subnets to system config and stops. The ruleset is converged
 * when a consuming module calls `firewall.exposeService`, so every stage here
 * drives the converge the way the fleet does — by deploying the resolver. A
 * first draft of this test deployed only the firewall, saw a green deploy, and
 * concluded classification did not refuse; it had simply never run.
 *
 * ON THE ALIEN SEGMENT BEING REAL. `attachAlienSegment` creates an actual
 * docker network celilo has no subnet for and plugs real containers into it.
 * A dummy link or a stubbed interface table would test the fixture; this tests
 * what celilo finds on the box. It also puts a live peer on the far side, which
 * is what lets step 3 assert isolation by REACHABILITY — the segment can no
 * longer reach a service on the firewall — instead of by grepping
 * `iptables-save` for a rule string. A rule that is present but ineffective
 * reads identically to one that works.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { ZONE_SUBNETS, network, progress, publicResolverIp } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

const IPTABLES_MODULE_DIR = join(import.meta.dir, '..');
const KNOT_MODULE_DIR = join(import.meta.dir, '..', '..', 'knot-unbound-internal');

const DOMAIN = 'iamtheinternet.org';
const DNS_IP = '10.226.10.53';
const TSIG_KEY = 'Y2VsaWxvLWludGVybmFsLWRucy10ZXN0LWtleQ==';

/**
 * RFC 1918 space no zone declares — so it is ALIEN, not `external`: `external`
 * is the residual for a PUBLICLY ROUTABLE address celilo cannot attribute, and
 * this is deliberately neither routable nor attributable.
 */
const ALIEN_SUBNET = '172.31.99.0/24';

/** The legs the default topology wires fw-main to. */
const EXPECTED_LEGS = ['internal', 'dmz', 'app', 'secure'] as const;

/** The consuming module whose `exposeService` converges the firewall. */
const CONVERGE_TRIGGER = 'module deploy knot-unbound-internal';

describe('interface classification on a firewall with no external edge', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;
  let alienFirewallIp = '';

  function requireStage(stage: string) {
    if (stageError) throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
  }

  /** Can the alien segment open a TCP session to the firewall's sshd? */
  async function alienSegmentReachesFirewall(): Promise<boolean> {
    const r = await net.exec(
      'dns-int',
      `timeout 3 bash -c '</dev/tcp/${alienFirewallIp}/22' 2>/dev/null && echo REACHABLE || echo BLOCKED`,
    );
    return r.stdout.includes('REACHABLE');
  }

  afterAll(async () => {
    await net?.stop();
  });

  test('a firewall celilo has never converged refuses on an interface nothing declares', async () => {
    try {
      net = await network().dmz({ 'dns-int': DNS_IP }).start();

      progress('publishing local modules', 'modules published');
      await net.publishModule(IPTABLES_MODULE_DIR);
      await net.publishModule(KNOT_MODULE_DIR);

      progress('deploying the firewall', 'firewall deployed');
      await net.deployFirewall();

      progress('adding the dmz machine', 'machine added');
      await net.celilo(
        `machine add ${DNS_IP} --ssh-user root --ssh-key-file /root/.ssh/id_ed25519 --zone dmz`,
      );

      // fw-main has no external edge on this topology, so a publicly-fronted
      // service delegates its external half to the upstream router.
      progress('deploying the upstream router', 'upstream router deployed');
      await net.celilo('module import namecheap');
      await net.celilo(
        `module secret set namecheap ddns_passwords '${JSON.stringify({ [DOMAIN]: 'test123' })}'`,
      );
      await net.celilo('module deploy namecheap');
      await net.deployGreenwave();

      progress('configuring the resolver', 'resolver configured');
      await net.celilo('module import knot-unbound-internal --accept-aspects');
      await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
      await net.celilo(
        `module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`,
      );
      await net.celilo(`module config set knot-unbound-internal domain ${DOMAIN}`);

      // The cable nobody documented — plugged in before celilo has ever
      // converged this box, so there is no baseline and no way to tell a new
      // interface from one that was always there.
      progress('attaching an undeclared segment to the firewall', 'segment attached');
      const assigned = await net.attachAlienSegment({
        subnet: ALIEN_SUBNET,
        containers: ['fw-main'],
      });
      alienFirewallIp = assigned['fw-main'] as string;

      progress('converging (expected to refuse)', 'refusal captured');
      const result = await net.celilo(CONVERGE_TRIGGER, { check: false, timeoutMs: 180_000 });

      expect(result.exitCode).not.toBe(0);
      // It must NAME what it could not account for. "1 alien interface" would
      // repeat the original failure — celilo having the information and not
      // saying it.
      expect(`${result.stdout}\n${result.stderr}`).toContain(alienFirewallIp);

      progress.done('the converge refused and named the interface');
    } catch (err) {
      stageError = `refusal: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  test('the refusal applied NOTHING to the box', async () => {
    requireStage('refusal');
    // A refusal that has already written half a ruleset is not a refusal. The
    // renderer emits a marked section; its absence is the proof.
    const live = await net.exec('fw-main', 'iptables-save');
    expect(live.stdout).not.toContain('CELILO-SECTION');
  }, 60_000);

  test('with the segment removed, the converge succeeds and records a baseline', async () => {
    try {
      requireStage('refusal');

      progress('removing the undeclared segment', 'segment removed');
      await net.detachAlienSegment();

      progress('converging again', 'converge complete');
      await net.celilo(CONVERGE_TRIGGER, 240_000);

      // EVERY leg is accounted for, and the baseline is exactly that set. This
      // is the "celilo understands this box" claim, persisted.
      const baseline = await net.celilo('module config get iptables interface_baseline');
      const names = (baseline.stdout.split('=')[1] ?? '')
        .trim()
        .split(',')
        .map((n) => n.trim())
        .filter(Boolean);
      expect(names.length).toBe(EXPECTED_LEGS.length);
      // Recorded once per interface, not once per address — a leg carrying the
      // natIp and a service ingress alongside its own address is still one leg.
      expect(new Set(names).size).toBe(names.length);

      // NAMED, with the right role, through the surface an operator actually
      // reaches for. Strip ANSI and clack's `│  ` gutter first: without that a
      // line-start match silently finds nothing and reads as an absence.
      const listed = await net.celilo('firewall interface list');
      const lines = listed.stdout
        // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI is the point
        .replace(/\x1b\[[0-9;]*m/g, '')
        .split('\n')
        .map((l) => l.replace(/^[\s│|]+/, ''));
      for (const zone of EXPECTED_LEGS) {
        expect(lines.some((l) => l.includes(`zone:${zone}`))).toBe(true);
      }
      // Nothing alien, and no external edge to claim on this topology.
      expect(lines.some((l) => l.includes('ALIEN'))).toBe(false);
      expect(lines.some((l) => l.includes('the WAN edge'))).toBe(false);

      // NO EXTERNAL EDGE — the production shape. `external` is decided by
      // routability, so the assertion is that no interface holds a publicly
      // routable address: a property of the box, not of the classifier
      // reporting on itself.
      // Parsed in JS, NOT with `awk '{print $4}'`: `net.exec` wraps the command
      // in a host-side `bash -c "…"`, which eats the single quotes and expands
      // `$4` to empty. awk then prints blank lines, the filter below yields an
      // empty list, and `toEqual([])` passes without having looked at anything.
      // A vacuous assertion is worse than a missing one — it reports coverage
      // it does not have.
      const addrs = await net.exec('fw-main', 'ip -o addr show scope global');
      const allAddresses = [...addrs.stdout.matchAll(/inet (\d+\.\d+\.\d+\.\d+)/g)].map(
        (m) => m[1] as string,
      );
      expect(allAddresses.length).toBeGreaterThanOrEqual(EXPECTED_LEGS.length);
      const publiclyRoutable = allAddresses.filter(
        (ip) =>
          !ip.startsWith('10.') &&
          !ip.startsWith('192.168.') &&
          !ip.startsWith('127.') &&
          !/^172\.(1[6-9]|2\d|3[01])\./.test(ip),
      );
      expect(publiclyRoutable).toEqual([]);

      // And every leg really is declared, so "nothing alien" above is not an
      // accident of celilo knowing about fewer zones than the box has legs.
      for (const zone of EXPECTED_LEGS) {
        const subnet = await net.celilo(`system config get network.${zone}.subnet`);
        expect(subnet.stdout).toContain(ZONE_SUBNETS[zone]);
      }

      progress.done('firewall onboarded with a baseline');
    } catch (err) {
      stageError = `baseline: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  test('an interface that appears AFTER the baseline is isolated, by real signal', async () => {
    try {
      requireStage('baseline');

      // Same segment, but now with a live peer on it: the dmz resolver gets a
      // second NIC on the undeclared network. This is the unmanaged switch
      // someone hung off a spare port.
      progress('re-attaching the segment, this time with a peer', 'segment attached');
      const assigned = await net.attachAlienSegment({
        subnet: ALIEN_SUBNET,
        containers: ['fw-main', 'dns-int'],
      });
      alienFirewallIp = assigned['fw-main'] as string;

      // BEFORE. The segment can reach a service on the firewall. Without this
      // the "after" assertion proves nothing — an unreachable service is
      // unreachable whether or not celilo isolated anything.
      progress('confirming the segment reaches the firewall', 'reachability confirmed');
      await net.waitFor(
        alienSegmentReachesFirewall,
        60_000,
        'the alien segment reaches the firewall before the converge',
      );

      progress('converging with the new interface present', 'converge complete');
      await net.celilo(CONVERGE_TRIGGER, 240_000);

      // AFTER. Isolated: the same session no longer opens.
      progress('confirming the segment is isolated', 'isolation confirmed');
      await net.waitFor(
        async () => !(await alienSegmentReachesFirewall()),
        60_000,
        'the alien segment is isolated after the converge',
      );

      progress.done('the new interface was isolated');
    } catch (err) {
      stageError = `isolation: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  test('isolation never touches the default-route interface (D11)', async () => {
    requireStage('isolation');

    const route = await net.exec('fw-main', 'ip route show default');
    const egressIface = /dev (\S+)/.exec(route.stdout)?.[1];
    expect(egressIface).toBeTruthy();

    const filter = await net.exec('fw-main', 'iptables-save -t filter');
    // Something WAS isolated — otherwise this assertion is vacuous and would
    // pass just as well against a firewall that isolates nothing at all.
    expect(filter.stdout).toMatch(/-A INPUT -i \S+ -j DROP/);
    expect(filter.stdout).not.toContain(`-A INPUT -i ${egressIface} -j DROP`);
    expect(filter.stdout).not.toContain(`-A FORWARD -i ${egressIface} -j DROP`);
    expect(filter.stdout).not.toContain(`-A FORWARD -o ${egressIface} -j DROP`);
  }, 60_000);

  test('a converge with nothing changed renders the identical ruleset (§11.7)', async () => {
    requireStage('isolation');

    const before = await net.exec('fw-main', 'iptables-save -t filter');
    const beforeNat = await net.exec('fw-main', 'iptables-save -t nat');

    progress('converging again with nothing changed', 'second converge complete');
    await net.celilo(CONVERGE_TRIGGER, 240_000);

    const after = await net.exec('fw-main', 'iptables-save -t filter');
    const afterNat = await net.exec('fw-main', 'iptables-save -t nat');

    // `iptables-save` prints per-chain packet/byte counters and a timestamp
    // comment, and both move on their own. Strip them: what must be identical
    // is the RULES.
    const rules = (dump: string): string[] =>
      dump
        .split('\n')
        .filter((l) => l.startsWith('-A') || l.startsWith(':'))
        .map((l) => l.replace(/\[\d+:\d+\]/g, ''));

    expect(rules(after.stdout)).toEqual(rules(before.stdout));
    expect(rules(afterNat.stdout)).toEqual(rules(beforeNat.stdout));
  }, 300_000);
});
