/**
 * Pure renderer: the desired port-forward set + the firewall's runtime state →
 * a COMPLETE `iptables-restore` file (openspec/changes/unified-management-no-ssh/proposal.md firewall converge).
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
import {
  type DnatRuleOpts,
  buildDnatArgs,
  buildForwardArgs,
  subnetContains,
} from './iptables-rules';
import type { UpstreamAccessRule } from './upstream-access';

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
   * edge (the upstream-delegation topology — the external DNAT lives at the
   * leaf). Drives the blanket egress MASQUERADE and the interface-scoped
   * external DNAT.
   *
   * This field selects WHICH translation is rendered, never WHETHER one is.
   * It used to gate egress translation entirely, on the reasoning that with no
   * external edge "upstream does it" — and that assumption took the fleet
   * offline. An upstream only translates on this firewall's behalf if it can
   * route back to the zone subnets; a consumer ISP router NATs its own LAN and
   * knows nothing of them, so it silently blackholes every reply. A downstream
   * firewall translates for itself — see the egress block in `renderRuleset`.
   */
  externalIface?: { name: string; ip: string } | null;
  /**
   * Interfaces to isolate: `alien`, and not in the recorded baseline (D6/D12).
   *
   * Rendered as per-interface INPUT and FORWARD DROP rules. Refusing to FORWARD
   * alone is insufficient — FORWARD never sees traffic addressed to the firewall
   * itself, and the INPUT chain's policy is ACCEPT, so an interface that is up
   * but not forwarding still terminates connections to every service on the
   * host. Holding an address on an untrusted segment IS the exposure.
   *
   * The chain POLICY stays ACCEPT. Hardening it wholesale risks celilo's own SSH
   * management path and is out of scope (see the header of this file); these are
   * targeted, per-interface rules instead.
   */
  disabledIfaces?: readonly string[];
  /**
   * Zone interfaces that must not terminate SSH on the firewall host.
   *
   * These are the physical legs classified into segmented data-plane tiers
   * (`dmz`, `app`, `secure`, or any future tier supplied by the operator). The
   * INPUT policy deliberately remains ACCEPT so management paths are not
   * inferred or globally hardened; only TCP/22 arriving on a known data-plane
   * leg is denied.
   */
  sshRestrictedIfaces?: readonly string[];
  /**
   * The egress (internet-bound) interface — the default route's device. On a leaf
   * this equals `externalIface.name`; on a DOWNSTREAM firewall (no external edge)
   * it's the uplink toward the upstream firewall. The default-DROP FORWARD egress
   * allow keys on this so a downstream firewall still lets its zones reach the
   * internet (else default-DROP blocks e.g. caddy's ACME/DNS). Falls back to
   * `externalIface.name` when not supplied.
   */
  egressIface?: string;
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
  /**
   * celilo's control-plane network, as a DESTINATION for trusted sources.
   *
   * The tier matrix covers dmz/app/secure; `secure-mgmt` is deliberately not a
   * tier (it reaches every tier by trust, and is not part of the data-plane
   * chain). But a trusted source often needs to reach the control plane itself —
   * an admin VPN's whole purpose includes reaching celilo-mgr — and nothing in
   * the tier matrix expresses that.
   *
   * A trusted subnet is never rendered as reaching ITSELF, so with only the
   * derived control plane trusted this emits nothing and the ruleset is
   * unchanged.
   */
  controlPlaneSubnet?: string;
  /**
   * The address on this firewall's EGRESS interface, read off the box.
   *
   * Used to DERIVE which network the firewall egresses through — whichever known
   * subnet contains this address — so that network can be excluded from egress
   * translation: a host on it is already routable there, and SNAT'ing it would
   * rewrite that traffic for no reason (D1).
   *
   * An address rather than a subnet, and read rather than configured, because
   * the egress network is a fact about the routing table. A configured copy of
   * a fact is a copy that can disagree with it — and `network.internal.subnet`,
   * the obvious thing to configure, is only the egress network on topologies
   * where the firewall happens to route out through its internal leg.
   *
   * Absent → nothing is excluded, costing at most one rule that matches nothing.
   */
  egressIp?: string;
  /**
   * The declared subnet carrying this downstream firewall's default route.
   *
   * This remains separate from `frontedSubnets`: the upstream transit network
   * must be identifiable so segmented zones can be denied access to it, but it
   * does not live behind this firewall and must never be translated as though
   * it did. The address on the egress interface still has to fall inside this
   * subnet before it is trusted as the active uplink network.
   */
  upstreamSubnet?: string;
  /**
   * Every downstream declared zone subnet, read from `network.<zone>.subnet`
   * across celilo's whole zone list rather than just the three data-plane tiers.
   *
   * Declaring a zone's subnet is therefore sufficient to have it translated; no
   * module has to register it. That is the difference between `secure-mgmt` and
   * the control-plane VPN being covered because someone deployed the right
   * module, and being covered because the operator said the network exists.
   *
   * The configured upstream transit zone and `external` are excluded by the
   * loader because neither lives behind this firewall.
   */
  frontedSubnets?: string[];
  /** Explicit, tuple-scoped exceptions through the otherwise isolated upstream boundary. */
  upstreamAccessRules?: readonly UpstreamAccessRule[];
}

