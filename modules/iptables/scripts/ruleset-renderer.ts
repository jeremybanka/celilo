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

import type { PortForward } from '@celilo/capabilities';
import { type DnatRuleOpts, buildDnatArgs, buildForwardArgs } from './iptables-rules';

export type { PortForward };

/** One trust tier for the default-DROP zone matrix: a zone name + its subnet CIDR. */
export interface ZoneTier {
  name: string;
  /** Subnet CIDR (operator config, e.g. `10.0.10.0/24`) — never a literal pinned here. */
  subnet: string;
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
  /**
   * The ordered SEGMENTED tiers, most-exposed first (e.g. [dmz, app, secure]),
   * for the default-DROP FORWARD matrix. Each tier gets a downstream ACCEPT to
   * the NEXT tier (dmz→app, app→secure): caddy in dmz reverse-proxies to backends
   * in app, app services reach databases in secure. Operator config
   * (network.<zone>.subnet), injected by the loader.
   */
  zoneTiers?: ZoneTier[];
  /**
   * Trusted source subnets that may reach EVERY segmented tier — the internal
   * LAN, where celilo's management box lives. This is the control plane: celilo
   * SSHes from management to every deployed box to run hooks/converges/Ansible,
   * so `internal → {dmz,app,secure}` MUST be allowed or default-DROP bricks
   * celilo's own management. (network.internal.subnet.)
   */
  trustedSubnets?: string[];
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
 * Render the complete `iptables-restore` ruleset for the desired forward set,
 * with a grown-up default-DROP FORWARD posture.
 *
 * FORWARD is deny-by-default (`:FORWARD DROP`); only these are permitted:
 *   - ESTABLISHED,RELATED (return traffic),
 *   - egress `-o <ext>` (any internal zone → internet, paired with MASQUERADE),
 *   - the coarse zone-tier matrix: each tier → the next-more-protected tier
 *     (dmz→app, app→secure) from `state.zoneTiers`,
 *   - the per-service DNAT dest-allows (external → exposed service).
 *
 * INPUT stays ACCEPT — hardening the firewall host's own INPUT chain risks
 * locking out celilo's SSH management and is out of scope here.
 */
export function renderRuleset(forwards: PortForward[], state: FirewallRenderState): string {
  const natLines: string[] = [];
  const forwardLines: string[] = [
    // Return traffic for any permitted-outbound flow.
    '-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT',
  ];

  // Egress NAT: MASQUERADE only on the external edge (never inter-zone) — matches
  // ensureEgressNat. Absent when there's no external interface (upstream does it).
  if (state.externalIface) {
    natLines.push(`-A POSTROUTING -o ${state.externalIface.name} -j MASQUERADE`);
    // Egress: internal zones may initiate out to the internet.
    forwardLines.push(`-A FORWARD -o ${state.externalIface.name} -j ACCEPT`);
  }

  const tiers = state.zoneTiers ?? [];

  // Control plane + admin: the trusted internal LAN reaches every segmented zone.
  // celilo's management box (in internal) SSHes to every deployed box to run
  // hooks/converges/Ansible — without this, default-DROP blocks celilo's own
  // fleet management (the caddy-on_install Caddyfile converge fails to reach the
  // dmz box). Also gives LAN admins access to services.
  for (const src of state.trustedSubnets ?? []) {
    for (const tier of tiers) {
      forwardLines.push(`-A FORWARD -s ${src} -d ${tier.subnet} -j ACCEPT`);
    }
  }

  // Data-plane zone-tier matrix: each segmented tier initiates to the next-more-
  // protected one (adjacent pairs). caddy(dmz)→backend(app), app→database(secure).
  // A missing subnet just omits that pair (fail-closed).
  for (let i = 0; i < tiers.length - 1; i++) {
    forwardLines.push(`-A FORWARD -s ${tiers[i].subnet} -d ${tiers[i + 1].subnet} -j ACCEPT`);
  }

  for (const fw of forwards) {
    natLines.push(...dnatLinesFor(fw, state));
    // Per-service allow: external → the exposed backend (post-DNAT dest).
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
    ':FORWARD DROP [0:0]',
    ':OUTPUT ACCEPT [0:0]',
    ...forwardLines,
    'COMMIT',
    '',
  ].join('\n');
}
