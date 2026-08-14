/**
 * `celilo firewall interface list [<hostname>]`
 *
 * The interface classification, on demand, with no side effects.
 *
 * A converge already refuses or isolates on what it finds — but only when it
 * runs, and only in the middle of a deploy's output. An operator about to
 * onboard a firewall, or wondering why one refused, needs to be able to ASK.
 * The condition that produced `fw-keeper.sh` was not that celilo lacked the
 * information; it was that celilo never said it.
 *
 * Read-only by construction: it reads the stored interface table and the
 * declarations, and classifies in memory. It never touches the box, so it is
 * safe to run against a firewall that is currently refusing.
 */

import { classifyInterfaces, isPubliclyRoutable } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { NETWORK_ZONES, type NetworkZone, systemConfig } from '../../db/schema';
import { listMachines } from '../../services/machine-pool';
import { celiloIntro } from '../prompts';
import type { CommandResult } from '../types';

/** Zones a subnet can be declared for — `external` is a residual, never matched. */
function subnetBackedZones(): NetworkZone[] {
  return NETWORK_ZONES.filter((z) => z !== 'external');
}

/** Every `network.<zone>.subnet` that is set, with its zone name. */
async function declaredZones(): Promise<Array<{ zone: string; subnet: string }>> {
  const db = getDb();
  const declared: Array<{ zone: string; subnet: string }> = [];
  for (const zone of subnetBackedZones()) {
    const rows = await db
      .select()
      .from(systemConfig)
      .where(eq(systemConfig.key, `network.${zone}.subnet`))
      .limit(1);
    const subnet = rows[0]?.value;
    if (subnet) declared.push({ zone, subnet });
  }
  return declared;
}

/** One line per interface, explaining the role rather than just naming it. */
function describe(role: string, zone: string | undefined, ip: string): string {
  if (role === 'zone') return `zone:${zone}`;
  if (role === 'external') return 'external — the WAN edge';
  return isPubliclyRoutable(ip)
    ? 'ALIEN — publicly routable but no declared zone claims it'
    : 'ALIEN — no declared subnet contains it';
}

export async function handleFirewallInterfaceList(
  args: string[],
  _flags: Record<string, boolean | string> = {},
): Promise<CommandResult> {
  celiloIntro('Firewall interfaces');

  const wanted = args[0];
  const machines = await listMachines();
  // A firewall is a machine celilo classified as a router — it spans zones.
  // Named explicitly, the hostname wins, so an operator can inspect a box celilo
  // has not (yet) decided is a router.
  const targets = wanted
    ? machines.filter((m) => m.hostname === wanted)
    : machines.filter((m) => m.role === 'router');

  if (targets.length === 0) {
    return {
      success: false,
      error: wanted
        ? `No machine named "${wanted}". Run \`celilo machine list\` to see the pool.`
        : 'No firewalls in the machine pool. celilo classifies a machine as a router when its interfaces span more than one declared zone.',
    };
  }

  const zones = await declaredZones();
  if (zones.length === 0) {
    console.log(
      'No zone subnets are declared, so every interface will read as unaccounted for.\n' +
        'Declare them with: celilo system config set network.<zone>.subnet <cidr>\n',
    );
  }

  let alienTotal = 0;
  for (const machine of targets) {
    console.log(`\n${machine.hostname} (${machine.ipAddress})`);

    const interfaces = (machine.interfaces ?? []).map((i) => ({
      name: i.name,
      ip: i.ipAddress,
    }));
    if (interfaces.length === 0) {
      console.log('  no interfaces recorded — re-run `celilo machine add` to detect them');
      continue;
    }

    for (const c of classifyInterfaces(interfaces, zones)) {
      if (c.role === 'alien') alienTotal += 1;
      console.log(`  ${c.name.padEnd(8)} ${c.ip.padEnd(16)} ${describe(c.role, c.zone, c.ip)}`);
    }
  }

  console.log('');
  if (alienTotal > 0) {
    // Say what will HAPPEN, not merely what was found — the answer differs by
    // whether celilo has a baseline for the box, and that is the thing an
    // operator most needs to know before the next converge.
    const consequence = [
      'On a firewall celilo has not yet converged cleanly, the next converge will REFUSE and change nothing.',
      'On one with a recorded baseline, an interface that appeared since will be isolated.',
      'Resolve either by declaring a zone: celilo system config set network.<zone>.subnet <cidr>',
    ].join('\n');
    console.log(`${alienTotal} interface(s) celilo cannot attribute.\n${consequence}`);
  }

  return {
    success: true,
    message: alienTotal === 0 ? 'every interface accounted for' : `${alienTotal} unaccounted`,
  };
}
