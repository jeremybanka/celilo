/**
 * SEMANTIC validation of a rendered ruleset, run before it is applied
 * (openspec/changes/firewall-converge-safety).
 *
 * The converge pipeline already validates the rendered set with
 * `iptables-restore --test`. That checks SYNTAX. The ruleset that took the
 * fleet offline was syntactically perfect — it simply did not say what it
 * needed to say, so nothing failed and nothing rolled back. These checks are
 * the semantic counterpart: they read the rendered text and ask whether the
 * properties the fleet depends on actually survived the render.
 *
 * Pure (rendered text + the state it was rendered from → findings), so every
 * finding is testable without a firewall, and so the same checks can run under
 * `config.dryRun` — a preview that says "this would strand the control plane"
 * is worth more than one that only prints rules the operator must read
 * correctly.
 */

import {
  type FirewallRenderState,
  egressNetworkSubnet,
  subnetsNeedingTranslation,
} from './ruleset-renderer';

export type FindingSeverity = 'error' | 'warning';

export type FindingCode =
  /** A zone is permitted to egress but nothing translates its source. */
  | 'egress-without-translation'
  /** A downstream zone can reach the private network carrying its default route. */
  | 'uplink-isolation-missing'
  /** celilo's control plane cannot reach a zone it manages. */
  | 'control-plane-unreachable'
  /** celilo's control-plane network could not be determined at all. */
  | 'control-plane-unknown'
  /** A segmented data-plane leg can terminate SSH on the firewall host. */
  | 'host-ssh-isolation-missing';

export interface RenderFinding {
  code: FindingCode;
  /** `error` blocks the apply; `warning` is reported and applied. */
  severity: FindingSeverity;
  /** One line, interpretable without reading the rendered rules. */
  message: string;
  /** The subnets the finding is about — named so a refusal is actionable. */
  subnets: string[];
}

/** Does the rendered text contain this exact rule line? */
function hasRule(rendered: string, rule: string): boolean {
  return rendered.split('\n').includes(rule);
}

/** Index of an exact rule line, or -1 when absent. */
function ruleIndex(rendered: string, rule: string): number {
  return rendered.split('\n').indexOf(rule);
}

/**
 * Check a rendered ruleset against the properties the fleet depends on.
 *
 * Deliberately reads the rendered TEXT rather than re-deriving from `state`:
 * the text is what will be applied, so a renderer bug is caught rather than
 * reproduced.
 */
