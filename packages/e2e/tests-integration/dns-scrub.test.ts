/**
 * scrubDnsZones effect-proving test (e2e-confidence #256 / #253).
 *
 * Regression guard for the install-sh DNS-pollution flake. The original
 * scrubDnsZones was a SILENT NO-OP: it rewrote the host file (bind-mounted to
 * /seed, read-only) while Knot serves /config, so a prior test's DDNS clobber of
 * celilo.computer's apex (off the 100.64.0.58 website-sim) bled forward and
 * broke install-sh. A reset you can't prove works is worse than none — so this
 * test pollutes the apex exactly like the real bug and asserts scrubDnsZones
 * actually restores it.
 *
 * Integration test: needs the shared infra (namecheap-dns) up — run via
 * `bun run test:integration` (Docker required), NOT the unit lane.
 */

import { afterAll, describe, expect, test } from 'bun:test';
import { network } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';
import { scrubDnsZones } from '../src/container-manager';
import { SIMULATOR_IPS } from '../src/simulator-ips';

const GATEWAY_IP = '100.64.0.1'; // fw-ext — what the real clobber wrote (no :443)

describe('scrubDnsZones restores polluted shared DNS', () => {
  let net: NetworkHandle;

  afterAll(async () => {
    await net?.stop();
  }, 60_000); // container teardown exceeds bun's 5s default hook timeout

  test('a clobbered celilo.computer apex is reset to the website-sim', async () => {
    // Brings up the shared infra (incl. namecheap-dns); startNetwork runs an
    // initial scrub, so the apex starts on the website-sim.
    net = await network().start();

    // namecheap-dns is shared infra, so net.exec routes there.
    const apexA = async (): Promise<string> =>
      (await net.exec('namecheap-dns', 'kdig @127.0.0.1 celilo.computer A +short')).stdout.trim();

    // Baseline: the apex serves the website-sim.
    expect(await apexA()).toContain(SIMULATOR_IPS.WEBSITE);

    // Simulate the real bug: clobber the apex A record to the gateway IP and
    // reload — exactly what a source-IP DDNS update did across tests.
    await net.exec(
      'namecheap-dns',
      `sed -i '/^@/ s/${SIMULATOR_IPS.WEBSITE.replace(/\./g, '\\.')}/${GATEWAY_IP}/' /config/celilo.computer.zone && knotc zone-reload`,
    );
    expect(await apexA()).toContain(GATEWAY_IP);

    // The scrub must actually restore it. (The old no-op scrub left it clobbered,
    // which is what silently broke install-sh.)
    await scrubDnsZones();
    expect(await apexA()).toBe(SIMULATOR_IPS.WEBSITE);
  }, 180_000);
});
