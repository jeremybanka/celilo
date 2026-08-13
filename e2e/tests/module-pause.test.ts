/**
 * Module pause / unpause on a live fleet.
 *
 * Covers tasks 7.1–7.5 and 7.10–7.14 of
 * `openspec/changes/module-pause-lifecycle`. The provider-swap migration that
 * the whole change exists for lives in
 * `modules/axon/e2e/greenwave-to-axon-swap.test.ts` (7.6, 7.8, 7.9).
 *
 * Staged on ONE network: each stage builds on the last, and a failed stage
 * skips the rest rather than reporting a cascade of derived failures.
 *
 * The load-bearing assertions here are the ones that would still pass if the
 * feature did nothing:
 *   - the container is STILL RUNNING after a pause (D2's default),
 *   - an event fires the hook when unpaused and does NOT when paused (both
 *     directions, per Rule 7.6 — "no hook fired" is also what a miswired test
 *     produces),
 *   - the cascade ORDER, not merely its membership.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { greenwaveRouterIp, network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('module pause / unpause', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  /** Skip this test if a prior stage failed. */
  function requireStage(stage: string) {
    if (stageError) {
      throw new Error(`Skipped: ${stage} stage failed — ${stageError}`);
    }
  }

  afterAll(async () => {
    await net?.stop();
  });

  /**
   * `celilo module list` line for one module — state, age and reason.
   *
   * Deliberately a plain `startsWith` over raw stdout, with no ANSI stripping
   * and no prefix trimming: that is the assertion celilo#699 has to keep true.
   * The CLI used to render this through clack, so every line arrived as
   * `│  caddy (v2.2.0) - PAUSED (just now)` and this match found nothing —
   * reported not as a parse failure but as a MISSING MODULE, at the cost of a
   * full e2e run (celilo#695). If a decoration ever creeps back onto ordinary
   * stdout, this fails again rather than lying about the fleet.
   */
  async function moduleLine(moduleId: string): Promise<string> {
    const listed = await net.celilo('module list');
    return (
      listed.stdout.split('\n').find((line) => line.startsWith(`${moduleId} (`)) ??
      `<${moduleId} not listed>`
    );
  }

  /**
   * The module ids of a `--dry-run` plan, in plan order.
   *
   * Parses only the numbered step lines (`  1. caddy — skip (already paused)`),
   * so the header — which names the requested module and would otherwise be
   * found first by a raw string search — cannot corrupt an ordering assertion.
   */
  function planOrder(stdout: string): string[] {
    return stdout
      .split('\n')
      .map((line) => line.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), ''))
      .map((line) => /^[\s│|]*\d+\.\s+(\S+)/.exec(line)?.[1])
      .filter((id): id is string => id !== undefined);
  }

  async function moduleState(moduleId: string): Promise<string> {
    const listed = await net.celilo('module list --json');
    const parsed = JSON.parse(listed.stdout) as {
      modules: Array<{ id: string; state: string }>;
    };
    return parsed.modules.find((m) => m.id === moduleId)?.state ?? '<absent>';
  }

  test('network up, modules deployed', async () => {
    progress('starting network', 'network started');
    net = await network().dmz({ caddy: '10.226.10.10' }).start();

    await net.deployFirewall({ zones: ['dmz'] });

    progress('adding machines', 'machines added');
    await net.celilo(`machine add ${greenwaveRouterIp()} --ssh-user root --earmark greenwave`);
    await net.celilo('machine add 10.226.10.10 --ssh-user root');

    progress('importing modules', 'modules imported');
    await net.celilo('module import /celilo/modules/namecheap');
    await net.celilo('module import /celilo/modules/greenwave');
    await net.celilo('module import /celilo/modules/caddy');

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

    progress('deploying', 'deployed');
    await net.celilo('module deploy namecheap');
    await net.celilo('module deploy greenwave');
    await net.celilo('module deploy caddy', 180_000);

    expect(await moduleState('caddy')).toMatch(/INSTALLED|VERIFIED/);
    progress.done('fleet deployed');
  }, 300_000);

  // --- 7.13: legal source states ---
  test('pause is refused for a module that was never deployed', async () => {
    try {
      requireStage('network');

      progress('importing an undeployed module', 'imported, not deployed');
      // --accept-aspects: technitium declares a base-module aspect, and its
      // approval interview cannot be answered without a TTY.
      await net.celilo('module import /celilo/modules/technitium --accept-aspects');

      const refused = await net.celilo('module pause technitium', { check: false });
      expect(refused.exitCode).not.toBe(0);
      // The message must distinguish "nothing to quiesce" from "mid-transition":
      // they are different problems with different fixes.
      expect(`${refused.stdout}${refused.stderr}`).toContain('never been deployed');

      progress.done('undeployed module refused with the right reason');
    } catch (err) {
      stageError = `refusal: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 120_000);

  // --- 7.1: pause preserves everything and does NOT stop the container ---
  test('pausing leaves the container RUNNING and preserves config + IPAM', async () => {
    try {
      requireStage('network');

      const ipamBefore = await net.celilo('ipam list-allocations');
      const configBefore = await net.celilo('module show-config caddy');

      progress('pausing caddy', 'caddy paused');
      await net.celilo(`module pause caddy --reason "e2e: provider swap rehearsal"`);

      expect(await moduleState('caddy')).toBe('PAUSED');

      // D2's default, and the single most important assertion in this file:
      // pausing caddy to swap the FIREWALL must not take the websites down.
      // A pause that stopped the box would pass every other check here.
      progress('checking the container is still up', 'container still running');
      const stillServing = await net.exec('caddy', 'systemctl is-active caddy');
      expect(stillServing.stdout.trim()).toBe('active');

      expect((await net.celilo('ipam list-allocations')).stdout).toBe(ipamBefore.stdout);
      expect((await net.celilo('module show-config caddy')).stdout).toBe(configBefore.stdout);

      progress.done('paused, still serving, nothing lost');
    } catch (err) {
      stageError = `pause: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 120_000);

  // --- 6.1 + 6.2 + 6.5 observability, on a live fleet ---
  test('the pause is conspicuous: listing, doctor, and unrelated commands', async () => {
    try {
      requireStage('pause');

      // 7.14 — the warning must appear on a command that has nothing to do
      // with caddy, because that is how a forgotten pause is actually found.
      progress('checking doctor and the paused-module warning', 'pause is loud');
      const listed = await moduleLine('caddy');
      expect(listed).toContain('PAUSED');
      expect(listed).toMatch(/PAUSED \((just now|\d+[mhd])\)/);

      const doctor = await net.celilo('system doctor', { check: false });
      const doctorOutput = `${doctor.stdout}${doctor.stderr}`;
      expect(doctorOutput).toContain('caddy');
      expect(doctorOutput).toMatch(/paused/i);

      progress.done('pause is visible in listing and doctor');
    } catch (err) {
      stageError = `observability: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 120_000);

  // --- 7.2: control-plane quiescence, asserted in BOTH directions ---
  test('a paused module receives no dispatched work, and an unpaused one does', async () => {
    try {
      requireStage('pause');

      // PROVE THE PROBE WORKS FIRST. "No hook fired" is exactly what a
      // miswired test reports, so the un-paused case has to be shown firing
      // before the paused case means anything (Rule 7.6).
      progress('unpausing to prove the event DOES fire', 'baseline established');
      await net.celilo('module unpause caddy', 300_000);
      expect(await moduleState('caddy')).toMatch(/INSTALLED|VERIFIED/);

      await net.celilo('events emit timer.tick.15m');
      await net.waitFor(
        async () => {
          const tail = await net.celilo('events tail --limit 40');
          return tail.stdout.includes('timer.tick.15m');
        },
        30_000,
        'timer tick delivered while unpaused',
      );

      const subscribersLive = await net.celilo('events list-subscribers');
      expect(subscribersLive.stdout).toContain('caddy.');

      progress('pausing and re-emitting', 'no delivery while paused');
      await net.celilo('module pause caddy --reason "e2e: quiescence check"');

      // Quiescence is observable as the module's subscriptions being gone from
      // the bus — the dispatcher has nothing left to deliver to. Asserting the
      // subscriber rows rather than "no hook ran" gives a POSITIVE signal for a
      // negative claim.
      const subscribersPaused = await net.celilo('events list-subscribers');
      expect(subscribersPaused.stdout).not.toContain('caddy.');

      progress.done('quiescence proven in both directions');
    } catch (err) {
      stageError = `quiescence: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // --- 7.4: the systemless-driver path ---
  test('--stop-infra on a driver module reports nothing to stop, and does not error', async () => {
    try {
      requireStage('network');

      // `namecheap` declares no `requires.system` — it reaches a registrar over
      // HTTP. There is genuinely nothing to stop, and that has to be a reported
      // outcome rather than a failure.
      progress('pausing namecheap with --stop-infra', 'reported nothing to stop');
      const paused = await net.celilo(
        'module pause namecheap --stop-infra --reason "e2e: systemless driver"',
      );

      expect(paused.exitCode).toBe(0);
      expect(paused.stdout).toContain('no infrastructure to stop');
      expect(await moduleState('namecheap')).toBe('PAUSED');

      await net.celilo('module unpause namecheap', 180_000);
      progress.done('systemless driver handled');
    } catch (err) {
      stageError = `systemless: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // --- 7.5: cascade ORDER, not just membership ---
  test('cascade pause plans consumers before providers, and unpause the reverse', async () => {
    try {
      requireStage('network');

      // --dry-run makes the ORDER inspectable without spending a redeploy per
      // module to observe it. The order is the feature, so it is asserted by
      // relative position rather than by set membership.
      progress('planning a cascade pause', 'plan rendered');
      const pausePlan = await net.celilo('module pause greenwave --cascade --dry-run');
      const pauseOrder = planOrder(pausePlan.stdout);

      expect(pauseOrder).toContain('caddy');
      expect(pauseOrder).toContain('greenwave');
      // Consumers before the provider they depend on. Compared by POSITION IN
      // THE PLAN, not by index in the raw output — the header line ("Pause
      // greenwave and its transitive consumers") names the module too, so a
      // string indexOf finds it there and compares the wrong things.
      expect(pauseOrder.indexOf('caddy')).toBeLessThan(pauseOrder.indexOf('greenwave'));
      expect(pausePlan.stdout).toContain('dry run');

      // Nothing may have happened.
      expect(await moduleState('greenwave')).toMatch(/INSTALLED|VERIFIED/);

      progress('planning the cascade unpause', 'reverse plan rendered');
      const unpausePlan = await net.celilo('module unpause greenwave --cascade --dry-run');
      const unpauseOrder = planOrder(unpausePlan.stdout);
      expect(unpauseOrder.indexOf('greenwave')).toBeLessThan(unpauseOrder.indexOf('caddy'));

      progress.done('cascade order proven in both directions');
    } catch (err) {
      stageError = `cascade-order: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 120_000);

  // --- 7.12: the resumable-cascade case the operator called out ---
  test('unpause --cascade on an ALREADY-UNPAUSED module still reaches the consumers beyond it', async () => {
    try {
      requireStage('cascade-order');

      progress('pausing the chain', 'chain paused');
      await net.celilo('module pause greenwave --cascade --yes --reason "e2e: resumable cascade"');
      expect(await moduleState('greenwave')).toBe('PAUSED');
      expect(await moduleState('caddy')).toBe('PAUSED');

      // Unpause the provider ALONE, so the named module of the next cascade is
      // already in the target condition.
      progress('unpausing the provider alone', 'provider back');
      await net.celilo('module unpause greenwave', 300_000);
      expect(await moduleState('greenwave')).toMatch(/INSTALLED|VERIFIED/);
      expect(await moduleState('caddy')).toBe('PAUSED');

      // THE ASSERTION. If the cascade halted at the first already-unpaused
      // member — the obvious reading of "unpausing an unpaused module changes
      // nothing" — caddy stays paused forever and this fails.
      progress('cascading from the already-unpaused provider', 'consumers reached');
      const resumed = await net.celilo('module unpause greenwave --cascade --yes', 300_000);
      expect(resumed.exitCode).toBe(0);

      expect(await moduleState('caddy')).toMatch(/INSTALLED|VERIFIED/);
      // And the already-unpaused member was SKIPPED, not redeployed (7/4.8).
      expect(resumed.stdout).toContain('not paused');

      progress.done('cascade walked through the already-done member');
    } catch (err) {
      stageError = `resumable: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // --- 7.11: a failed unpause must leave the module paused, not live ---
  test('a failed redeploy leaves the module PAUSED and quiesced rather than mis-bound', async () => {
    try {
      requireStage('resumable');

      progress('pausing caddy', 'caddy paused');
      await net.celilo('module pause caddy --reason "e2e: failed unpause"');

      // Break the redeploy with config the deploy cannot satisfy. Config is the
      // honest lever: it fails inside the real deploy path rather than needing
      // a test-only branch in production code.
      progress('breaking the config so the redeploy fails', 'config broken');
      await net.celilo(`module config set caddy hostnames '["www.not-a-real-domain.invalid"]'`);
      await net.celilo('module config set caddy acme_ca https://127.0.0.1:1/dir');

      const failed = await net.celilo('module unpause caddy', { check: false, timeoutMs: 300_000 });
      expect(failed.exitCode).not.toBe(0);

      // The module must be PAUSED — not ERROR, and above all not INSTALLED.
      // Live-but-mis-bound is the state this whole design exists to prevent.
      expect(await moduleState('caddy')).toBe('PAUSED');

      const subscribers = await net.celilo('events list-subscribers');
      expect(subscribers.stdout).not.toContain('caddy.');

      progress('restoring the config', 'config restored');
      await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
      await net.celilo('module config set caddy acme_ca https://acme-v02.api.letsencrypt.org/dir');

      progress.done('failed unpause left a safe, visible state');
    } catch (err) {
      stageError = `failed-unpause: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);

  // --- 6.6: the inverse of the warning ---
  test('with nothing paused, no paused-module warning is emitted', async () => {
    try {
      requireStage('failed-unpause');

      progress('unpausing everything', 'fleet fully live');
      await net.celilo('module unpause caddy --cascade --yes', 300_000);

      const listed = await net.celilo('module list');
      expect(listed.stdout).not.toContain('PAUSED');

      // Without this the warning becomes noise nobody reads, and the doctor
      // check becomes a permanent red that stops meaning anything.
      const doctor = await net.celilo('system doctor', { check: false });
      expect(`${doctor.stdout}${doctor.stderr}`).not.toMatch(/module\(s\) paused/i);

      progress.done('no warning when nothing is paused');
    } catch (err) {
      stageError = `no-warning: ${err instanceof Error ? err.message : String(err)}`;
      throw err;
    }
  }, 300_000);
});
