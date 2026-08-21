/**
 * iptables Firewall Capability Functions (converge model — openspec/changes/unified-management-no-ssh/proposal.md)
 *
 * exposeService DECLARES a consumer's forwards into the shared-core port-forward
 * registry (the injected `PortForwardStore`), then CONVERGES: render the COMPLETE
 * ruleset for this firewall from the registry and apply it atomically via
 * `iptables-restore < /etc/iptables/rules.v4` (through the applyRenderedConfig
 * primitive — validate with `--test`, roll back on failure, and writing rules.v4
 * IS the reboot-persistence).
 *
 * This replaces the old per-rule `iptables -A` (non-idempotent, guarded by
 * check-then-add) and the `unexposeService` "try both rule shapes and swallow
 * errors" deletion — removal is now just absence from the rendered set. The box
 * is no longer the source of truth (`iptables -L`); the registry is.
 *
 * WITHDRAWAL IS THIS MODULE'S JOB, not its consumers' (openspec/changes/
 * consumer-removal-cleanup, D11). A consumer narrows its own declaration to give
 * a port back; a consumer leaving entirely is handled by `withdrawConsumer`,
 * which the `on_consumer_removed` hook calls.
 *
 * All remote work goes through the remote-ops primitives (no hand-built SSH):
 * applyRenderedConfig for the ruleset and managed-address reconciler,
 * runAppCommand for interface reads and immediate runtime assignments.
 */

import { execFileSync } from 'node:child_process';
import {
  type PortForward,
  type PortForwardStore,
  type PortOrRange,
  type Protocol,
  type RegisterTrustedSourceRequest,
  type TrustedSource,
  type TrustedSourceStore,
  applyRenderedConfig,
  classifyInterfaces,
  execRunner,
  runAppCommand,
  subnetContains,
} from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import {
  assessInterfaces,
  blockingInterfaceFindings,
  formatInterfaceRefusal,
  parseInterfaceTable,
} from './interface-checks';
import {
  flattenPorts,
  parseDefaultRouteIface,
  parseExternalInterface,
  parseInterfaceAddress,
  parseInterfaceFromAddrShow,
} from './iptables-rules';
import { type ManagedAddress, persistManagedAddresses } from './managed-addresses';
import {
  type RenderFinding,
  blockingFindings,
  checkRenderedSet,
  formatConvergeRefusal,
} from './ruleset-checks';
import {
  type RulesetDiff,
  diffRuleset,
  driftAgainstLive,
  parseSnapshot,
  snapshotCommand,
} from './ruleset-diff';
import { type FirewallRenderState, renderRuleset } from './ruleset-renderer';
import { parseUpstreamAccessRules, validateUpstreamAccessPolicy } from './upstream-access';

export interface FirewallConfig {
  firewallIp: string;
  natIp: string;
  dryRun?: boolean;
  /** Declared zone carrying this downstream firewall's default route. */
  upstreamZone?: string;
  /**
   * Ordered segmented tiers (most-exposed first, e.g. [dmz, app, secure]) for the
   * default-DROP zone matrix. Injected by the capability-loader from
   * network.<zone>.subnet system config. Empty → no inter-tier allows rendered.
   */
  zoneTiers?: { name: string; subnet: string }[];
  /**
   * Trusted source subnets that may reach every segmented tier. Injected by the
   * capability-loader as the COMPOSED set at load time: celilo's derived control
   * plane, plus any module registrations and operator override. Sources
   * registered later in the same hook run are unioned in at converge time from
   * the injected `TrustedSourceStore`.
   */
  trustedSubnets?: string[];
  /**
   * celilo's control-plane network, as a DESTINATION for trusted sources — a
   * VPN registered as trusted must be able to reach celilo-mgr, which is not a
   * data-plane tier. Never rendered for a source that IS the control plane.
   */
  controlPlaneSubnet?: string;
  /**
   * Every downstream declared zone subnet, from `network.<zone>.subnet` across
   * celilo's whole zone list. Declaring a downstream zone is enough to have it
   * translated; no module registration required. Excludes the configured
   * upstream transit zone and `external`, neither of which lives behind this
   * firewall.
   */
  frontedSubnets?: string[];
  /**
   * Every zone with a declared subnet, WITH its name — the input to interface
   * classification. Injected by the capability-loader. Excludes `external`,
   * which is a residual decided by routability rather than containment.
   */
  declaredZones?: { zone: string; subnet: string }[];
  /**
   * The recorded interface baseline (D12) — the interface NAMES from the last
   * converge where celilo understood every one of them.
   *
   * Absent means this firewall is being ONBOARDED: an interface celilo cannot
   * attribute refuses the converge rather than being disabled. Present means the
   * operator brought the box to a fully-understood state, so anything NEW that
   * matches no declaration is isolated.
   */
  interfaceBaseline?: string[];
  /**
   * Celilo-managed, last-known interface-to-zone assignments. Unlike the live
   * address table, this survives a static interface losing carrier, so a
   * security rule does not disappear merely because its cable is unplugged.
   * Live classifications always replace stale entries for interfaces we can
   * currently observe.
   */
  interfaceZoneMap?: string;
  /**
   * The operator's designated external edge, from the firewall's existing
   * `zone.external.ip` config. Only consulted when the box holds MORE THAN ONE
   * publicly routable interface; with exactly one there is nothing to designate.
   */
  designatedExternalIp?: string;
  /**
   * Apply a ruleset the safety checks would otherwise refuse, recording what it
   * removed (D4). An operator policy choice, not an internal control flag:
   * decommissioning a service or clearing manual cruft is a legitimate reason to
   * remove rules celilo never authored. Default (absent) refuses, because a
   * blocked deploy is far cheaper than an applied ruleset that takes the fleet
   * offline — the failure is loud, immediate, and leaves the working ruleset in
   * place.
   */
  force?: boolean;
  /** Tuple-scoped exceptions from known downstream networks into the upstream transit network. */
  upstreamAccessRules?: unknown;
}

