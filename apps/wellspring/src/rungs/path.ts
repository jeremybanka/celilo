/**
 * The **gateway**, **transit** and **captive** rungs — everything between this
 * machine and the open internet.
 *
 * All three are depth-probed, and transit deliberately runs twice: over the
 * default path and bound to the physical interface. That pairing is what
 * separates "the overlay is broken" from "the carrier is broken", which are the
 * two diagnoses an operator most often confuses when a VPN is involved.
 */

import { assess, isFault, skipped } from '../depth';
import type { CommandRunner, Deadline } from '../exec';
import { TOOL } from '../exec';
import { type Finding, finding, findingKey } from '../findings';
import { parseArp, physicalDefaultRoute } from '../parsers';
import { PROBE_TIMEOUT_MS, httpProbe, icmpProbe, tcpProbe } from '../probes';
import type { SystemState } from '../state';

export interface PathDeps {
  run: CommandRunner;
  deadline: Deadline;
  /** Off-net targets for the transit rung. Roles, not infrastructure. */
  transitTargets?: readonly TransitTarget[];
  captiveUrl?: string;
  captiveExpect?: string;
}

export interface TransitTarget {
  host: string;
  port: number;
  label: string;
}

/**
 * Off-net targets. Two independent operators, so one being down is
 * distinguishable from transit being down — a single target cannot tell those
 * apart, and reporting the internet as broken because one host is having a bad
 * day is a false alarm nobody forgives twice.
 */
export const DEFAULT_TRANSIT_TARGETS: readonly TransitTarget[] = [
  { host: '1.1.1.1', port: 443, label: 'a public resolver' },
  { host: '8.8.8.8', port: 443, label: 'a second public resolver' },
];

/**
 * Apple's captive-portal probe. The BODY is the assertion, never the status: an
 * intercepting portal returns a perfectly good 200 with its own login page.
 */
export const CAPTIVE_URL = 'http://captive.apple.com/hotspot-detect.html';
export const CAPTIVE_EXPECT = 'Success';

/** §4.3 — the default gateway, resolved at layer 2 and depth-probed. */
export async function gatewayRung(state: SystemState, deps: PathDeps): Promise<Finding[]> {
  const physical = physicalDefaultRoute(state.routes);
  if (!physical) {
    return [
      finding({
        rung: 'gateway',
        key: findingKey('gateway', 'default', 'present'),
        severity: 'fault',
        title: 'There is no default route',
        detail:
          'Nothing off the local segment is reachable, whatever the rungs above report. An overlay holding a default route does not count here — this looks for the physical path underneath it.',
      }),
    ];
  }

  const gateway = physical.gateway;
  const findings: Finding[] = [];

  // Layer 2 first: a gateway address that never resolves to a hardware address
  // is a different fault from one that answers ARP but not IP, and the
  // remediations do not overlap.
  const arp = await deps.run([TOOL.arp, '-n', gateway], deps.deadline.clamp(PROBE_TIMEOUT_MS.icmp));
  const mac = parseArp(arp.stdout);
  if (!mac) {
    findings.push(
      finding({
        rung: 'gateway',
        key: findingKey('gateway', gateway, 'l2'),
        severity: 'fault',
        title: `The gateway ${gateway} does not answer at layer 2`,
        detail: `No hardware address could be resolved for it on ${physical.netif}. Either nothing is at that address, or the segment is not carrying traffic — this is not an IP-level fault.`,
      }),
    );
  } else {
    findings.push(
      finding({
        rung: 'gateway',
        key: findingKey('gateway', gateway, 'l2'),
        severity: 'info',
        title: `The gateway ${gateway} is at ${mac}`,
        detail: `Resolved on ${physical.netif}.`,
      }),
    );
  }

  // Depth-probed. A gateway that drops ICMP is extremely common and must not
  // be reported as down for it — hence L4 against a port routers usually hold
  // open, and no verdict from ICMP alone.
  const [l3, l4] = await Promise.all([
    icmpProbe(deps.run, gateway, deps.deadline.clamp(PROBE_TIMEOUT_MS.icmp)),
    tcpProbe(deps.run, gateway, 53, deps.deadline.clamp(PROBE_TIMEOUT_MS.tcp)),
  ]);
  const probe = assess(gateway, l3, l4, skipped('l7', 'no protocol probe for a gateway'));

  findings.push(
    finding({
      rung: 'gateway',
      key: findingKey('gateway', gateway, 'reachable'),
      severity: isFault(probe.verdict) && probe.verdict !== 'port-filtered' ? 'fault' : 'info',
      title:
        probe.verdict === 'unreachable'
          ? `The gateway ${gateway} does not answer`
          : `The gateway ${gateway} answers`,
      detail:
        probe.verdict === 'port-filtered'
          ? 'It answers ICMP but not the port probed. That is normal for a router with no service on it and is NOT a fault — the layer-2 and routing checks are what matter here.'
          : `Verdict: ${probe.verdict}.`,
      depths: probe,
    }),
  );
  return findings;
}

