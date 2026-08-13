/**
 * The whole-migration test — the reason `module-pause-lifecycle` exists.
 *
 * Covers tasks 7.6, 7.8 and 7.9. An ISP physically replaced the operator's
 * GreenWave C4000XG with an Axon Q1000K. `greenwave` cannot authenticate
 * against the new hardware, so the fleet has no working edge firewall and no
 * public inbound — and the removal that would fix it is refused, because
 * `caddy` depends on the capabilities `greenwave` provides.
 *
 * The sequence under test is the one the MCP runbook tells an agent to follow:
 *
 *   pause --cascade greenwave  →  remove greenwave  →  install + deploy axon
 *   →  unpause --cascade axon  →  the port forwards are back
 *
 * VERIFY THE CONTRACT, NOT THE VERDICT. Every assertion about a port forward
 * reads it back OFF the simulated device. celilo reporting that it registered a
 * forward is not evidence the router has one, and those two things coming apart
 * is precisely what a hardware swap does.
 *
 * 7.9's `optional:` consumer is `knot-unbound-internal`, not `technitium`.
 * Both declare `optional: dhcp_server` and provide `dns_internal`, but knot is
 * 256MB/5GB against technitium's 512MB/10GB and installs apt packages rather
 * than a .NET runtime. technitium was OOM-killed here (exit 137, during
 * "Install Technitium DNS Server") once stacked on namecheap + greenwave +
 * caddy + iptables. The module-pause suite imports technitium without deploying
 * it and is green, which is what isolates the deploy as the cost.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import {
  forwardedPorts,
  greenwaveRouterIp,
  listRouterForwards,
  network,
  progress,
  publicResolverIp,
  swapRouterDevice,
} from '@celilo/e2e';

/** Matches the key modules/forgejo/e2e/forgejo-deploy.test.ts uses. */
const TSIG_KEY = 'Y2VsaWxvLWZvcmdlam8tdGVzdC10c2lnLWtleQ==';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('greenwave → axon provider swap', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(stage: string) {
    if (stageError) {
      throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
    }
  }

  afterAll(async () => {
    await net?.stop();
  });

  /** Ports the GreenWave was forwarding before the swap; compared after it. */
  let portsBefore: string[] = [];

  async function moduleState(moduleId: string): Promise<string> {
    const listed = await net.celilo('module list --json');
    const parsed = JSON.parse(listed.stdout) as {
      modules: Array<{ id: string; state: string }>;
    };
    return parsed.modules.find((m) => m.id === moduleId)?.state ?? '<absent>';
  }

  test('fleet on the old router, with consumers bound to it', async () => {
    progress('starting network', 'network started');
    net = await network()
      .internal({ 'dns-int': '10.226.1.53' })
      .dmz({ caddy: '10.226.10.10' })
      .start();

    await net.deployFirewall({ zones: ['dmz'] });

    progress('adding machines', 'machines added');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    // Earmark both boxes. Without this, placement is first-fit by zone and
    // the internal DNS module (whose requires.system permits dmz) claimed the
    // caddy machine,
    // leaving caddy with "No suitable infrastructure in zone 'dmz'". Pinning
    // mirrors what the greenwave line above already does.
    await net.celilo('machine add 10.226.10.10 --ssh-user root --earmark caddy');
    await net.celilo('machine add 10.226.1.53 --ssh-user root --earmark knot-unbound-internal');

    progress('importing modules', 'modules imported');
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/caddy');
    // knot-unbound-internal declares a base-module aspect whose approval cannot
    // be answered without a TTY.
    await net.celilo('module import /celilo/modules/knot-unbound-internal --accept-aspects');

    progress('configuring modules', 'modules configured');
    await net.celilo(
      `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
    );
    await net.celilo(`module config set greenwave router_ip ${greenwaveRouterIp()}`);
    await net.celilo('module secret set greenwave router_username admin');
    await net.celilo('module secret set greenwave router_password admin');
    await net.celilo('module config set caddy hostname www');
    await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
    await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');
    await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');
    // knot-unbound-internal plays the `optional: dhcp_server` consumer role for
    // 7.9. It is the light alternative to technitium: 256MB/5GB against
    // 512MB/10GB, and apt packages rather than a .NET runtime. technitium was
    // OOM-killed here (exit 137 during "Install Technitium DNS Server") when
    // stacked on namecheap + greenwave + caddy + iptables.
    //
    // It must be genuinely DEPLOYED, not merely imported: the guard counts only
    // installed modules, so an imported one would not block the removal at all.
    // Config mirrors modules/forgejo/e2e/forgejo-deploy.test.ts.
    await net.celilo(`module secret set knot-unbound-internal tsig_key ${TSIG_KEY}`);
    await net.celilo(`module config set knot-unbound-internal upstream_dns ${publicResolverIp()}`);
    await net.celilo('module config set knot-unbound-internal domain iamtheinternet.org');

    progress('deploying on the GreenWave', 'fleet deployed');
    await net.celilo('module deploy namecheap');
    await net.celilo('module deploy greenwave');
    await net.celilo('module deploy knot-unbound-internal', 180_000);
    await net.celilo('module deploy caddy', 180_000);

    // Read the forwards OFF the device, so the "after" comparison later is
    // against something the router actually held rather than something celilo
    // believes it registered.
    // Assert the forwarded PORTS, not caddy's container IP: a forward's
    // InternalClient is the firewall's natIp DNAT ingress (10.226.1.253 here),
    // because the chain hops through the firewall. Matching caddy's own address
    // looks right and never matches.
    progress('reading port forwards off the GreenWave', 'forwards confirmed on device');
    portsBefore = forwardedPorts(await listRouterForwards(net, 'greenwave'));
    expect(portsBefore).toContain('443');

    progress.done('fleet live, consumers bound to the GreenWave');
  }, 300_000);

  // --- 7.8 + 7.9: the guard refuses, in both directions ---
  test('removing the provider is REFUSED while its consumers are live', async () => {
    try {
      requireStage('fleet');

      progress('attempting the removal', 'removal refused');
      const refused = await net.celilo('module remove greenwave --force', { check: false });

      expect(refused.exitCode).not.toBe(0);
      const message = `${refused.stdout}${refused.stderr}`;

      // It must NAME the blockers, and say which declaration makes each one a
      // dependent — the operator needs that to judge what pausing it implies.
      expect(message).toContain('caddy');
      expect(message).toMatch(/caddy\s+—\s+requires/);

      // 7.9: knot-unbound-internal reaches greenwave only through
      // `optional: dhcp_server`. Before this change the guard read `requires`
      // alone, so this removal silently orphaned its DHCP-handed-out DNS while
      // correctly blocking on caddy. If this assertion fails, that regression
      // is back.
      expect(message).toContain('knot-unbound-internal');
      expect(message).toMatch(/knot-unbound-internal\s+—\s+optional/);

      // --force must NOT get past it: the guard returns before --force is ever
      // consulted, and that is deliberate.
      expect(await moduleState('greenwave')).toMatch(/INSTALLED|VERIFIED/);

      progress.done('guard refused and named both blockers with their kind');
    } catch (err) {
      stageError = `guard: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 120_000);

  // --- 7.6: the migration ---
  test('the ISP swaps the box, and the fleet migrates onto it', async () => {
    try {
      requireStage('guard');

      // 1. The hardware changes underneath the fleet. New vendor prefix, new
      //    credentials (so `greenwave` can no longer even authenticate), and an
      //    EMPTY forward table — a new device arrives with nothing on it.
      progress('ISP swaps the router', 'Axon Q1000K in place');
      const swap = await swapRouterDevice(net, 'axon');
      expect(swap.forwardsDiscarded).toBeGreaterThan(0);
      expect(swap.device.vendorPrefix).toBe('X_AXON_');

      // The forwards really are gone. Without this, a completely broken unpause
      // would pass the final assertion on leftovers from the old device.
      expect(forwardedPorts(await listRouterForwards(net, 'axon'))).toEqual([]);

      // 2. Pause the consumers. This is what unblocks the removal, and it must
      //    NOT take the websites down — caddy does not call the firewall while
      //    merely serving.
      progress('pausing the provider and its consumers', 'consumers quiesced');
      const paused = await net.celilo(
        'module pause greenwave --cascade --yes --reason "ISP swapped the edge router"',
        300_000,
      );
      expect(paused.exitCode).toBe(0);

      for (const id of ['greenwave', 'caddy', 'knot-unbound-internal']) {
        expect(await moduleState(id)).toBe('PAUSED');
      }

      const stillServing = await net.exec('caddy', 'systemctl is-active caddy');
      expect(stillServing.stdout.trim()).toBe('active');

      // 3. The same removal that was refused a moment ago now succeeds. This is
      //    the load-bearing change; everything else is ergonomics.
      // NO --force. greenwave declares no `on_uninstall` (only validate_config
      // and health_check) and no `requires.system`, so there is neither a
      // teardown that can fail nor a destroy confirmation to skip — the flag was
      // doing nothing, and passing it would hide a real teardown failure if the
      // module ever gained one.
      //
      // This also asserts the removal is CLEAN. A failed on_uninstall now stops
      // the removal and marks the module ERROR rather than orphaning its state,
      // so a green run here means the guard let it through on the merits.
      progress('removing the old provider', 'greenwave removed');
      const removed = await net.celilo('module remove greenwave', 180_000);
      expect(removed.exitCode).toBe(0);
      expect(await moduleState('greenwave')).toBe('<absent>');

      // 4. Install the replacement. Its config does NOT travel automatically —
      //    the new box has its own credentials.
      progress('installing the replacement provider', 'axon deployed');
      await net.celilo('module import /celilo/modules/axon');
      await net.celilo(`module config set axon router_ip ${greenwaveRouterIp()}`);
      await net.celilo('module secret set axon router_username axonadmin');
      await net.celilo('module secret set axon router_password axonsecret');
      await net.celilo(`machine earmark ${greenwaveRouterIp()} axon`, { check: false });
      await net.celilo('module deploy axon', 180_000);
      expect(await moduleState('axon')).toMatch(/INSTALLED|VERIFIED/);

      // 5. Unpause. The redeploy is what rebinds each consumer to the NEW
      //    provider and re-registers the forwards the old device took with it.
      progress('unpausing the consumers onto the new provider', 'consumers rebound');
      const unpaused = await net.celilo('module unpause axon --cascade --yes', 300_000);
      expect(unpaused.exitCode).toBe(0);

      progress.done('migration complete');
    } catch (err) {
      stageError = `migration: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  test('the port forwards are back — read off the NEW device', async () => {
    try {
      requireStage('migration');

      // The verdict is not the contract. `module unpause` exiting zero says the
      // deploy ran; only the device can say the forward exists. These two came
      // apart the moment the hardware changed, which is the entire point.
      progress('reading port forwards off the Axon', 'forwards restored on device');
      await net.waitFor(
        async () => forwardedPorts(await listRouterForwards(net, 'axon')).includes('443'),
        60_000,
        "caddy's port forwards re-registered on the Axon",
      );

      const forwards = await listRouterForwards(net, 'axon');
      // Every port the GreenWave held is back on the Axon — the migration's
      // whole point, read off the DEVICE rather than out of celilo's records.
      expect(forwardedPorts(forwards)).toEqual(portsBefore);
      // And under the NEW device's spelling — a forward carrying the GreenWave
      // prefix would mean the simulator never really swapped, and the test
      // would be green against a rig that proved nothing.
      expect(forwards).toContain('X_AXON_');
      expect(forwards).not.toContain('X_GWS_Via');

      for (const id of ['caddy', 'knot-unbound-internal']) {
        expect(await moduleState(id)).toMatch(/INSTALLED|VERIFIED/);
      }

      // Nothing paused → doctor is clean. This is how an operator knows the
      // cascade finished rather than stalling half-way.
      const doctor = await net.celilo('system doctor', { check: false });
      expect(`${doctor.stdout}${doctor.stderr}`).not.toMatch(/module\(s\) paused/i);

      progress.done('fleet migrated onto the Axon, forwards verified on the device');
    } catch (err) {
      stageError = `verify: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 180_000);
});
