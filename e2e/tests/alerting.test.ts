/**
 * E2E test: alerting reports the truth about a deployed module.
 *
 * Everything is driven through the celilo CLI — `module config set`, `monitor run`,
 * `alerts list --json`. Nothing seeds the alerts table directly, because a test
 * that pre-seeds the database proves only that the database accepts writes.
 *
 * The failure is induced honestly: the caddy service is stopped on its own
 * container, which is what a real crash looks like from celilo's side. That is
 * fault injection, not a cheat — the point is that the health check discovers
 * it the way it would in production.
 *
 * Four things this proves that unit tests cannot:
 *   1. A healthy deployed module raises no alerts (no false positives — the
 *      failure mode that trains an operator to ignore the system).
 *   2. A genuinely broken service produces an alert naming the failing check.
 *   3. Repairing it resolves the alert by set difference, with nothing left
 *      hanging.
 *   4. An unreachable system does NOT resolve a standing alert — the
 *      false-all-clear guard, end to end against a real box.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

interface AlertJson {
  key: string;
  state: string;
  severity: string;
  suppressed: boolean;
  message: string;
}

describe('alerting reflects real module health', () => {
  let net: NetworkHandle;
  let stageError: string | null = null;

  function requireStage(_label: string) {
    if (stageError) throw new Error(`Skipped — prior stage failed (${stageError})`);
  }

  async function listAlerts(): Promise<AlertJson[]> {
    const result = await net.celilo('alerts list --json');
    return JSON.parse(result.stdout.trim() || '[]') as AlertJson[];
  }

  const keysOf = (alerts: AlertJson[]) => alerts.map((a) => a.key).sort();

  afterAll(async () => {
    await net?.stop();
  });

  // ── Stage 1: deploy a module that actually works ───────────────────────────
  test('stage 1: a healthy deployed module raises no alerts', async () => {
    try {
      net = await network()
        .topology('default')
        .dmz({ caddy: '10.226.10.10' })
        .observe('publicInternet')
        .start();

      progress('deploying firewall (provides dmz)', 'firewall deployed');
      await net.deployFirewall({ zones: ['dmz'] });

      // The UPSTREAM firewall. On the `default` topology fw-main holds only RFC1918
      // legs and owns no external edge, so `exposeService` delegates the public half
      // to greenwave — the box that actually knows the fleet's address.
      await net.deployGreenwave();

      progress('adding machines', 'machines added');
      await net.celilo('machine add 10.226.10.10 --ssh-user root');

      progress('importing modules', 'modules imported');
      await net.celilo('module import namecheap');
      await net.celilo('module import caddy');

      progress('configuring modules', 'modules configured');
      await net.celilo(
        `module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`,
      );
      await net.celilo('module config set caddy hostname www');
      await net.celilo(`module config set caddy hostnames '["www.iamtheinternet.org"]'`);
      await net.configureAcme();
      await net.celilo('module config set caddy acme_email admin@iamtheinternet.org');

      progress('deploying namecheap', 'namecheap deployed');
      await net.celilo('module deploy namecheap');

      progress('deploying caddy', 'caddy deployed');
      await net.celilo('module deploy caddy', 180_000);

      // The deploy creates caddy's monitor row; its CADENCE is per-module
      // policy, so this is where an operator starts (or re-cadences) watching.
      progress('setting caddy health-check cadence', 'cadence set');
      await net.celilo('module config set caddy health_check_interval 15m');

      const monitors = await net.celilo('monitor list');
      expect(monitors.stdout).toContain('caddy');

      progress('running the monitor against a healthy caddy', 'monitor run complete');
      const run = await net.celilo('monitor run caddy', 120_000);
      expect(run.stdout).toContain('0 failing');

      // The load-bearing assertion: a working module produces NOTHING. An
      // alerting system that cries wolf on a healthy fleet is worse than none.
      expect(keysOf(await listAlerts())).toEqual([]);

      progress.done('healthy module raises no alerts');
    } catch (error) {
      stageError = 'stage 1';
      throw error;
    }
  }, 300_000);

  // ── Stage 2: break it for real ─────────────────────────────────────────────
  test('stage 2: a broken service produces an alert naming the failing check', async () => {
    requireStage('stage 2');
    try {
      progress('stopping caddy on its own container', 'caddy stopped');
      await net.exec('caddy', 'systemctl stop caddy');

      progress('running the monitor against a broken caddy', 'monitor run complete');
      const run = await net.celilo('monitor run caddy', 120_000);
      expect(run.stdout).not.toContain('0 failing');

      const alerts = await listAlerts();
      const keys = keysOf(alerts);

      // The check that actually failed must be named. A generic "caddy is
      // unhealthy" would not tell an operator where to look.
      expect(keys).toContain('module:caddy/check:caddy_running');

      // The hook RAN — it just found a failure — so this is not the
      // could-not-run case and the module-level key must not be firing.
      expect(keys).not.toContain('module:caddy');

      const running = alerts.find((a) => a.key === 'module:caddy/check:caddy_running');
      expect(running?.severity).toBe('critical');
      expect(running?.suppressed).toBe(false);

      progress.done(`alert raised: ${running?.message ?? 'caddy_running failing'}`);
    } catch (error) {
      stageError = 'stage 2';
      throw error;
    }
  }, 180_000);

  // ── Stage 3: a worsening failure never clears a standing alert ─────────────
  //
  // Note on what this does and does not exercise. Stopping sshd here does NOT
  // produce a hook-execution error, because caddy's health_check catches its
  // own SSH failures and reports them as failed ITEMS. That is good hook
  // authoring, and it means the `status: 'error'` branch fires only when a hook
  // throws or times out — rarer than the design assumed. The unit tests in
  // services/alerting/run-monitor.test.ts cover that branch directly.
  //
  // What this stage proves against a real box is the invariant that matters
  // either way: as a system degrades, alerts accumulate and NOTHING is falsely
  // resolved. The 3am failure mode is an all-clear, and there must not be one.
  test('stage 3: a degrading system accumulates alerts and resolves nothing', async () => {
    requireStage('stage 3');
    try {
      const before = await listAlerts();
      expect(keysOf(before)).toContain('module:caddy/check:caddy_running');

      progress('making the caddy box unreachable', 'sshd stopped');
      await net.exec('caddy', 'systemctl stop ssh || systemctl stop sshd');

      progress('running the monitor against a degraded box', 'monitor run complete');
      await net.celilo('monitor run caddy', 120_000);

      const after = await listAlerts();
      const keys = keysOf(after);

      // The standing alert survives untouched.
      expect(keys).toContain('module:caddy/check:caddy_running');

      // Every alert that was live before is still live. Losing any of them
      // would be the false all-clear.
      for (const key of keysOf(before)) {
        expect(keys).toContain(key);
      }

      // And the situation reads as worse, not better.
      expect(keys.length).toBeGreaterThanOrEqual(keysOf(before).length);

      progress.done(`${keys.length} alert(s) standing; none falsely resolved`);
    } catch (error) {
      stageError = 'stage 3';
      throw error;
    }
  }, 180_000);

  // ── Stage 4: repair clears everything, by set difference ───────────────────
  test('stage 4: repairing the service resolves the alerts', async () => {
    requireStage('stage 4');
    try {
      progress('restoring ssh and caddy', 'services restored');
      await net.exec('caddy', 'systemctl start ssh || systemctl start sshd');
      await net.exec('caddy', 'systemctl start caddy');

      progress('waiting for caddy to serve again', 'caddy healthy');
      await net.waitFor(
        async () => {
          const run = await net.celilo('monitor run caddy', 120_000);
          return run.stdout.includes('0 failing');
        },
        120_000,
        'caddy health check passing again',
      );

      // Both the item alert and the module-level alert are gone: the run
      // executed and did not report them, so set difference retired them.
      expect(keysOf(await listAlerts())).toEqual([]);

      progress.done('alerts resolved once the service recovered');
    } catch (error) {
      stageError = 'stage 4';
      throw error;
    }
  }, 240_000);
});