/** Every subnet the renderer can identify, in stable operator-derived order. */
function knownSubnets(state: FirewallRenderState): string[] {
  const subnets = new Set<string>((state.zoneTiers ?? []).map((tier) => tier.subnet));
  for (const subnet of state.frontedSubnets ?? []) subnets.add(subnet);
  if (state.controlPlaneSubnet) subnets.add(state.controlPlaneSubnet);
  for (const subnet of state.trustedSubnets ?? []) subnets.add(subnet);
  return [...subnets];
}

/** The declared network containing the firewall's default-route address, if known. */
export function egressNetworkSubnet(state: FirewallRenderState): string | undefined {
  const egressIp = state.egressIp;
  if (!egressIp) return undefined;
  if (state.upstreamSubnet && subnetContains(state.upstreamSubnet, egressIp)) {
    return state.upstreamSubnet;
  }
  return knownSubnets(state).find((subnet) => subnetContains(subnet, egressIp));
}

/**
 * The subnets whose egress this firewall must translate.
 *
 * Every network that lives BEHIND this firewall, not just the data-plane tiers:
 * a downstream firewall's egress interface is its LAN leg, so internet traffic
 * and any explicitly permitted traffic to a host on that LAN use the same
 * translation path. Translation only makes replies routable; it does not grant
 * permission. Anything the firewall fronts therefore needs translation for
 * internet egress and for any uplink-LAN flow policy explicitly allows —
 *
 *   - the segmented tiers (dmz/app/secure),
 *   - every OTHER downstream declared zone subnet (`frontedSubnets`) —
 *     `secure-mgmt` and any zone added later; declaring the subnet is enough,
 *     no module has to register it,
 *   - celilo's control plane, which is not a tier but may reach LAN services,
 *   - registered trusted sources, e.g. the admin VPN's client subnet, whose
 *     whole purpose is reaching things — including on the LAN.
 *
 * Minus the LAN itself, which is already routable there.
 *
 * When policy permits such a flow, an unmanaged LAN device replies to its own
 * default gateway — the operator's ISP router — which knows nothing of these
 * networks. Untranslated, the request arrives and the reply is dropped by a box
 * celilo does not manage.
 */
