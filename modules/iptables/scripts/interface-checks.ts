/**
 * SEMANTIC validation of the firewall's INTERFACES, run before a ruleset is
 * applied (openspec/changes/firewall-interface-classification §6, §7, D11).
 *
 * WHAT CELILO DOES ABOUT AN INTERFACE IT CANNOT ACCOUNT FOR DEPENDS ON WHEN IT
 * APPEARED (design D5, amended). There is no policy toggle; the response follows
 * from what celilo knows:
 *
 *   NO BASELINE (onboarding)   celilo has never converged this box. An
 *                              unattributable interface means "I do not
 *                              understand this device" — ignorance, not
 *                              evidence. It REFUSES and applies nothing.
 *                              Shutting interfaces down on a box you have just
 *                              met is how you brick someone's router on first
 *                              contact.
 *
 *   AFTER A BASELINE           celilo converged this box with every interface
 *                              understood. One that is NOT in that baseline is
 *                              not a puzzle, it is a change to a known-good
 *                              state that nobody declared. It is DISABLED.
 *
 * An interface that IS in the baseline is never disabled, even if a declaration
 * change would now make it alien — the baseline is what "known good" means.
 *
 * `ruleset-checks.ts` asks whether the rendered text says what the fleet needs.
 * This asks a question that comes earlier: does celilo understand the box it is
 * about to render for? A ruleset can be perfect and still be the wrong ruleset
 * for a firewall holding an interface nobody declared.
 *
 * Every finding here is BLOCKING, and each is blocking for the same reason:
 * celilo cannot say what the interface is for, so anything it renders is a
 * guess. Refusing is cheap — the working ruleset stays in place — and it cannot
 * sever an uplink the way acting on a guess can.
 *
 * Pure: interface table text + declarations → findings. No SSH, no DB.
 */

import {
  type InterfaceAddress,
  type ZoneDeclaration,
  classifyInterfaces,
  defaultRouteFinding,
  externalEdge,
  subnetContains,
} from '@celilo/capabilities';
import type { FindingSeverity } from './ruleset-checks';

/** RFC 6598. celilo refuses rather than guessing — design D2 (amended). */
const CARRIER_GRADE_NAT = '100.64.0.0/10';

/** Never classified, never disabled — otherwise every firewall fails onboarding on `lo`. */
const LOOPBACK = '127.0.0.0/8';

const CARRIER_EXPLANATION =
  "That address belongs to the carrier and is shared with other subscribers, so it cannot tell celilo the fleet's real external address. celilo does not know what such an interface is for and will not guess. Only ISP equipment should hold one.";

const AMBIGUOUS_EXPLANATION =
  "celilo will not pick an external edge by interface order. Designate one with the firewall's `zone.external.ip` config.";

export type InterfaceFindingCode =
  /** An interface holds a carrier-grade NAT address (§6.1). */
  | 'carrier-grade-nat'
  /** Two or more public legs and no designation (§7.1). */
  | 'ambiguous-external-edge'
  /** The default route leaves through neither `internal` nor `external` (D11). */
  | 'default-route-off-edge'
  /** Onboarding a box with interfaces celilo cannot attribute (§8.1). */
  | 'unaccounted-interfaces';

export interface InterfaceFinding {
  code: InterfaceFindingCode;
  severity: FindingSeverity;
  /** One line, interpretable without reading the interface table. */
  message: string;
  /** The interfaces the finding is about, `name (ip)`, so a refusal is actionable. */
  interfaces: string[];
}

/**
 * Every global IPv4 address on the box, from `ip -o addr show scope global`.
 *
 * The same line format `parseExternalInterface` reads, but ALL of it: selecting
 * the edge is one question and describing the box is another, and conflating
 * them is the defect this change exists to remove.
 */
export function parseInterfaceTable(output: string): InterfaceAddress[] {
  const interfaces: InterfaceAddress[] = [];
  for (const line of output.split('\n')) {
    const match = line.match(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/);
    if (!match) continue;
    interfaces.push({ name: match[1], ip: match[2] });
  }
  return interfaces;
}