export interface ExposeServiceOpts {
  internalIp: string;
  ports: PortOrRange[];
  protocol?: Protocol;
  description: string;
  /** Optional dedicated INTERNAL ingress IP (ISS-0156) — internal-only DNAT, no public exposure. */
  ingressIp?: string;
}

export interface ExposeServiceResult {
  externalIp: string;
  natIp: string;
}

interface ExposedService {
  externalPort: number;
  internalIp: string;
  internalPort: number;
  protocol: string;
  description: string;
}

interface UpstreamFirewall {
  exposeService(opts: ExposeServiceOpts): Promise<ExposeServiceResult>;
}

const RULES_PATH = '/etc/iptables/rules.v4';

/** Per-command SSH timeout — 30s: under e2e builder load the handshake + command can exceed 10s. */
const FIREWALL_SSH_TIMEOUT_MS = 30_000;

function makeLog(logger?: HookLogger): (msg: string) => void {
  if (logger) return (msg) => logger.info(`[iptables] ${msg}`);
  return (msg) => process.stderr.write(`[iptables] ${msg}\n`);
}

/**
 * The firewall's global interface table. Read ONCE per converge and reused for
 * both render inputs derived from it — the external edge and the egress
 * interface's own address.
 */
function readInterfaceTable(run: Runner, firewallIp: string): string | null {
  // escape-hatch: reads the firewall's interface table; a render input, no
  // capability covers it, read-only.
  const r = runAppCommand({ ipv4_address: firewallIp }, 'ip -o addr show scope global', run, {
    timeoutMs: FIREWALL_SSH_TIMEOUT_MS,
  });
  return r.ok ? r.stdout : null;
}

/** The detected external interface, or null (upstream-delegation topology). */
function detectExternalInterface(
  run: Runner,
  firewallIp: string,
): { name: string; ip: string } | null {
  const table = readInterfaceTable(run, firewallIp);
  return table === null ? null : parseExternalInterface(table);
}

/** The egress (internet-bound) interface — the default route's device. */
function detectEgressIface(run: Runner, firewallIp: string): string | null {
  // escape-hatch: reads the routing table to find where internet-bound traffic
  // exits (leaf: external iface; downstream: uplink to the upstream firewall) — a
  // render input for the default-DROP egress allow, read-only.
  const r = runAppCommand({ ipv4_address: firewallIp }, 'ip route show default', run, {
    timeoutMs: FIREWALL_SSH_TIMEOUT_MS,
  });
  if (!r.ok) return null;
  return parseDefaultRouteIface(r.stdout);
}

/**
 * Assign an IP (/32) immediately and return its resolved physical leg. The
 * complete returned set is also rendered into a boot-time reconciler by the
 * caller, so rules.v4 and the addresses those rules target survive together.
 */
function ensureIpAssigned(
  run: Runner,
  firewallIp: string,
  ip: string,
  label: string,
  log: (m: string) => void,
  preferredIface?: string,
): ManagedAddress | null {
  if (!ip) return null;
  const target = { ipv4_address: firewallIp };
  let iface = preferredIface;
  if (!iface) {
    // Backward-compatible fallback for configurations recorded before an
    // interface-zone map existed: find the interface carrying firewallIp.
    // escape-hatch: interface-address management (`ip addr`) has no capability
    // and isn't desired-state (a runtime address on the firewall's own NIC).
    const ifaceResult = runAppCommand(target, `ip -o addr show to ${firewallIp}/32`, run, {
      timeoutMs: FIREWALL_SSH_TIMEOUT_MS,
    });
    if (!ifaceResult.ok) {
      log(`Warning: could not ensure ${label} ${ip}: ${ifaceResult.stderr || ifaceResult.stdout}`);
      return null;
    }
    iface = parseInterfaceFromAddrShow(ifaceResult.stdout) ?? undefined;
    if (!iface) {
      log(`Warning: could not find interface for ${firewallIp}`);
      return null;
    }
  }
  // escape-hatch: `ip addr add` — see above.
  const addResult = runAppCommand(target, `ip addr add ${ip}/32 dev ${iface}`, run, {
    timeoutMs: FIREWALL_SSH_TIMEOUT_MS,
  });
  if (addResult.ok) log(`${label} ${ip} added to ${iface}`);
  else log(`${label} ${ip} already on ${iface}`);
  return { ip, iface };
}