export function subnetsNeedingTranslation(state: FirewallRenderState): string[] {
  const subnets = new Set<string>(knownSubnets(state));
  // The egress network itself, by CONTAINMENT rather than string equality: the
  // same subnet can arrive from several sources and need not be spelled
  // identically, and nothing has to declare which zone the firewall egresses on.
  const egressIp = state.egressIp;
  if (egressIp) {
    for (const subnet of [...subnets]) {
      if (subnetContains(subnet, egressIp)) subnets.delete(subnet);
    }
  }
  return [...subnets];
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
 *   - egress `-o <ext>` (any internal zone → internet, paired with MASQUERADE;
 *     downstream segmented tiers are denied to the private uplink network first),
 *   - the coarse zone-tier matrix: each tier → the next-more-protected tier
 *     (dmz→app, app→secure) from `state.zoneTiers`,
 *   - the per-service DNAT dest-allows (external → exposed service).
 *
 * INPUT stays ACCEPT, with targeted SSH denies on segmented data-plane legs.
 * This protects the firewall host without guessing at or globally hardening its
 * management paths.
 */
export function renderRuleset(forwards: PortForward[], state: FirewallRenderState): string {
  const natLines: string[] = [];
  const forwardLines: string[] = [
    // Return traffic for any permitted-outbound flow.
    '-A FORWARD -m state --state ESTABLISHED,RELATED -j ACCEPT',
  ];

  const tiers = state.zoneTiers ?? [];

  // Deliberate, tuple-scoped access to a service on the upstream transit
  // network. These rules MUST precede the broad protected-subnet → upstream
  // deny below. Their config is validated against both declared boundaries
  // before this renderer is called; the default remains no exceptions.
  for (const rule of state.upstreamAccessRules ?? []) {
    forwardLines.push(
      `-A FORWARD -s ${rule.source} -d ${rule.destination} -p ${rule.protocol.toLowerCase()} --dport ${rule.port} -j ACCEPT`,
    );
  }

  // Egress: zones may initiate out to the internet — permitted via the egress
  // (default-route) interface. On a leaf that's the external iface; on a
  // downstream firewall it's the uplink toward the upstream. Inter-zone traffic
  // exits a zone interface (not this one), so it stays governed by the tier matrix.
  const egressIface = state.egressIface ?? state.externalIface?.name;
  if (egressIface) {
    // A downstream firewall's default route and its private upstream transit
    // network share one interface. The broad egress allow below must not turn
    // that physical fact into an implicit protected-network → upstream-LAN
    // permission: every network fronted by this firewall stays isolated from
    // the transit LAN while internet-bound traffic still exits this interface.
    //
    // ESTABLISHED,RELATED is already first, so replies to upstream-initiated
    // flows remain valid. `trustedSubnets` deliberately does not bypass this
    // boundary: trust grants reach across Celilo-managed zones, not into the
    // separate router/transit network outside this firewall.
    if (!state.externalIface) {
      const uplinkSubnet = egressNetworkSubnet(state);
      if (uplinkSubnet) {
        const protectedSubnets = new Set([
          ...(state.frontedSubnets ?? []),
          ...tiers.map((tier) => tier.subnet),
        ]);
        for (const subnet of protectedSubnets) {
          if (subnet !== uplinkSubnet) {
            forwardLines.push(`-A FORWARD -s ${subnet} -d ${uplinkSubnet} -j DROP`);
          }
        }
      }
    }

    forwardLines.push(`-A FORWARD -o ${egressIface} -j ACCEPT`);

    // …and the translation that makes the replies routable. PERMISSION AND
    // TRANSLATION ARE EMITTED TOGETHER OR NEITHER — a FORWARD that lets a zone
    // out without a matching POSTROUTING sends packets with un-SNAT'd private
    // sources to a router that has no route home. They leave and are never
    // answered; every zone loses internet while the ruleset looks fine.
    if (state.externalIface) {
      // Leaf: this firewall owns the external edge, so blanket-MASQUERADE the
      // WAN. Never inter-zone (that traffic exits a zone interface, not this
      // one) — matches ensureEgressNat.
      natLines.push(`-A POSTROUTING -o ${state.externalIface.name} -j MASQUERADE`);
    } else {
      // Downstream: no external edge. Scoped `-s <subnet>` rather than a blanket
      // rule on the uplink, so traffic between LAN hosts crossing this firewall
      // keeps its source (D1). Inter-zone traffic exits a ZONE interface, not
      // this one, so it stays untranslated and the dmz resolver still sees each
      // client's real zone (ISS-0156). A network missing from the set gets no
      // translation and no silent hole — `checkRenderedSet` reports it.
      for (const subnet of subnetsNeedingTranslation(state)) {
        natLines.push(`-A POSTROUTING -s ${subnet} -o ${egressIface} -j MASQUERADE`);
      }
    }
  }

  // Control plane + admin: the trusted internal LAN reaches every segmented zone.
  // celilo's management box (in internal) SSHes to every deployed box to run
  // hooks/converges/Ansible — without this, default-DROP blocks celilo's own
  // fleet management (the caddy-on_install Caddyfile converge fails to reach the
  // dmz box). Also gives LAN admins access to services.
  // Deduped: the same subnet can arrive from more than one source (derived
  // control plane, a module registration, an operator override) and must render
  // once. `new Set` preserves insertion order, so a single-source input renders
  // byte-identically to before.
  for (const src of new Set(state.trustedSubnets ?? [])) {
    for (const tier of tiers) {
      forwardLines.push(`-A FORWARD -s ${src} -d ${tier.subnet} -j ACCEPT`);
    }
    // ...and the control plane itself, which is not a tier. Skipped when the
    // source IS the control plane (a subnet reaching itself is not forwarded).
    if (state.controlPlaneSubnet && state.controlPlaneSubnet !== src) {
      forwardLines.push(`-A FORWARD -s ${src} -d ${state.controlPlaneSubnet} -j ACCEPT`);
    }
  }

  // Data-plane zone-tier matrix: each segmented tier initiates to the next-more-
  // protected one (adjacent pairs). caddy(dmz)→backend(app), app→database(secure).
  // A missing subnet just omits that pair (fail-closed).
  for (let i = 0; i < tiers.length - 1; i++) {
    forwardLines.push(`-A FORWARD -s ${tiers[i].subnet} -d ${tiers[i + 1].subnet} -j ACCEPT`);
  }

  // Deduped on the RULE tuple, not the row. Ownership is a set (design D5a), so
  // two consumers wanting the same forward are two rows with different
  // `registeredBy` — and they describe one DNAT rule, not two. Without this the
  // rendered ruleset would carry a duplicate the moment a second module claimed
  // an existing forward.
  const renderedForwards = new Set<string>();
  for (const fw of forwards) {
    const ruleKey = `${fw.protocol}|${fw.port}|${fw.internalIp}|${fw.ingressIp ?? ''}`;
    if (renderedForwards.has(ruleKey)) continue;
    renderedForwards.add(ruleKey);
    natLines.push(...dnatLinesFor(fw, state));
    // Per-service allow: external → the exposed backend (post-DNAT dest).
    forwardLines.push(
      buildForwardArgs({ protocol: fw.protocol, port: fw.port, destIp: fw.internalIp }),
    );
  }

  // Per-interface isolation for anything celilo could not account for (D6).
  // Persistent by construction: writing `rules.v4` IS the reboot-persistence, so
  // after a reboot the link returns and these still isolate it — fail-safe.
  const disabledLines: string[] = [];
  for (const iface of new Set(state.disabledIfaces ?? [])) {
    disabledLines.push(`-A INPUT -i ${iface} -j DROP`);
    disabledLines.push(`-A FORWARD -i ${iface} -j DROP`);
    disabledLines.push(`-A FORWARD -o ${iface} -j DROP`);
  }

  // A declared data-plane leg is understood, so it must remain available for
  // forwarding, but it is not a management path. Deny SSH to the firewall host
  // by ingress interface rather than source subnet: a source match could be
  // bypassed by spoofing a management address on the untrusted physical leg.
  const hostSshLines = [...new Set(state.sshRestrictedIfaces ?? [])]
    .filter((iface) => !(state.disabledIfaces ?? []).includes(iface))
    .map((iface) => `-A INPUT -i ${iface} -p tcp --dport 22 -j DROP`);

  return [
    '# Managed by celilo — rendered from the port-forward registry. DO NOT EDIT BY HAND:',
    '# the next converge (exposeService / on_consumer_removed) overwrites this file.',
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
    // Isolation FIRST: an alien interface must not be reachable via a rule
    // rendered further down for a zone it happens to share an address family
    // with. iptables is first-match, so these precede everything.
    ...disabledLines,
    ...hostSshLines,
    ...forwardLines,
    'COMMIT',
    '',
  ].join('\n');
}