export interface InterfaceCheckInput {
  /** Raw `ip -o addr show scope global` output. */
  interfaceTable: string;
  /** Zones with declared subnets, WITH names. Never includes `external`. */
  declaredZones: ZoneDeclaration[];
  /** The operator's designated edge, from the firewall's `zone.external.ip`. */
  designatedExternalIp?: string | null;
  /** The interface carrying the default route, when celilo could read it. */
  defaultRouteInterface?: string | null;
  /**
   * The recorded baseline: the interface NAMES from the last converge where
   * celilo understood every one of them (D12).
   *
   * `null` means no baseline — this box is being onboarded, and an interface
   * celilo cannot attribute is a refusal rather than something to act on.
   */
  baseline?: readonly string[] | null;
}

/** What the converge should do about this firewall's interfaces. */
export interface InterfaceAssessment {
  /** Blocking reasons not to apply anything. */
  findings: InterfaceFinding[];
  /**
   * Interfaces to disable: `alien`, and NOT in the baseline. Always empty when
   * there is no baseline — onboarding refuses instead of acting.
   */
  toDisable: InterfaceAddress[];
  /**
   * Every interface classified `zone` or `external`, with no findings — the
   * condition under which the caller records a baseline (D12).
   */
  clean: boolean;
  /** The names to record, when `clean`. */
  interfaceNames: string[];
}

/** Describe an interface the way a refusal should name it. */
function describe(iface: { name: string; ip: string }): string {
  return `${iface.name} (${iface.ip})`;
}

/**
 * Check the firewall's interfaces before rendering anything for it.
 *
 * Ordered most-fundamental first: an address celilo cannot reason about at all,
 * then an edge it cannot choose between.
 */
export function checkInterfaces(input: InterfaceCheckInput): InterfaceFinding[] {
  const findings: InterfaceFinding[] = [];
  const interfaces = parseInterfaceTable(input.interfaceTable);
  const classifications = classifyInterfaces(interfaces, input.declaredZones);

  // ── §6.1 — carrier-grade NAT ──────────────────────────────────────────────
  //
  // Not "nobody can arrive": inbound works, the carrier NATs it like any other
  // NAT. It means this interface cannot tell celilo the fleet's real external
  // address — it belongs to the carrier and is shared with other subscribers.
  // Returning it from `exposeService` publishes an address that is not the
  // operator's, and split-horizon DNS keeps every in-fleet check green while it
  // is wrong (#626's shape).
  //
  // An earlier design delegated upstream instead. That is a guess dressed as a
  // policy: celilo does not know what a carrier interface is for, whether to NAT
  // on it, or what reach it should have. It refuses (design D2, amended).
  const carrier = interfaces.filter((i) => subnetContains(CARRIER_GRADE_NAT, i.ip));
  if (carrier.length > 0) {
    findings.push({
      code: 'carrier-grade-nat',
      severity: 'error',
      message: `${carrier.map(describe).join(', ')} holds a carrier-grade NAT address (RFC 6598). ${CARRIER_EXPLANATION}`,
      interfaces: carrier.map(describe),
    });
  }

  // ── §7.1 — an edge celilo cannot choose ───────────────────────────────────
  //
  // Before this, the first non-private address in interface order won, silently.
  // A box with two public addresses had its edge chosen by enumeration, with no
  // warning and no way to override.
  const edge = externalEdge(classifications, input.designatedExternalIp);
  if (edge.kind === 'ambiguous') {
    const named = edge.candidates.map(describe);
    findings.push({
      code: 'ambiguous-external-edge',
      severity: 'error',
      message: `${edge.candidates.length} publicly routable interfaces and none designated: ${named.join(', ')}. ${AMBIGUOUS_EXPLANATION}`,
      interfaces: named,
    });
  }

  return findings;
}

const ONBOARDING_EXPLANATION =
  'celilo has never converged this firewall, so it has no known-good state to compare against. An interface it cannot attribute means it does not understand this device, and it will not act on that: nothing was applied. Declare a zone for each interface below, or remove it, and converge again.';