function reportFindings(findings: RenderFinding[], log: (m: string) => void): void {
  for (const finding of findings) {
    log(
      `${finding.severity === 'error' ? 'PROBLEM' : 'Warning'} [${finding.code}]: ${finding.message}`,
    );
  }
}

/**
 * Read what the box currently holds — the persisted `rules.v4`, the retained
 * previous render, and the live kernel table — in one round trip, and diff the
 * rendered set against it.
 *
 * Returns null when the read fails: an unreachable firewall is the apply's
 * problem to report (it will fail with the real SSH error), not something to
 * disguise as a safety refusal.
 */
function diffAgainstBox(
  run: Runner,
  firewallIp: string,
  rendered: string,
  log: (m: string) => void,
): RulesetDiff | null {
  // escape-hatch: reads the firewall's own ruleset files + live table as diff
  // inputs. Read-only, no capability covers it.
  const r = runAppCommand({ ipv4_address: firewallIp }, snapshotCommand(RULES_PATH), run, {
    timeoutMs: FIREWALL_SSH_TIMEOUT_MS,
  });
  if (!r.ok) {
    log(
      `Warning: could not read the current ruleset for the pre-apply diff: ${r.stderr || r.stdout}`,
    );
    return null;
  }
  const snapshot = parseSnapshot(r.stdout);

  // Drift is reported, never decided on (D6): the block/apply decision stays
  // single-sourced on the persisted set.
  const drift = driftAgainstLive(snapshot.persisted, snapshot.live);
  if (drift.length > 0) {
    log(
      `Warning: ${drift.length} live rule(s) are absent from ${RULES_PATH} and would not survive ` +
        `a reboot either — celilo does not guard state it never wrote. First: ${drift[0]}`,
    );
  }

  return diffRuleset({ rendered, persisted: snapshot.persisted, previous: snapshot.previous });
}

/**
 * Converge the firewall: assign the ingress addresses, render the COMPLETE
 * ruleset from the desired forward set, check that the render did not lose a
 * property the fleet depends on, diff it against what the box already holds,
 * and only then apply it atomically via `iptables-restore` (validate `--test`
 * first; roll back on failure). Writing rules.v4 is the reboot-persistence.
 * This is the ONE writer of the firewall's iptables state.
 *
 * The checks and the diff are NOT redundant with `iptables-restore --test`,
 * which validates syntax: the ruleset that took the fleet offline was
 * syntactically perfect and semantically catastrophic.
 *
 * THROWS instead of applying when a check fails or the apply would remove a
 * rule no registry change explains — `converge()` no longer applies
 * unconditionally (BREAKING). `config.force` overrides, on the record.
 */
/**
 * Side effects the converge performs OUTSIDE the firewall host — writing the
 * baseline back to module config, and announcing a disable.
 *
 * Injected rather than imported so the converge stays unit-testable without a
 * celilo CLI on PATH, and so a test can assert that onboarding records nothing.
 */
export interface ConvergeHooks {
  /** Persist the interface baseline into the firewall module's config (D12). */
  recordBaseline?: (interfaceNames: string[]) => void;
  /** Persist the learned interface-to-zone map after a clean converge. */
  recordInterfaceZoneMap?: (mapping: string) => void;
  /**
   * Announce that an interface was isolated. An unattended converge acting on
   * its own must be visible after the fact rather than discovered.
   */
  emitInterfaceDisabled?: (event: { firewallIp: string; iface: string; ip: string }) => void;
}

const SAFE_INTERFACE_NAME = /^[A-Za-z0-9_.:@-]+$/;
const SAFE_ZONE_NAME = /^[a-z0-9-]+$/;