/**
 * §4.4 — transit over the default path AND bound to the physical interface.
 *
 * The pairing is the point. Failing over the default path while succeeding
 * bound to the physical interface attributes the fault to the overlay; failing
 * both attributes it to the carrier or upstream.
 */
export async function transitRung(state: SystemState, deps: PathDeps): Promise<Finding[]> {
  const targets = deps.transitTargets ?? DEFAULT_TRANSIT_TARGETS;
  const physical = physicalDefaultRoute(state.routes);
  // The physical interface's OWN address. Binding to it is what makes macOS
  // use that interface's scoped route table instead of the default route an
  // overlay may be holding. Without it the "bound" probe is byte-identical to
  // the default-path probe and the comparison means nothing.
  const physicalAddress = physical
    ? state.interfaces.get(physical.netif)?.addresses.find((a) => !a.startsWith('169.254.'))
    : undefined;

  const results = await Promise.all(
    targets.map(async (target) => {
      const [l3, l4] = await Promise.all([
        icmpProbe(deps.run, target.host, deps.deadline.clamp(PROBE_TIMEOUT_MS.icmp)),
        tcpProbe(deps.run, target.host, target.port, deps.deadline.clamp(PROBE_TIMEOUT_MS.tcp)),
      ]);
      const viaDefault = assess(target.host, l3, l4, skipped('l7', 'transit probes stop at L4'));

      const bound = physicalAddress
        ? await tcpProbe(
            deps.run,
            target.host,
            target.port,
            deps.deadline.clamp(PROBE_TIMEOUT_MS.tcp),
            physicalAddress,
          )
        : null;
      return { target, viaDefault, boundOk: bound === null ? null : bound.outcome === 'ok' };
    }),
  );

  const anyDefaultOk = results.some((r) => !isFault(r.viaDefault.verdict));
  if (anyDefaultOk) {
    const first = results.find((r) => !isFault(r.viaDefault.verdict));
    return [
      finding({
        rung: 'transit',
        key: findingKey('transit', 'offnet', 'reachable'),
        severity: 'info',
        title: 'Off-net transit works',
        detail: `Reached ${first?.target.label} over the default path.`,
        depths: first?.viaDefault,
      }),
    ];
  }

  // Everything failed over the default path. The bound probe decides who to
  // blame — and when it also fails, the fault is below the overlay, not in it.
  const boundWorks = results.some((r) => r.boundOk === true);
  const overlayHoldsDefault = state.routes.some(
    (r) => r.destination === 'default' && r.netif !== physical?.netif,
  );

  return [
    finding({
      rung: 'transit',
      key: findingKey('transit', 'offnet', 'reachable'),
      severity: 'fault',
      title: boundWorks
        ? 'Off-net transit fails over the default path but works on the physical interface'
        : 'Off-net transit fails everywhere',
      detail: boundWorks
        ? `Every off-net target failed over the default path and at least one succeeded bound to ${physical?.netif} (${physicalAddress}). The fault is in whatever holds the default route${overlayHoldsDefault ? ' — an overlay does' : ''}, not in the carrier.`
        : physicalAddress === undefined
          ? 'Every off-net target failed over the default path. The physical interface has no usable address to bind a comparison probe to, so this run CANNOT say whether an overlay or the carrier is at fault.'
          : 'Every off-net target failed both over the default path and bound to the physical interface. The fault is the carrier or upstream of it, not an overlay.',
      depths: results[0]?.viaDefault,
    }),
  ];
}

/**
 * §4.5 — captive-portal detection.
 *
 * Asserting on the response BODY rather than the status code, because an
 * intercepting portal answers 200 with its own page and a status check calls
 * that success.
 */
export async function captiveRung(deps: PathDeps): Promise<Finding[]> {
  const url = deps.captiveUrl ?? CAPTIVE_URL;
  const expect = deps.captiveExpect ?? CAPTIVE_EXPECT;
  const result = await httpProbe(
    deps.run,
    { url, expectBody: expect },
    deps.deadline.clamp(PROBE_TIMEOUT_MS.http),
  );
  const probe = assess(url, skipped('l3', 'not probed for a URL'), skipped('l4'), result);
  const key = findingKey('captive', 'probe', 'intercepted');

  if (result.outcome === 'unexpected') {
    return [
      finding({
        rung: 'captive',
        key,
        severity: 'fault',
        title: 'A captive portal is intercepting traffic',
        detail: `${url} answered, but not with the expected content. Requests are being answered by something other than the intended host, so connections will appear to succeed while carrying the wrong thing.`,
        remediation: 'Open a browser to complete the portal login, then re-run.',
        depths: probe,
      }),
    ];
  }
  if (result.outcome === 'fail') {
    return [
      finding({
        rung: 'captive',
        key,
        severity: 'info',
        title: 'The captive-portal probe got no answer',
        detail: `${url} did not respond, so interception could not be ruled in or out. If transit is failing, that is the reason and this check tells you nothing extra.`,
        depths: probe,
      }),
    ];
  }
  return [
    finding({
      rung: 'captive',
      key,
      severity: 'info',
      title: 'No captive portal',
      detail: `${url} returned the expected content unmodified.`,
      depths: probe,
    }),
  ];
}