/**
 * Assess the firewall's interfaces and say what the converge should DO.
 *
 * This is the whole of D5's split, in one function, so the two cases cannot
 * drift apart:
 *
 *   no baseline  → alien interfaces are a REFUSAL. `toDisable` is empty.
 *   baseline     → alien interfaces NOT in it are DISABLED. No refusal.
 *
 * The asymmetry is deliberate and is the point. At onboarding celilo is
 * ignorant, and acting on ignorance by shutting interfaces down on a box it has
 * just met is how you brick someone's router on first contact. After a baseline
 * celilo has evidence: this interface was not here when the operator signed the
 * box off, and an unannounced segment is the threat.
 */
export function assessInterfaces(input: InterfaceCheckInput): InterfaceAssessment {
  const interfaces = parseInterfaceTable(input.interfaceTable).filter(
    (i) => !subnetContains(LOOPBACK, i.ip),
  );
  const classifications = classifyInterfaces(interfaces, input.declaredZones);
  const findings = checkInterfaces(input);

  // D11 — egress must leave through `internal` or `external`.
  //
  // Only checked when celilo actually read the routing table. An absent
  // measurement is not evidence, and reporting from one celilo never took is how
  // a check starts inventing things.
  if (input.defaultRouteInterface !== undefined) {
    const route = defaultRouteFinding(classifications, input.defaultRouteInterface);
    if (route) {
      findings.push({
        code: 'default-route-off-edge',
        severity: 'error',
        message: route.message,
        interfaces: input.defaultRouteInterface ? [input.defaultRouteInterface] : [],
      });
    }
  }

  const alien = classifications.filter((c) => c.role === 'alien');
  const hasBaseline = input.baseline !== null && input.baseline !== undefined;

  if (!hasBaseline && alien.length > 0) {
    findings.push({
      code: 'unaccounted-interfaces',
      severity: 'error',
      message: `${alien.length} interface(s) celilo cannot attribute: ${alien.map(describe).join(', ')}. ${ONBOARDING_EXPLANATION}`,
      interfaces: alien.map(describe),
    });
  }

  // Disable only what appeared AFTER the box was understood. An interface in the
  // baseline stays up even if a declaration change would now make it alien:
  // the baseline is what "known good" means, and a config edit is not evidence
  // that a physical leg became hostile.
  // DEDUPE BY INTERFACE NAME. `ip -o addr show scope global` prints one line per
  // ADDRESS, and a firewall leg routinely holds several: on a real box eth2 came
  // back three times, carrying its own address plus the natIp and a dedicated
  // service ingress that `ensureIpAssigned` had added. A baseline recorded from
  // the raw list read `eth3, eth0, eth1, eth2, eth2, eth2`, and an interface
  // with two unattributable addresses would have been reported for disabling
  // twice.
  const baseline = new Set(input.baseline ?? []);
  const byName = new Map<string, { name: string; ip: string }>();
  if (hasBaseline) {
    for (const c of alien) {
      if (!baseline.has(c.name) && !byName.has(c.name)) {
        byName.set(c.name, { name: c.name, ip: c.ip });
      }
    }
  }
  const toDisable = [...byName.values()];

  return {
    findings,
    toDisable,
    clean: findings.length === 0 && alien.length === 0,
    // SORTED, so the recorded value is stable. `ip -o addr show` does not
    // guarantee an order — two runs on the same box returned
    // `eth3, eth0, eth1, eth2` and `eth1, eth2, eth3, eth0` — so an unsorted
    // list would compare as "changed" every converge and be rewritten forever.
    interfaceNames: [...new Set(interfaces.map((i) => i.name))].sort(),
  };
}

/** The blocking subset. Every interface finding is blocking; this is explicit. */
export function blockingInterfaceFindings(findings: InterfaceFinding[]): InterfaceFinding[] {
  return findings.filter((f) => f.severity === 'error');
}

/**
 * The refusal message.
 *
 * Names the firewall, the property that failed, and the interfaces involved —
 * enough to act on without reading the live interface table, and enough that a
 * later refactor cannot quietly reduce it to "converge failed".
 */
export function formatInterfaceRefusal(firewallIp: string, findings: InterfaceFinding[]): string {
  const lines = [
    `Firewall converge REFUSED for ${firewallIp} — celilo cannot account for its interfaces, so no ruleset was applied.`,
  ];
  for (const finding of findings) {
    lines.push(`  [${finding.code}] ${finding.message}`);
  }
  return lines.join('\n');
}
