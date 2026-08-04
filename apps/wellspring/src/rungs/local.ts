/**
 * The **link** and **address** rungs — the bottom two.
 *
 * They are cheap, they are stateless, and they are the ones that make every
 * rung above them meaningless when they fail. A machine with no carrier and a
 * self-assigned address will produce a page of DNS and transit failures that
 * all say the same thing; §5's suppression exists so that page collapses to
 * these two findings.
 */

import { type Finding, finding, findingKey } from '../findings';
import { type InterfaceState, isSelfAssigned, physicalDefaultRoute } from '../parsers';
import type { SystemState } from '../state';

/**
 * macOS Internet Sharing creates this bridge. If it exists, the machine is
 * serving a hotspot — worth stating, because it changes what "the network" is
 * and because a shared link behaves differently from a joined one.
 */
export const HOTSPOT_BRIDGE = 'bridge100';

/** §4.1 — carrier, SSID/BSSID, and whether this machine is serving a hotspot. */
export function linkFindings(state: SystemState): Finding[] {
  const findings: Finding[] = [];
  const defaultDevice = physicalDefaultRoute(state.routes)?.netif;

  for (const [device, iface] of state.interfaces) {
    const summary = state.dhcp.get(device);
    const where = [
      summary?.ssid ? `SSID ${summary.ssid}` : null,
      summary?.bssid ? `BSSID ${summary.bssid}` : null,
    ]
      .filter(Boolean)
      .join(', ');

    if (!iface.active) {
      // An idle interface with no carrier is NORMAL — a laptop has several
      // (Thunderbolt bridges, unplugged adapters) and faulting every one of
      // them buries the single interface that matters under noise. It is only
      // a fault when it is the interface the machine is actually trying to
      // route through.
      const carriesDefault = device === defaultDevice;
      findings.push(
        finding({
          rung: 'link',
          key: findingKey('link', device, 'carrier'),
          severity: carriesDefault ? 'fault' : 'info',
          title: carriesDefault
            ? `${device} carries the default route and has no carrier`
            : `${device} is idle (no carrier)`,
          detail: carriesDefault
            ? 'The interface the default route points at reports status inactive. Nothing above this rung can work.'
            : 'Not carrying a link and not the default path — an unused interface, which is expected on a machine with several.',
        }),
      );
      continue;
    }

    findings.push(
      finding({
        rung: 'link',
        key: findingKey('link', device, 'carrier'),
        severity: 'info',
        title: `${device} is up${where ? ` (${where})` : ''}`,
        detail: `MTU ${iface.mtu ?? 'unknown'}; hardware address ${iface.macAddress ?? 'unknown'}.`,
      }),
    );
  }

  if (state.interfaces.has(HOTSPOT_BRIDGE)) {
    findings.push(
      finding({
        rung: 'link',
        key: findingKey('link', HOTSPOT_BRIDGE, 'hotspot'),
        severity: 'info',
        title: 'This machine is serving a hotspot',
        detail: `${HOTSPOT_BRIDGE} exists, which macOS creates for Internet Sharing. Other devices are routing through this machine.`,
      }),
    );
  }

  const anyActive = [...state.interfaces.values()].some((i) => i.active);
  if (!anyActive) {
    findings.push(
      finding({
        rung: 'link',
        key: findingKey('link', 'all', 'carrier'),
        severity: 'fault',
        title: 'No network interface is carrying a link',
        detail:
          'Nothing on this machine has a carrier, so nothing above this rung can work. This is the failing rung.',
      }),
    );
  }
  return findings;
}

/** §4.2 — address assignment, self-assigned detection, DHCP lease state. */
export function addressFindings(state: SystemState): Finding[] {
  const findings: Finding[] = [];

  for (const [device, iface] of state.interfaces) {
    if (!iface.active) continue;
    findings.push(addressFinding(device, iface, state));
  }
  return findings;
}

function addressFinding(device: string, iface: InterfaceState, state: SystemState): Finding {
  const key = findingKey('address', device, 'assignment');
  const lease = state.dhcp.get(device)?.leaseState;

  if (iface.addresses.length === 0) {
    return finding({
      rung: 'address',
      key,
      severity: 'fault',
      title: `${device} has a carrier but no address`,
      detail: `The link is up and nothing was assigned${lease ? ` (DHCP lease state: ${lease})` : ''}. Nothing above this rung can work over ${device}.`,
    });
  }

  const selfAssigned = iface.addresses.filter(isSelfAssigned);
  if (selfAssigned.length > 0 && selfAssigned.length === iface.addresses.length) {
    return finding({
      rung: 'address',
      key,
      severity: 'fault',
      title: `${device} assigned itself an address — DHCP did not answer`,
      detail: `Only link-local addresses are present (${selfAssigned.join(', ')}), which macOS assigns when no DHCP server responds${lease ? `; lease state ${lease}` : ''}. The machine can talk to nothing beyond its own segment.`,
      remediation:
        'Check the DHCP server, the cable or the association — nothing further up will work until an address is assigned.',
    });
  }

  return finding({
    rung: 'address',
    key,
    severity: 'info',
    title: `${device} has ${iface.addresses.join(', ')}`,
    detail: lease
      ? `DHCP lease state: ${lease}.`
      : 'Statically configured, or no DHCP lease recorded.',
  });
}
