/**
 * Recurrence gate: target-machine boot setup may not contact the real internet.
 *
 * Readiness is gated on `systemctl is-active target-setup` with a 60s budget,
 * and that script runs before fw-ext installs its NAT — so a packet for the real
 * internet is blackholed, not refused, and anything fetched there pays a full
 * connect timeout. The apt pre-warm this replaced did exactly that against
 * dl.cloudsmith.io: 64s against a 60s budget, surfacing as "Timeout waiting for
 * caddy target-setup", which sends every investigator to the simulator, which
 * was healthy. It cost real time twice in one day and once masqueraded as a
 * regression in an unrelated PR. See #560.
 *
 * The invariant is about READINESS, not egress: the topology deliberately NATs
 * out, and deploy-time apt/ACME depend on it. What may not happen is a boot-path
 * fetch that races the firewall.
 *
 * Static, and deliberately so: the runtime version of this check ("boot with
 * egress blocked") needs a whole stack, while the invariant is a property of
 * one script. Sweeping the images that COPY it means a NEW target image is
 * covered the day it is added.
 */

import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const E2E_DIR = join(import.meta.dir, '..');
const SETUP_SCRIPT = 'config/routing/target-setup.sh';

/**
 * Addresses inside the simulated topology: RFC 1918 for the private zones, plus
 * CGNAT (100.64/10) for the space the sim uses as its "public" internet. Matched
 * as ranges rather than literals so renumbering the sim does not break the gate.
 */
function isSimulatedAddress(host: string): boolean {
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    // A hostname, not an address — the sim's own names resolve only through its
    // resolver, which is not yet configured this early in boot.
    return false;
  }
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** Images whose boot path is this script. */
function targetImages(): string[] {
  const dockerDir = join(E2E_DIR, 'docker');
  return readdirSync(dockerDir).filter((f) =>
    readFileSync(join(dockerDir, f), 'utf-8').includes('target-setup.sh'),
  );
}

describe('target-machine setup stays inside the simulated internet', () => {
  const script = readFileSync(join(E2E_DIR, SETUP_SCRIPT), 'utf-8');

  test('the sweep actually found target images', () => {
    expect(targetImages().length).toBeGreaterThan(0);
  });

  test('runs no package manager on the readiness path', () => {
    // Every apt source is a third party's host, and `apt-get update` contacts
    // all of them. The indexes are baked into the images instead.
    const packageManagers = script.match(/^\s*(apt-get|apt|apt-key|add-apt-repository|pip3?)\s/gm);
    expect(packageManagers).toBeNull();
  });

  test('fetches only from addresses inside the simulation', () => {
    const offenders = [...script.matchAll(/https?:\/\/([^/\s'"$:]+)/g)]
      .map((m) => m[1])
      .filter((host) => !isSimulatedAddress(host));
    expect(offenders).toEqual([]);
  });
});
