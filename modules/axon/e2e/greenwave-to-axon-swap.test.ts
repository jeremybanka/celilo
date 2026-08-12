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
 */

import { afterAll, describe, expect, test } from 'bun:test';
import {
  greenwaveRouterIp,
  listRouterForwards,
  network,
  progress,
  publicResolverIp,
  swapRouterDevice,
} from '@celilo/e2e';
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
    // technitium (whose requires.system permits dmz) claimed the caddy machine,
    // leaving caddy with "No suitable infrastructure in zone 'dmz'". Pinning
    // mirrors what the greenwave line above already does.
    await net.celilo('machine add 10.226.10.10 --ssh-user root --earmark caddy');
    await net.celilo('machine add 10.226.1.53 --ssh-user root --earmark technitium');

    progress('importing modules', 'modules imported');
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/caddy');
    // technitium declares a base-module aspect whose approval interview cannot
    // be answered without a TTY.
    await net.celilo('module import /celilo/modules/technitium --accept-aspects');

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
    // technitium's full required set — config AND secrets. Every one is
    // `required: true`, and none can be answered without a TTY, so a missing
    // one fails the deploy rather than defaulting. Values mirror
    // modules/technitium/e2e/technitium-pipeline.test.ts, the known-good config.
    //
    // It has to be genuinely DEPLOYED, not merely imported: 7.9 asserts that an
    // `optional:` consumer blocks the removal, and the guard counts only
    // installed modules.
    await net.celilo('module config set technitium hostname dns-int');
    await net.celilo('module config set technitium domain iamtheinternet.org');
    await net.celilo(`module config set technitium upstream_dns ${publicResolverIp()}`);
    await net.celilo('module secret set technitium admin_password technitium-admin-pass');
    await net.celilo('module secret set technitium api_token test-api-token');

    progress('deploying on the GreenWave', 'fleet deployed');
    await net.celilo('module deploy namecheap');
    await net.celilo('module deploy greenwave');
    await net.celilo('module deploy technitium', 180_000);
    await net.celilo('module deploy caddy', 180_000);

    // Read the forwards OFF the device, so the "after" comparison later is
    // against something the router actually held rather than something celilo
    // believes it registered.
    progress('reading port forwards off the GreenWave', 'forwards confirmed on device');
    const before = await listRouterForwards(net, 'greenwave');
    expect(before).toContain('10.226.10.10');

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

      // 7.9: technitium reaches greenwave only through `optional: dhcp_server`.
      // Before this change the guard read `requires` alone, so this removal
      // silently orphaned technitium's DHCP-handed-out DNS while correctly
      // blocking on caddy. If this assertion fails, that regression is back.
      expect(message).toContain('technitium');
      expect(message).toMatch(/technitium\s+—\s+optional/);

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
      const afterSwap = await listRouterForwards(net, 'axon');
      expect(afterSwap).not.toContain('10.226.10.10');

      // 2. Pause the consumers. This is what unblocks the removal, and it must
      //    NOT take the websites down — caddy does not call the firewall while
      //    merely serving.
      progress('pausing the provider and its consumers', 'consumers quiesced');
      const paused = await net.celilo(
        'module pause greenwave --cascade --yes --reason "ISP swapped the edge router"',
        300_000,
      );
      expect(paused.exitCode).toBe(0);

      for (const id of ['greenwave', 'caddy', 'technitium']) {
        expect(await moduleState(id)).toBe('PAUSED');
      }

      const stillServing = await net.exec('caddy', 'systemctl is-active caddy');
      expect(stillServing.stdout.trim()).toBe('active');

      // 3. The same removal that was refused a moment ago now succeeds. This is
      //    the load-bearing change; everything else is ergonomics.
      progress('removing the old provider', 'greenwave removed');
      const removed = await net.celilo('module remove greenwave --force', 180_000);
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
        async () => (await listRouterForwards(net, 'axon')).includes('10.226.10.10'),
        60_000,
        "caddy's port forward re-registered on the Axon",
      );

      const forwards = await listRouterForwards(net, 'axon');
      expect(forwards).toContain('10.226.10.10');
      // And under the NEW device's spelling — a forward carrying the GreenWave
      // prefix would mean the simulator never really swapped, and the test
      // would be green against a rig that proved nothing.
      expect(forwards).toContain('X_AXON_');
      expect(forwards).not.toContain('X_GWS_Via');

      for (const id of ['caddy', 'technitium']) {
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
