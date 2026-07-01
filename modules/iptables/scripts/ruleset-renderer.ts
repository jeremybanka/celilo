/**
 * Pure renderer: the desired port-forward set + the firewall's runtime state →
 * a COMPLETE `iptables-restore` file (v2/UNIFIED_MANAGEMENT.md firewall converge).
 *
 * This replaces the per-rule `iptables -A` / check-then-add / try-both-shapes-and-
 * delete lifecycle with a single rendered ruleset applied atomically via
 * `iptables-restore < rules.v4` (idempotent — the whole table is replaced; and
 * writing rules.v4 IS the reboot-persistence, subsuming the old `iptables-save`).
 *
 * Rule shapes are produced by REUSING `buildDnatArgs`/`buildForwardArgs` from
 * iptables-rules.ts, so the rendered rules are byte-identical to the ones the
 * incremental code installs today — the semantic-equivalence requirement is met
 * by construction, not by hand-copying.
 *
 * Pure + deterministic → unit-tested against the exact current rule strings and
 * diffable against a golden `iptables-restore --test`.
 */

import {
  type DnatRuleOpts,
  type Protocol,
  buildDnatArgs,
  buildForwardArgs,
} from './iptables-rules';

/** One desired port-forward — the registry's record. External port == internal port (no translation today). */
export interface PortForward {
  /** Backend (destination) IP the traffic is forwarded to. */
  internalIp: string;
  /** Port (external and internal — no translation). */
  port: number;
  protocol: Protocol;
  /**
   * Dedicated INTERNAL ingress IP (ISS-0156). When set, this forward is
   * internal-only: DNAT `ingressIp:port → internalIp` with NO external exposure.
   */
  ingressIp?: string;
  /** Human description (also recorded in the registry). */
  description: string;
}

/** The firewall's runtime state that shapes the rendered rules (detected at render time). */
export interface FirewallRenderState {
  /** The firewall's NAT ingress IP — DNAT'd (no `-i`) so any zone can reach the service (ISS-0098). */
  natIp: string;
  /**
   * The detected external interface, or null when this firewall has no external
   * edge (the upstream-delegation topology — egress + external DNAT live upstream).
   */
  externalIface?: { name: string; ip: string } | null;
}

/** Strip the leading `-t nat ` that `buildDnatArgs` emits — inside an iptables-restore `*nat` section it's implicit. */
function natRestoreLine(dnatArgs: string): string {
  return dnatArgs.replace(/^-t nat /, '');
}

/**
 * Render the DNAT lines (nat/PREROUTING) for one forward, matching the three
 * paths the incremental code takes:
 *   - ingressIp set   → single DNAT on the ingress IP (internal-only).
 *   - external iface  → interface-scoped DNAT on the external IP + a natIp DNAT.
 *   - no external     → natIp DNAT only (external handled by the upstream firewall).
 */
function dnatLinesFor(fw: PortForward, state: FirewallRenderState): string[] {
  const base: Omit<DnatRuleOpts, 'natIp' | 'externalIface' | 'externalIp'> = {
    protocol: fw.protocol,
    port: fw.port,
    destIp: fw.internalIp,
  };

  if (fw.ingressIp) {
    return [natRestoreLine(buildDnatArgs({ ...base, natIp: fw.ingressIp }))];
  }

  const lines: string[] = [];
  if (state.externalIface) {
    // Interface-scoped external DNAT (matches inbound-on-WAN, `-d externalIp`).
    lines.push(
      natRestoreLine(
        buildDnatArgs({
          ...base,
          natIp: '',
          externalIface: state.externalIface.name,
          externalIp: state.externalIface.ip,
        }),
      ),
    );
  }
  // natIp DNAT (no `-i`) so clients in ANY zone reach the service (ISS-0098).
  if (state.natIp) {
    lines.push(natRestoreLine(buildDnatArgs({ ...base, natIp: state.natIp })));
  }
  return lines;
}

/**
 * Render the complete `iptables-restore` ruleset for the desired forward set.
 *
 * NOTE (default-DROP is a deliberate follow-up): the FORWARD chain policy stays
 * `ACCEPT` here so the rendered ruleset is behaviourally identical to today's
 * (the incremental code relies on the default-ACCEPT FORWARD for inter-zone
 * routing). Flipping FORWARD to `DROP` — the "grown-up" deny-by-default posture —
 * requires ALSO rendering the ESTABLISHED,RELATED allow AND the full permitted
 * zone-traversal matrix, or legitimate inter-zone traffic breaks. That matrix is
 * an operator security-policy input; wire it via `zoneTraversal` once defined.
 */
export function renderRuleset(forwards: PortForward[], state: FirewallRenderState): string {
  const natLines: string[] = [];
  const forwardLines: string[] = [];

  // Egress NAT: MASQUERADE only on the external edge (never inter-zone) — matches
  // ensureEgressNat. Absent when there's no external interface (upstream does it).
  if (state.externalIface) {
    natLines.push(`-A POSTROUTING -o ${state.externalIface.name} -j MASQUERADE`);
  }

  for (const fw of forwards) {
    natLines.push(...dnatLinesFor(fw, state));
    forwardLines.push(
      buildForwardArgs({ protocol: fw.protocol, port: fw.port, destIp: fw.internalIp }),
    );
  }

  return [
    '# Managed by celilo — rendered from the port-forward registry. DO NOT EDIT BY HAND:',
    '# the next converge (exposeService/unexposeService) overwrites this file.',
    '*nat',
    ':PREROUTING ACCEPT [0:0]',
    ':INPUT ACCEPT [0:0]',
    ':OUTPUT ACCEPT [0:0]',
    ':POSTROUTING ACCEPT [0:0]',
    ...natLines,
    'COMMIT',
    '*filter',
    ':INPUT ACCEPT [0:0]',
    ':FORWARD ACCEPT [0:0]',
    ':OUTPUT ACCEPT [0:0]',
    ...forwardLines,
    'COMMIT',
    '',
  ].join('\n');
}