export function checkRenderedSet(rendered: string, state: FirewallRenderState): RenderFinding[] {
  const findings: RenderFinding[] = [];
  const tiers = state.zoneTiers ?? [];
  const egressIface = state.egressIface ?? state.externalIface?.name;

  // --- Data-plane legs cannot terminate SSH on the firewall host ---
  // Interface-scoped rather than source-scoped: a source CIDR check can be
  // bypassed by spoofing a trusted address on the untrusted physical leg.
  const sshExposed = [...new Set(state.sshRestrictedIfaces ?? [])].filter(
    (iface) =>
      !hasRule(rendered, `-A INPUT -i ${iface} -p tcp --dport 22 -j DROP`) &&
      !hasRule(rendered, `-A INPUT -i ${iface} -j DROP`),
  );
  if (sshExposed.length > 0) {
    findings.push({
      code: 'host-ssh-isolation-missing',
      severity: 'error',
      message: `The firewall host can terminate SSH arriving on segmented data-plane interface(s) ${sshExposed.join(', ')}. Those legs are forwarding paths, not management paths.`,
      subnets: [],
    });
  }

  // --- Permitted egress is translated egress ---
  if (egressIface && hasRule(rendered, `-A FORWARD -o ${egressIface} -j ACCEPT`)) {
    const blanket = hasRule(rendered, `-A POSTROUTING -o ${egressIface} -j MASQUERADE`);
    // Checked against the same set the renderer translates — every network
    // BEHIND this firewall, not just the data-plane tiers. On a downstream
    // firewall the egress leg is the LAN leg, so an untranslated network is
    // unreachable from the LAN too, not merely from the internet.
    const needTranslation = subnetsNeedingTranslation(state);
    const untranslated = blanket
      ? []
      : needTranslation.filter(
          (subnet) =>
            !hasRule(rendered, `-A POSTROUTING -s ${subnet} -o ${egressIface} -j MASQUERADE`),
        );

    if (!blanket && needTranslation.length === 0) {
      // Egress permitted, and not one network known to translate for. Rendering
      // this leaves everything behind the firewall leaving un-SNAT'd.
      findings.push({
        code: 'egress-without-translation',
        severity: 'error',
        message: `Egress is permitted out ${egressIface} but no networks behind this firewall are known, so no source translation was rendered — their traffic would leave un-SNAT'd and never be answered.`,
        subnets: [],
      });
    } else if (untranslated.length > 0) {
      findings.push({
        code: 'egress-without-translation',
        severity: 'error',
        message: `Egress is permitted out ${egressIface} for ${untranslated.join(', ')} but no POSTROUTING translation covers them — their traffic would leave with un-SNAT'd sources and never be answered, by the internet OR by a host on the LAN.`,
        subnets: untranslated,
      });
    }
  }

  // --- A downstream egress leg is not an implicit trusted-LAN permission ---
  // On a leaf firewall the egress interface is a real external edge. On a
  // downstream firewall, however, that same interface also carries a private
  // uplink network. A broad `-o <egress> ACCEPT` therefore needs destination
  // denies before it, or every segmented tier can initiate into that private
  // network while the ruleset still appears deny-by-default.
  if (egressIface && !state.externalIface) {
    const uplinkSubnet = egressNetworkSubnet(state);
    const egressAllow = ruleIndex(rendered, `-A FORWARD -o ${egressIface} -j ACCEPT`);
    if (uplinkSubnet && egressAllow >= 0) {
      const protectedSubnets = new Set([
        ...(state.frontedSubnets ?? []),
        ...tiers.map((tier) => tier.subnet),
      ]);
      const exposed = [...protectedSubnets]
        .filter((subnet) => subnet !== uplinkSubnet)
        .filter((subnet) => {
          const deny = ruleIndex(
            rendered,
            `-A FORWARD -s ${subnet} -d ${uplinkSubnet} -j DROP`,
          );
          return deny < 0 || deny > egressAllow;
        });

      if (exposed.length > 0) {
        findings.push({
          code: 'uplink-isolation-missing',
          severity: 'error',
          message: `The downstream egress allow on ${egressIface} precedes no destination deny protecting its private uplink network (${uplinkSubnet}) from ${exposed.join(', ')}. Those zones could initiate into the trusted uplink LAN.`,
          subnets: exposed,
        });
      }
    }
  }

  // --- The control plane can still reach the zones it manages ---
  if (!state.controlPlaneSubnet) {
    // Distinct from "known and absent": celilo cannot check a reachability it
    // cannot name, and rendering silently past that is how the control plane
    // got cut off from every zone it manages.
    findings.push({
      code: 'control-plane-unknown',
      severity: 'warning',
      message:
        "celilo's control-plane network is unknown, so control-plane reachability " +
        'could not be checked against this ruleset.',
      subnets: [],
    });
  } else {
    const cp = state.controlPlaneSubnet;
    const unreachable = tiers
      .filter((tier) => !hasRule(rendered, `-A FORWARD -s ${cp} -d ${tier.subnet} -j ACCEPT`))
      .map((tier) => tier.subnet);
    if (unreachable.length > 0) {
      findings.push({
        code: 'control-plane-unreachable',
        severity: 'error',
        message: `The control plane (${cp}) has no rule reaching ${unreachable.join(', ')}. celilo drives every deploy over SSH from there, so applying this would disable the mechanism needed to repair it.`,
        subnets: unreachable,
      });
    }
  }

  return findings;
}

export function blockingFindings(findings: RenderFinding[]): RenderFinding[] {
  return findings.filter((f) => f.severity === 'error');
}

/**
 * The refusal message.
 *
 * In the incident this change exists to prevent, the firewall said nothing and
 * the failure surfaced two modules away as a DDNS timeout. So this names the
 * firewall, the property that failed, and the subnets or rules involved — enough
 * to act on without reading the live iptables state, and enough that a later
 * refactor cannot quietly reduce it to "converge failed".
 */
export function formatConvergeRefusal(
  firewallIp: string,
  findings: RenderFinding[],
  unattributable: string[],
): string {
  const lines = [
    `Firewall converge REFUSED for ${firewallIp} — the rendered ruleset was not applied.`,
  ];

  for (const finding of findings) {
    lines.push(`  [${finding.code}] ${finding.message}`);
  }

  if (unattributable.length > 0) {
    lines.push(
      `  [unattributable-removal] Applying this would remove ${unattributable.length} rule(s) that celilo did not author and no registry change explains:`,
    );
    for (const rule of unattributable) lines.push(`      ${rule}`);
    lines.push(
      '  Register them (exposeService / registerTrustedSource) so the renderer emits them, ' +
        'or set `force` on the firewall config to apply anyway and record the removal.',
    );
  }

  return lines.join('\n');
}
