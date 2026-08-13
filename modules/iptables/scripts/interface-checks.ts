/**
 * SEMANTIC validation of the firewall's INTERFACES, run before a ruleset is
 * applied (openspec/changes/firewall-interface-classification §6, §7, D11).
 *
 * SCOPE: this covers §6 (carrier-grade NAT) and §7 (an ambiguous edge) only.
 * D11's default-route invariant and the alien-interface refusal land with §8,
 * where the recorded baseline decides what "celilo cannot account for this"
 * should DO — refuse at onboarding, or disable a leg that appeared afterwards.
 * `defaultRouteFinding` already exists in `@celilo/capabilities` and is tested;
 * it is deliberately not wired here.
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
  externalEdge,
  subnetContains,
} from '@celilo/capabilities';
import type { FindingSeverity } from './ruleset-checks';

/** RFC 6598. celilo refuses rather than guessing — design D2 (amended). */
const CARRIER_GRADE_NAT = '100.64.0.0/10';

const CARRIER_EXPLANATION =
  "That address belongs to the carrier and is shared with other subscribers, so it cannot tell celilo the fleet's real external address. celilo does not know what such an interface is for and will not guess. Only ISP equipment should hold one.";

const AMBIGUOUS_EXPLANATION =
  "celilo will not pick an external edge by interface order. Designate one with the firewall's `zone.external.ip` config.";

export type InterfaceFindingCode =
  /** An interface holds a carrier-grade NAT address (§6.1). */
  | 'carrier-grade-nat'
  /** Two or more public legs and no designation (§7.1). */
  | 'ambiguous-external-edge';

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