/** Parse the Celilo-managed `interface=zone` map defensively; malformed entries are ignored. */
export function parseInterfaceZoneMap(raw: string | undefined): Map<string, string> {
  if (!raw) return new Map();
  return new Map(
    raw
      .split(',')
      .map((entry) => entry.trim().split('='))
      .filter(
        (entry): entry is [string, string] =>
          entry.length === 2 && SAFE_INTERFACE_NAME.test(entry[0]) && SAFE_ZONE_NAME.test(entry[1]),
      )
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** Stable serialization avoids spurious config writes and makes diffs legible. */
export function serializeInterfaceZoneMap(mapping: ReadonlyMap<string, string>): string {
  return [...mapping]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([iface, zone]) => `${iface}=${zone}`)
    .join(',');
}

/** Resolve a Celilo-managed IP to the physical leg declared for its zone. */
export function interfaceForManagedIp(
  ip: string,
  declaredZones: FirewallConfig['declaredZones'],
  interfaceZoneMap: string | undefined,
): string | undefined {
  const zone = (declaredZones ?? []).find(({ subnet }) => subnetContains(subnet, ip))?.zone;
  if (!zone) return undefined;
  return [...parseInterfaceZoneMap(interfaceZoneMap)].find(
    ([, mappedZone]) => mappedZone === zone,
  )?.[0];
}

export function converge(
  run: Runner,
  config: FirewallConfig,
  forwards: PortForward[],
  log: (m: string) => void,
  hooks: ConvergeHooks = {},
): void {
  const { recordBaseline, recordInterfaceZoneMap, emitInterfaceDisabled } = hooks;
  // Assign the shared natIp + every dedicated ingress IP to the firewall's NIC so
  // the DNAT'd addresses are reachable (ISS-0098 / ISS-0156), then render that
  // complete set into a systemd boot-time reconciler. The runtime add preserves
  // the established no-gap behaviour; the reconciler supplies reboot persistence
  // and removes aliases that disappear from the port-forward registry.
  // A dry run must remain read-only: adding an address can change routing and
  // service reachability even when the ruleset itself is never applied.
  const managedAddresses: ManagedAddress[] = [];
  let managedAddressResolutionComplete = true;
  if (!config.dryRun) {
    const natAddress = ensureIpAssigned(
      run,
      config.firewallIp,
      config.natIp,
      'NAT IP',
      log,
      interfaceForManagedIp(config.natIp, config.declaredZones, config.interfaceZoneMap),
    );
    if (natAddress) managedAddresses.push(natAddress);
    else if (config.natIp) managedAddressResolutionComplete = false;
    for (const ingressIp of new Set(
      forwards.map((f) => f.ingressIp).filter((ip): ip is string => !!ip),
    )) {
      const ingressAddress = ensureIpAssigned(
        run,
        config.firewallIp,
        ingressIp,
        'ingress IP',
        log,
        interfaceForManagedIp(ingressIp, config.declaredZones, config.interfaceZoneMap),
      );
      if (ingressAddress) managedAddresses.push(ingressAddress);
      else managedAddressResolutionComplete = false;
    }
  }

  const interfaceTable = readInterfaceTable(run, config.firewallIp);
  const externalIface = interfaceTable === null ? null : parseExternalInterface(interfaceTable);
  const egressIface = detectEgressIface(run, config.firewallIp) ?? externalIface?.name;

  // Before rendering anything: can celilo account for this box's interfaces?
  //
  // A ruleset can be perfect and still be the wrong ruleset for a firewall
  // holding an interface nobody declared. These findings all block, and all for
  // the same reason — celilo cannot say what the interface is FOR, so anything
  // it renders is a guess. Refusing leaves the working ruleset in place, which
  // is strictly safer than acting on one.
  //
  // Skipped when the interface table could not be read: an absent measurement is
  // not evidence of a problem.
  const assessment =
    interfaceTable === null
      ? null
      : assessInterfaces({
          interfaceTable,
          declaredZones: config.declaredZones ?? [],
          designatedExternalIp: config.designatedExternalIp,
          defaultRouteInterface: egressIface ?? null,
          upstreamZone: config.upstreamZone,
          baseline: config.interfaceBaseline ?? null,
        });

  if (assessment) {
    const blockingInterface = blockingInterfaceFindings(assessment.findings);
    if (blockingInterface.length > 0) {
      const refusal = formatInterfaceRefusal(config.firewallIp, blockingInterface);
      if (config.dryRun) {
        log(`[DRY RUN] ${refusal}`);
      } else if (config.force) {
        log(`force: applying anyway.\n${refusal}`);
      } else {
        // Nothing has touched the box at this point, and nothing will. That is
        // the whole of the onboarding contract: celilo does not act on a device
        // it does not understand.
        throw new Error(refusal);
      }
    }
    for (const iface of assessment.toDisable) {
      log(
        `Interface ${iface.name} (${iface.ip}) appeared after this firewall's baseline and matches no declaration — isolating it.`,
      );
    }
  }
  // The egress interface's OWN address, from the table just read. Which network
  // the firewall egresses through is then a containment question, not a
  // configured claim that could disagree with the routing table.
  const egressIp =
    interfaceTable && egressIface
      ? (parseInterfaceAddress(interfaceTable, egressIface) ?? undefined)
      : undefined;
  const upstreamSubnet = (config.declaredZones ?? []).find(
    ({ zone }) => zone === (config.upstreamZone ?? 'internal'),
  )?.subnet;
  const upstreamAccessRules = parseUpstreamAccessRules(config.upstreamAccessRules);
  validateUpstreamAccessPolicy(upstreamAccessRules, upstreamSubnet, [
    ...new Set([
      ...(config.frontedSubnets ?? []),
      ...(config.zoneTiers ?? []).map((tier) => tier.subnet),
      ...(config.trustedSubnets ?? []),
      ...(config.controlPlaneSubnet ? [config.controlPlaneSubnet] : []),
    ]),
  ]);
  // Zone classification already tells us which physical leg carries each
  // declared network. The ordered tier list is celilo's definition of the
  // segmented data plane; internal and secure-mgmt are intentionally absent.
  // Restrict host SSH on those data-plane legs only, without pinning Linux
  // interface names or teaching this module a second zone taxonomy.
  const dataPlaneZones = new Set((config.zoneTiers ?? []).map((tier) => tier.name));
  const learnedInterfaceZones = parseInterfaceZoneMap(config.interfaceZoneMap);
  if (interfaceTable !== null) {
    for (const iface of classifyInterfaces(
      parseInterfaceTable(interfaceTable),
      config.declaredZones ?? [],
    )) {
      // A live observation is authoritative. Delete first so a leg repurposed
      // from dmz to secure-mgmt (or external) cannot inherit its old policy.
      learnedInterfaceZones.delete(iface.name);
      if (iface.role === 'zone' && iface.zone) learnedInterfaceZones.set(iface.name, iface.zone);
    }
  }
  const sshRestrictedIfaces = [...learnedInterfaceZones]
    .filter(([, zone]) => dataPlaneZones.has(zone))
    .map(([iface]) => iface)
    .sort();
  const state: FirewallRenderState = {
    natIp: config.natIp,
    externalIface,
    egressIface,
    zoneTiers: config.zoneTiers,
    trustedSubnets: config.trustedSubnets,
    controlPlaneSubnet: config.controlPlaneSubnet,
    egressIp,
    upstreamSubnet,
    frontedSubnets: config.frontedSubnets,
    upstreamAccessRules,
    disabledIfaces: assessment?.toDisable.map((i) => i.name) ?? [],
    sshRestrictedIfaces,
  };
  const ruleset = renderRuleset(forwards, state);
  const findings = checkRenderedSet(ruleset, state);

  if (config.dryRun) {
    log(`[DRY RUN] Would apply ${forwards.length} forward(s) via iptables-restore:\n${ruleset}`);
    // A preview that says "this would strand the control plane" beats one the
    // operator has to read the rules to interpret (D5).
    reportFindings(findings, log);
    return;
  }

  const diff = diffAgainstBox(run, config.firewallIp, ruleset, log);
  if (diff?.bootstrap) {
    // First converge after this change landed: nothing to attribute against, so
    // every live rule would read as unattributable. Adopt the current set as the
    // baseline instead of demanding an override on the first run — the apply
    // retains it as `.celilo-prev`, and the next converge diffs for real.
    log(`No retained previous render — adopting the current ${RULES_PATH} as the diff baseline.`);
  }

  const blocking = blockingFindings(findings);
  const unattributable = diff?.unattributable ?? [];
  if (blocking.length > 0 || unattributable.length > 0) {
    const refusal = formatConvergeRefusal(config.firewallIp, blocking, unattributable);
    if (!config.force) throw new Error(refusal);
    log(`force: applying anyway.\n${refusal}`);
  }

  const result = applyRenderedConfig({
    target: { ipv4_address: config.firewallIp },
    path: RULES_PATH,
    content: ruleset,
    validate: `iptables-restore --test < ${RULES_PATH}`,
    apply: `iptables-restore < ${RULES_PATH}`,
    runner: run,
    timeoutMs: FIREWALL_SSH_TIMEOUT_MS,
  });
  if (!result.ok) {
    throw new Error(`firewall converge failed: ${result.stderr || result.stdout || 'unknown'}`);
  }
  log(`Converged ${forwards.length} port-forward(s) via iptables-restore`);

  // Persist aliases only after the matching ruleset has passed every safety
  // check and applied successfully. Removing a stale alias before a refused or
  // rolled-back ruleset could strand a still-live DNAT rule. An empty complete
  // set is meaningful: it withdraws aliases retained from an earlier render.
  if (managedAddressResolutionComplete) {
    persistManagedAddresses(run, config.firewallIp, managedAddresses);
    log(`Persisted ${managedAddresses.length} managed ingress address(es) for boot reconciliation`);
  } else {
    log('Warning: skipped managed-address persistence because an interface could not be resolved');
  }

  // ORDER IS LOAD-BEARING: rules first, link second, and only now (D6).
  //
  // Bringing the link down first opens a window with neither protection nor
  // connectivity, and leaves a link down after a ruleset that failed validation
  // and rolled back. `applyRenderedConfig` has reported success above, so the
  // DROP rules are in place and persisted before the address leaves the segment.
  //
  // Link state is runtime state and is NOT reboot-persistent. After a reboot the
  // link returns and the persisted DROP rules still isolate it — fail-safe
  // rather than fail-open. Owning the box's network configuration is a far
  // larger surface than this change should take.
  for (const iface of assessment?.toDisable ?? []) {
    // escape-hatch: interface link state is runtime state with no primitive and
    // no desired-state home. `applyRenderedConfig` owns the ruleset (applied and
    // persisted above) — link up/down is deliberately NOT reboot-persistent, and
    // making it so would mean owning the box's network configuration.
    const down = runAppCommand(
      { ipv4_address: config.firewallIp },
      `ip link set ${iface.name} down`,
      run,
      { timeoutMs: FIREWALL_SSH_TIMEOUT_MS },
    );
    if (down.ok) {
      log(`Brought ${iface.name} (${iface.ip}) down.`);
      emitInterfaceDisabled?.({ firewallIp: config.firewallIp, iface: iface.name, ip: iface.ip });
    } else {
      // The rules are already applied, so the segment is isolated either way.
      // Report rather than throw: failing here would roll nothing back and would
      // turn a partially-completed isolation into a failed converge.
      log(
        `Warning: ${iface.name} is isolated by the ruleset but could not be brought down: ${down.stderr || down.stdout}`,
      );
    }
  }

  // Record the baseline once celilo understands every interface (D12).
  //
  // Only on a clean assessment, which is what makes the baseline trustworthy: it
  // can only ever describe a state an operator brought about deliberately,
  // because onboarding refuses until nothing is alien. An attacker's interface
  // cannot be captured into it.
  // Record only when the set has actually CHANGED.
  //
  // `config.interfaceBaseline` is a snapshot taken when the capability was
  // built, so a second converge in the same hook run still sees the pre-write
  // value. Guarding on "no baseline yet" therefore re-recorded on every
  // converge — three identical writes in one deploy on a real box, which is
  // noise that also hides whether the box was already signed off. Comparing the
  // VALUE is idempotent regardless of how stale the snapshot is.
  const recordedBaseline = [...(config.interfaceBaseline ?? [])].sort();
  const baselineChanged =
    assessment?.clean === true &&
    (recordedBaseline.length !== assessment.interfaceNames.length ||
      recordedBaseline.some((name, i) => name !== assessment.interfaceNames[i]));
  if (baselineChanged && assessment) {
    recordBaseline?.(assessment.interfaceNames);
    log(
      `Recorded the interface baseline for ${config.firewallIp}: ${assessment.interfaceNames.join(', ')}. A NEW interface that matches no declaration will be isolated from now on.`,
    );
  }
  // A static interface can vanish from `ip addr` when carrier drops. Preserve
  // its last clean classification so subsequent converges keep its INPUT rules.
  // Current observations above replace stale entries before this value is
  // compared, so an intentional repurpose converges to the new zone.
  const recordedInterfaceZoneMap = serializeInterfaceZoneMap(
    parseInterfaceZoneMap(config.interfaceZoneMap),
  );
  const learnedInterfaceZoneMap = serializeInterfaceZoneMap(learnedInterfaceZones);
  if (assessment?.clean === true && learnedInterfaceZoneMap !== recordedInterfaceZoneMap) {
    recordInterfaceZoneMap?.(learnedInterfaceZoneMap);
    log(`Recorded interface zone assignments: ${learnedInterfaceZoneMap || '(none)'}.`);
  }
  if (diff && diff.attributable.length > 0) {
    log(
      `Removed ${diff.attributable.length} rule(s) celilo previously rendered and no longer does.`,
    );
  }
  // Never exit silently green on a set that produced findings.
  reportFindings(findings, log);
}

/**
 * Ensure egress NAT (MASQUERADE) on the firewall's external interface — the base
 * WAN posture, established independent of any exposed service (a firewall with no
 * forwards still needs internet egress). Idempotent + additive (never wipes the
 * converge'd forwards; it re-saves the live table). Kept as a narrow repair
 * primitive; normal provider deployment now applies the complete converged
 * ruleset directly.
 *
 * No-op with no external edge — NOT because an upstream translates on this
 * firewall's behalf (it doesn't; that assumption took the fleet offline) but
 * because a downstream firewall's translation is per-zone-subnet, and the zone
 * subnets are a render input this base-posture step doesn't have. The converge
 * emits it.
 */
export function ensureEgressNat(run: Runner, firewallIp: string, log: (m: string) => void): void {
  const ext = detectExternalInterface(run, firewallIp);
  if (!ext) {
    log('No external interface — zone egress NAT is rendered by the converge (skipping)');
    return;
  }
  const target = { ipv4_address: firewallIp };
  const masq = `-t nat -A POSTROUTING -o ${ext.name} -j MASQUERADE`;
  // escape-hatch: additive base-egress MASQUERADE (check-then-add so it's
  // idempotent) + persist the live table. It must never wipe the forward set.
  const cmd =
    `iptables -t nat -C POSTROUTING -o ${ext.name} -j MASQUERADE 2>/dev/null ` +
    `|| iptables ${masq}; ` +
    `mkdir -p /etc/iptables && iptables-save > ${RULES_PATH}`;
  const r = runAppCommand(target, cmd, run, { timeoutMs: FIREWALL_SSH_TIMEOUT_MS });
  if (r.ok) log(`Egress NAT (MASQUERADE) ensured on external interface ${ext.name}`);
  else log(`Warning: could not ensure egress NAT: ${r.stderr || r.stdout}`);
}

/** A live read of `network.<name>.subnet` declarations. */
export interface DeclaredNetworkReader {
  list(): Array<{ zone: string; subnet: string }>;
}

export interface CreateFirewallDeps {
  run: Runner;
  config: FirewallConfig;
  /** The shared-core desired-state store, injected by the capability-loader. */
  store: PortForwardStore;
  /**
   * The shared-core trusted-source store. Injected by the capability-loader —
   * ABSENT when the loader predates trusted-source support, in which case the
   * three optional methods are left undefined so a consumer detects the gap
   * (`supportsTrustedSources`) instead of registering into a void.
   */
  trustedSourceStore?: TrustedSourceStore;
  /**
   * A LIVE read of the networks celilo can attribute an interface to.
   *
   * `config.declaredZones` is a snapshot taken when the capability was built,
   * which is before any hook has run — so a declaration written DURING this run
   * is invisible to it. That is not a corner case: `wireguard`'s `on_install`
   * declares `network.control-plane-vpn.subnet` and then brings `wg0` up, in
   * that order and deliberately (D3, §9.1), and the converge that follows in the
   * same hook still could not see the declaration. It refused on `wg0` — and on
   * a firewall with a baseline it would have ISOLATED it, taking down the admin
   * VPN, which for a remote operator is the way back in.
   *
   * Same shape and same reason as `trustedSourceStore`: the set can change
   * within a run, so it is read at converge time rather than carried in.
   */
  declaredNetworks?: DeclaredNetworkReader;
  upstreamFirewall?: UpstreamFirewall;
  /**
   * Out-of-host side effects (baseline write, disable announcement). Injected in
   * tests; production uses `realConvergeHooks`, which shells out to celilo.
   */
  hooks?: ConvergeHooks;
  logger?: HookLogger;
}

/**
 * Create the firewall capability interface (converge model). `store` is the
 * DB-backed PortForwardStore injected by the capability-loader.
 */
/**
 * The production hooks: write the baseline into this module's own config, and
 * announce a disable on the bus.
 *
 * escape-hatch: both reach celilo itself, and no capability models "persist my
 * own module config" or "emit an event". Shelling out to the CLI is the same
 * route `wireguard` takes for `system apply-config`.
 *
 * The two differ in how they treat failure, and deliberately so.
 * `emitInterfaceDisabled` warns: the interface is already isolated in the
 * rendered ruleset, so only the announcement is missing, and failing the
 * converge would not un-isolate anything. `recordBaseline` THROWS: persisting
 * the baseline is not bookkeeping about work already done, it IS the deliverable
 * of a clean converge (D12). Without it every later converge sees an
 * un-onboarded firewall and refuses instead of isolating, so the whole
 * classification feature is inert. It was written as a warning first, and that
 * hid a live defect for the entire implementation — `interface_baseline` was not
 * a declared config key, every write failed, and every converge and every e2e
 * test stayed green over a feature that never once armed.
 */
export function realConvergeHooks(log: (m: string) => void): ConvergeHooks {
  return {
    recordBaseline(interfaceNames) {
      execFileSync(
        'celilo',
        ['module', 'config', 'set', 'iptables', 'interface_baseline', interfaceNames.join(',')],
        { stdio: 'pipe' },
      );
    },
    recordInterfaceZoneMap(mapping) {
      execFileSync(
        'celilo',
        ['module', 'config', 'set', 'iptables', 'interface_zone_map', mapping],
        { stdio: 'pipe' },
      );
    },
    emitInterfaceDisabled(event) {
      try {
        execFileSync(
          'celilo',
          ['events', 'emit', 'firewall.interface.disabled', JSON.stringify(event)],
          { stdio: 'pipe' },
        );
      } catch (err) {
        log(
          `Warning: isolated ${event.iface} but could not announce it (${err instanceof Error ? err.message : String(err)}). The action IS in the rendered ruleset; it is the notification that is missing.`,
        );
      }
    },
  };
}

export function createFirewallWithDeps(deps: CreateFirewallDeps) {
  const { run, config, store, trustedSourceStore, upstreamFirewall, logger } = deps;
  const log = makeLog(logger);
  const fwIp = config.firewallIp;

  /**
   * Converge with the trusted-source set read FRESH from the store, unioned with
   * the set the loader composed. `config.trustedSubnets` was computed when the
   * capability was built; a source registered since (the same hook run that
   * registers then converges) would otherwise not be rendered until next load.
   */
  // `config.interfaceBaseline` is a snapshot from when the capability was built,
  // so it never reflects a write made later in the same run. The guard in
  // `converge` compares the VALUE rather than "is there a baseline yet", which
  // makes the write idempotent from the next hook run onward — verified on the
  // rig: with a baseline already recorded, a converging hook writes nothing.
  // Within the ONE run that first records it, a second converge whose config
  // was read before that write records the identical value again. That is a
  // duplicate log line on initial onboarding only, and an in-process memo does
  // NOT remove it (tried; the writes are not in one module scope).
  const sessionHooks = realConvergeHooks(log);

  /**
   * Render and apply the complete ruleset from the live registry.
   *
   * `excludeConsumer` is how a departing consumer's rules disappear: the render
   * simply omits the rows that module owns, so a forward ANOTHER consumer also
   * owns is still rendered — it survives because someone still claims it, not
   * because this code remembered to check (design D3/D4). Nothing is deleted
   * here; celilo drops the rows after the hook returns.
   */
  const convergeNow = (excludeConsumer?: string): void => {
    const ownedByOther = (registeredBy: string): boolean =>
      excludeConsumer === undefined || registeredBy !== excludeConsumer;
    const registered = (trustedSourceStore?.list(fwIp) ?? [])
      .filter((s) => ownedByOther(s.registeredBy))
      .map((s) => s.subnet);
    // Both overrides exist for the same reason: the snapshot in `config` was
    // taken before any hook ran, and both sets can change during the run.
    const declaredZones = deps.declaredNetworks?.list() ?? config.declaredZones ?? [];
    converge(
      run,
      {
        ...config,
        declaredZones,
        trustedSubnets: [...(config.trustedSubnets ?? []), ...registered],
      },
      store.list(fwIp).filter((f) => ownedByOther(f.registeredBy)),
      log,
      deps.hooks ?? sessionHooks,
    );
  };

  const base = {
    /** PROVIDER-SIDE: apply declared base policy plus every registered claim. */
    async converge(): Promise<void> {
      convergeNow();
      log('Converged complete ruleset');
    },

    async exposeService(opts: ExposeServiceOpts): Promise<ExposeServiceResult> {
      if (!opts.ports || opts.ports.length === 0) {
        throw new Error(
          `exposeService called with empty ports — caller bug: ports=${JSON.stringify(opts.ports)}`,
        );
      }
      const ports = flattenPorts(opts.ports);
      if (ports.length === 0) {
        throw new Error(
          `exposeService: flattenPorts returned empty from non-empty input ${JSON.stringify(opts.ports)} — flattenPorts regression`,
        );
      }
      const protocol = opts.protocol ?? 'TCP';

      // DECLARE this consumer's complete port set for the target, then converge
      // the whole ruleset. Subtractive as well as additive (design D5b): a port
      // it forwarded here before and leaves out now stops being rendered, which
      // is what a per-port upsert could never do.
      store.replace(
        fwIp,
        {
          internalIp: opts.internalIp,
          protocol,
          ingressIp: opts.ingressIp,
          description: opts.description,
        },
        ports,
      );

      // Internal-only ingress (ISS-0156): no external exposure; report the ingress IP.
      if (opts.ingressIp) {
        convergeNow();
        return { externalIp: opts.ingressIp, natIp: opts.ingressIp };
      }

      // Determine the external IP for the return value (the ruleset's DNAT shape
      // is derived at converge time from the detected interface, not stored).
      let externalIp: string;
      if (upstreamFirewall) {
        const upstream = await upstreamFirewall.exposeService({
          internalIp: config.natIp,
          ports: opts.ports,
          protocol,
          description: opts.description,
        });
        externalIp = upstream.externalIp;
      } else {
        const ext = detectExternalInterface(run, fwIp);
        if (!ext) {
          throw new Error(
            `Firewall at ${fwIp} has no external interface and no upstream firewall was found. Deploy a firewall module that covers a connected zone.`,
          );
        }
        externalIp = ext.ip;
        log(`Direct external access on ${ext.name} (${externalIp})`);
      }

      convergeNow();
      return { externalIp, natIp: config.natIp };
    },

    /**
     * PROVIDER-SIDE (design D11). Not reachable from a consumer — the loader
     * hands this object to a consumer as `FirewallCapability`, which has no
     * such method, and to THIS module's own hooks as `firewall_registry`.
     *
     * Re-renders and applies the whole ruleset without the departing consumer's
     * rows. It is a converge, not a targeted delete: after a failure we cannot
     * claim "one rule was missed", so the framework marks this provider ERROR
     * and says its state is unknown.
     */
    async withdrawConsumer(consumer: string): Promise<void> {
      convergeNow(consumer);
      log(`Converged without '${consumer}'`);
    },

    async listExposedServices(): Promise<ExposedService[]> {
      return store.list(fwIp).map((f) => ({
        externalPort: f.port,
        internalIp: f.internalIp,
        internalPort: f.port,
        protocol: f.protocol,
        description: `DNAT ${config.natIp}:${f.port} → ${f.internalIp}:${f.port}`,
      }));
    },
  };

  // No store injected → the trusted-source methods stay UNDEFINED. This is the whole
  // point of the optional shape: a consumer's `supportsTrustedSources` check
  // returns false and it fails loudly, rather than registering into a void.
  if (!trustedSourceStore) return base;

  return {
    ...base,

    async registerTrustedSource(request: RegisterTrustedSourceRequest): Promise<void> {
      // DECLARE this consumer's complete trusted set, then converge — the
      // rendered set grows `-s <subnet> -d <tier> ACCEPT` for every tier and
      // every declared subnet. A subnet the consumer trusted before and omits
      // now loses its reach on this same call (D5b), which is what stopped a
      // changed VPN client subnet from reaching every zone forever. Survives an
      // unrelated converge because the registry, not the applied ruleset, is
      // the source of truth.
      trustedSourceStore.replace(fwIp, request);
      convergeNow();
      log(
        `Trusted sources ${request.subnets.join(', ') || '(none)'} declared (${request.description})`,
      );
    },

    async listTrustedSources(): Promise<TrustedSource[]> {
      return trustedSourceStore.list(fwIp);
    },
  };
}

/**
 * Legacy factory signature kept for the capability-loader
 * (`createFirewall(config, store, upstream, logger, trustedSourceStore)`).
 * Defaults the runner to execRunner.
 *
 * `trustedSourceStore` is LAST on purpose: an older celilo core calls this with
 * four arguments and simply gets a firewall without trusted-source support,
 * which is a detectable, loud-failing state — not a silently broken one.
 */
export function createFirewall(
  config: FirewallConfig,
  store: PortForwardStore,
  upstreamFirewall?: UpstreamFirewall,
  logger?: HookLogger,
  trustedSourceStore?: TrustedSourceStore,
  declaredNetworks?: DeclaredNetworkReader,
) {
  return createFirewallWithDeps({
    run: execRunner,
    config,
    store,
    trustedSourceStore,
    declaredNetworks,
    upstreamFirewall,
    logger,
  });
}
