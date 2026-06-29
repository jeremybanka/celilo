/**
 * iptables Firewall Capability Functions
 *
 * Provides exposeService/unexposeService/listExposedServices.
 * Uses recursive upstream delegation when no external interface is available.
 *
 * Flow: exposeService() →
 *   1. Find upstream firewall (if no external interface)
 *   2. Delegate to upstream with NAT IP
 *   3. On success: create local DNAT + FORWARD rules
 *   4. Return external IP from upstream
 *
 * The SSH + shell pipeline is factored through an injectable `Runner`
 * so unit tests can assert on the iptables command strings without
 * actually touching a firewall.
 */

import { execRunner } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import {
  buildDnatArgs,
  buildForwardArgs,
  flattenPorts,
  parseDnatRules,
  parseExternalInterface,
  parseInterfaceFromAddrShow,
  toCheckArgs,
  toDeleteArgs,
  type PortOrRange,
  type Protocol,
} from './iptables-rules';

export interface FirewallConfig {
  firewallIp: string;
  natIp: string;
  dryRun?: boolean;
}

export interface ExposeServiceOpts {
  internalIp: string;
  ports: PortOrRange[];
  protocol?: Protocol;
  description: string;
  /**
   * Optional dedicated INTERNAL ingress IP (ISS-0156). When set, the firewall
   * assigns this address and DNATs the ports onto it → internalIp, with NO
   * external/public exposure (unlike the default natIp path, which also DNATs the
   * external interface). Used by the dns_internal resolver for an internal-only
   * `:53` ingress on an IPAM-allocated `internal`-subnet address.
   */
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

/**
 * Build the per-call log function for a firewall instance. When the
 * framework passed a HookLogger to the factory (capability-loader does
 * this since 0.1.9), route status lines through it so they flow
 * through the parent celilo's ProgressDisplay alongside the hook's own
 * output. Otherwise fall back to stderr — same behaviour as before
 * the logger was threaded through.
 */
function makeLog(logger?: HookLogger): (msg: string) => void {
  if (logger) {
    return (msg) => {
      logger.info(`[iptables] ${msg}`);
    };
  }
  return (msg) => {
    process.stderr.write(`[iptables] ${msg}\n`);
  };
}

/**
 * Canonical SSH options for reaching the firewall host. Matches celilo's own
 * SSH call sites (machine-detector, deploy-ssh): `UserKnownHostsFile=/dev/null`
 * so a recreated host's changed key never causes a non-zero exit, and
 * `LogLevel=ERROR` so the benign "Permanently added '<host>' to the list of
 * known hosts" warning isn't emitted to stderr. Without these, a first-connect
 * to the firewall could fail the health check / a command with only that
 * harmless warning (#241).
 */
export const FIREWALL_SSH_OPTS =
  '-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5';

/**
 * Per-command SSH timeout. Bumped from 10s: under e2e builder load the SSH
 * handshake + remote command can exceed 10s, surfacing as `spawnSync ...
 * ETIMEDOUT` and failing otherwise-healthy firewall ops (the flake class that
 * took out caddy port-exposure / validate_config on the builder). 30s gives
 * headroom without masking a genuinely-unreachable firewall (which fails fast
 * on connection refusal). A bump rather than a retry: the mutating `iptables
 * -A` adds are not idempotent, so a blind retry could double-add.
 */
const FIREWALL_SSH_TIMEOUT_MS = 30_000;

/** Run an arbitrary shell command on the firewall host via SSH. */
function ssh(run: Runner, ip: string, cmd: string): string {
  const result = run(`ssh ${FIREWALL_SSH_OPTS} root@${ip} ${JSON.stringify(cmd)}`, {
    timeoutMs: FIREWALL_SSH_TIMEOUT_MS,
  });
  if (!result.ok) {
    throw new Error(result.stderr || result.stdout || 'ssh failed');
  }
  return result.stdout;
}

/** Run iptables with the given argument string, returning false on non-zero exit. */
function iptablesCheck(run: Runner, firewallIp: string, args: string): boolean {
  const result = run(
    `ssh ${FIREWALL_SSH_OPTS} root@${firewallIp} ${JSON.stringify(`iptables ${args} 2>/dev/null`)}`,
    { timeoutMs: FIREWALL_SSH_TIMEOUT_MS },
  );
  return result.ok;
}

function iptables(run: Runner, firewallIp: string, args: string): void {
  const result = run(
    `ssh ${FIREWALL_SSH_OPTS} root@${firewallIp} ${JSON.stringify(`iptables ${args}`)}`,
    { timeoutMs: FIREWALL_SSH_TIMEOUT_MS },
  );
  if (!result.ok) {
    throw new Error(result.stderr || result.stdout || `iptables ${args} failed`);
  }
}

function detectExternalInterface(
  run: Runner,
  firewallIp: string,
): { name: string; ip: string } | null {
  const result = run(
    `ssh ${FIREWALL_SSH_OPTS} root@${firewallIp} ${JSON.stringify('ip -o addr show scope global')}`,
    { timeoutMs: FIREWALL_SSH_TIMEOUT_MS },
  );
  if (!result.ok) return null;
  return parseExternalInterface(result.stdout);
}

/**
 * Ensure egress NAT (source NAT for traffic leaving to the internet) is applied
 * to the firewall's EXTERNAL interface — and nowhere else (ISS-0156). A real
 * firewall MASQUERADEs only on its WAN edge; it does NOT NAT inter-zone traffic
 * (protected↔protected, or protected↔internal), which must keep its source so
 * source-based DNS views and zone ACLs work. (The e2e sim's fw-main used to fake
 * this with a blanket POSTROUTING MASQUERADE that NAT'd everything — this is the
 * production code path that replaces that.)
 *
 * No-op when the firewall has no external interface (the upstream-delegation /
 * two-layer topology, where egress NAT lives at the upstream firewall). Idempotent.
 */
export function ensureEgressNat(run: Runner, firewallIp: string, log: (m: string) => void): void {
  const ext = detectExternalInterface(run, firewallIp);
  if (!ext) {
    log('No external interface — egress NAT applies at the upstream firewall (skipping)');
    return;
  }
  const masqArgs = `-t nat -A POSTROUTING -o ${ext.name} -j MASQUERADE`;
  if (iptablesCheck(run, firewallIp, toCheckArgs(masqArgs))) {
    log(`Egress NAT already present on external interface ${ext.name}`);
  } else {
    iptables(run, firewallIp, masqArgs);
    log(`Egress NAT (MASQUERADE) added on external interface ${ext.name}`);
  }
  try {
    // mkdir first: on a fresh firewall /etc/iptables may not exist yet, and a
    // failed save would leave the egress rule non-persistent across reboot — the
    // exact reboot-wipe class ISS-0156 exists to eliminate.
    ssh(run, firewallIp, 'mkdir -p /etc/iptables && iptables-save > /etc/iptables/rules.v4');
  } catch {
    log('Warning: could not persist egress NAT rule (may not survive reboot)');
  }
}

export interface CreateFirewallDeps {
  run: Runner;
  config: FirewallConfig;
  upstreamFirewall?: UpstreamFirewall;
  /**
   * Optional HookLogger from the framework. When supplied, internal
   * iptables status lines route through it (and therefore through the
   * parent celilo's ProgressDisplay). Omitted in unit tests and from
   * older versions of the capability-loader, which lets the factory
   * fall back to stderr.
   */
  logger?: HookLogger;
}

/**
 * Legacy factory signature kept for the capability-loader in
 * `apps/celilo/src/hooks/capability-loader.ts`, which calls
 * `createFirewall(config, upstream, logger)` when building the
 * firewall chain. The `logger` argument is the third positional so
 * older capability-loader builds (which only pass two args) keep
 * working — the factory falls back to stderr in that case.
 * Tests should prefer `createFirewallWithDeps({ run, config, ... })`.
 */
export function createFirewall(
  config: FirewallConfig,
  upstreamFirewall?: UpstreamFirewall,
  logger?: HookLogger,
) {
  return createFirewallWithDeps({ run: execRunner, config, upstreamFirewall, logger });
}

/**
 * Create a firewall capability interface with an injectable runner (unit-testable).
 */
export function createFirewallWithDeps(deps: CreateFirewallDeps) {
  const { run, config, upstreamFirewall, logger } = deps;
  const log = makeLog(logger);

  // Assign an ingress IP (/32) to the firewall's own interface so it is a
  // reachable address for clients. Idempotent (`ip addr add` on an existing
  // address just errors, logged as "already on"). Generalized from the natIp-only
  // version so the dedicated DNS-ingress IP (ISS-0156) reuses it. NOTE: not
  // reboot-persistent (matches the firewall's other runtime rules, which rely on
  // iptables-save for the DNAT side).
  function ensureIpAssigned(ip: string, label: string): void {
    if (!ip) return;
    const ifaceResult = run(
      `ssh ${FIREWALL_SSH_OPTS} root@${config.firewallIp} ${JSON.stringify(
        `ip -o addr show to ${config.firewallIp}/32`,
      )}`,
      { timeoutMs: FIREWALL_SSH_TIMEOUT_MS },
    );
    if (!ifaceResult.ok) {
      log(`Warning: could not ensure ${label} ${ip}: ${ifaceResult.stderr || ifaceResult.stdout}`);
      return;
    }
    const iface = parseInterfaceFromAddrShow(ifaceResult.stdout);
    if (!iface) {
      log(`Warning: could not find interface for ${config.firewallIp}`);
      return;
    }
    const addResult = run(
      `ssh ${FIREWALL_SSH_OPTS} root@${config.firewallIp} ${JSON.stringify(
        `ip addr add ${ip}/32 dev ${iface}`,
      )}`,
      { timeoutMs: FIREWALL_SSH_TIMEOUT_MS },
    );
    if (addResult.ok) log(`${label} ${ip} added to ${iface}`);
    else log(`${label} ${ip} already on ${iface}`);
  }

  // ISS-0098: assign the natIp on the firewall's own interface so it is a
  // reachable ingress for clients in ANY zone — the address caddy registers in
  // the internal resolver per ISS-0094. Used by BOTH exposeService paths.
  function ensureNatIpAssigned(): void {
    ensureIpAssigned(config.natIp, 'NAT IP');
  }

  return {
    async exposeService(opts: ExposeServiceOpts): Promise<ExposeServiceResult> {
      // Caller has to ask for at least one port — calling
      // exposeService([]) is almost certainly a logic bug in the
      // caller (probably means the port list came from somewhere
      // upstream that returned empty). Reject loudly here rather
      // than running through the function with a no-op effect.
      if (!opts.ports || opts.ports.length === 0) {
        throw new Error(
          `exposeService called with empty ports — caller bug: ports=${JSON.stringify(opts.ports)}`,
        );
      }
      const ports = flattenPorts(opts.ports);
      // Defense in depth: flattenPorts throws on invalid input as of the
      // v2 hardening (Defect 2), so it can't return empty from
      // non-empty input today. This assert catches a regression if
      // flattenPorts ever changes — the silent-empty path is what
      // surfaced the forgejo SSH:2222 bug, where firewall.exposeService
      // claimed success but no DNAT got installed.
      if (ports.length === 0) {
        throw new Error(
          `exposeService: flattenPorts returned empty from non-empty input ${JSON.stringify(opts.ports)} — flattenPorts regression`,
        );
      }
      const protocol = opts.protocol ?? 'TCP';

      // Dedicated INTERNAL ingress (ISS-0156): assign the given IP to the
      // firewall and DNAT its ports → internalIp, with NO external/public
      // exposure (no external-interface DNAT). The DNAT carries no `-i`
      // restriction, so any zone that can route to this IP reaches the service;
      // conntrack un-DNATs on the return path (the firewall is the service's
      // gateway), so client source IPs are preserved — which is exactly what the
      // dmz-resident resolver needs to see the querying client's zone. Used by
      // the dns_internal resolver for its `:53` ingress on an IPAM-allocated
      // `internal`-subnet address. Returns early — none of the public-exposure
      // paths below apply.
      if (opts.ingressIp) {
        ensureIpAssigned(opts.ingressIp, 'ingress IP');
        for (const port of ports) {
          const dnatArgs = buildDnatArgs({
            natIp: opts.ingressIp,
            protocol,
            port,
            destIp: opts.internalIp,
          });
          const forwardArgs = buildForwardArgs({ protocol, port, destIp: opts.internalIp });
          if (config.dryRun) {
            log(`[DRY RUN] Would run on ${config.firewallIp}:`);
            log(`  iptables ${dnatArgs}`);
            log(`  iptables ${forwardArgs}`);
            continue;
          }
          if (iptablesCheck(run, config.firewallIp, toCheckArgs(dnatArgs))) {
            log(`Rule already exists: ingress DNAT ${opts.ingressIp}:${port} → ${opts.internalIp}:${port}`);
          } else {
            iptables(run, config.firewallIp, dnatArgs);
            log(`Added ingress DNAT: ${opts.ingressIp}:${port} → ${opts.internalIp}:${port}`);
          }
          if (!iptablesCheck(run, config.firewallIp, toCheckArgs(forwardArgs))) {
            iptables(run, config.firewallIp, forwardArgs);
            log(`Added FORWARD: allow ${opts.internalIp}:${port}/${protocol}`);
          }
        }
        if (!config.dryRun) {
          try {
            ssh(run, config.firewallIp, 'iptables-save > /etc/iptables/rules.v4');
          } catch {
            log('Warning: could not persist rules (may not survive reboot)');
          }
        }
        // externalIp is meaningless for an internal-only ingress; report the
        // ingress IP itself so callers have a single reachable address.
        return { externalIp: opts.ingressIp, natIp: opts.ingressIp };
      }

      let externalIp: string;

      if (upstreamFirewall) {
        const upstreamResult = await upstreamFirewall.exposeService({
          internalIp: config.natIp,
          ports: opts.ports,
          protocol,
          description: opts.description,
        });
        externalIp = upstreamResult.externalIp;
      } else {
        const externalIface = detectExternalInterface(run, config.firewallIp);
        if (!externalIface) {
          throw new Error(
            `Firewall at ${config.firewallIp} has no external interface and no upstream firewall was found. ` +
              `Deploy a firewall module that covers a connected zone.`,
          );
        }

        externalIp = externalIface.ip;
        log(`Direct external access on ${externalIface.name} (${externalIp})`);

        // ISS-0098: even with an external interface, assign the natIp locally so
        // it's a reachable ingress for clients in any zone (ISS-0094 registers it
        // in internal DNS for LAN/cross-zone clients).
        ensureNatIpAssigned();

        for (const port of ports) {
          const dnatArgs = buildDnatArgs({
            natIp: '',
            externalIface: externalIface.name,
            externalIp,
            protocol,
            port,
            destIp: opts.internalIp,
          });
          const forwardArgs = buildForwardArgs({
            protocol,
            port,
            destIp: opts.internalIp,
          });

          if (iptablesCheck(run, config.firewallIp, toCheckArgs(dnatArgs))) {
            log(`Rule already exists: ext DNAT ${externalIp}:${port} → ${opts.internalIp}:${port}`);
          } else {
            iptables(run, config.firewallIp, dnatArgs);
            log(`Added ext DNAT: ${externalIp}:${port} → ${opts.internalIp}:${port}`);
          }

          // ISS-0098: also DNAT the natIp (no `-i` interface restriction, so it
          // matches traffic from any zone). The FORWARD rule below is dest-based,
          // so it already permits the DNAT'd traffic regardless of source. No
          // SNAT needed: return traffic routes back through this firewall (the
          // service's gateway), so conntrack un-DNATs and client IPs are preserved.
          if (config.natIp) {
            const natDnatArgs = buildDnatArgs({
              natIp: config.natIp,
              protocol,
              port,
              destIp: opts.internalIp,
            });
            if (iptablesCheck(run, config.firewallIp, toCheckArgs(natDnatArgs))) {
              log(`Rule already exists: DNAT ${config.natIp}:${port} → ${opts.internalIp}:${port}`);
            } else {
              iptables(run, config.firewallIp, natDnatArgs);
              log(`Added DNAT: ${config.natIp}:${port} → ${opts.internalIp}:${port}`);
            }
          }

          if (!iptablesCheck(run, config.firewallIp, toCheckArgs(forwardArgs))) {
            iptables(run, config.firewallIp, forwardArgs);
            log(`Added FORWARD: allow ${opts.internalIp}:${port}/${protocol}`);
          }
        }

        try {
          ssh(run, config.firewallIp, 'iptables-save > /etc/iptables/rules.v4');
        } catch {
          log('Warning: could not persist rules (may not survive reboot)');
        }

        return { externalIp, natIp: config.natIp };
      }

      // Upstream delegation path: ensure NAT IP is on an interface of this host.
      ensureNatIpAssigned();

      for (const port of ports) {
        const dnatArgs = buildDnatArgs({
          natIp: config.natIp,
          protocol,
          port,
          destIp: opts.internalIp,
        });
        const forwardArgs = buildForwardArgs({ protocol, port, destIp: opts.internalIp });

        if (config.dryRun) {
          log(`[DRY RUN] Would run on ${config.firewallIp}:`);
          log(`  iptables ${dnatArgs}`);
          log(`  iptables ${forwardArgs}`);
          continue;
        }

        if (iptablesCheck(run, config.firewallIp, toCheckArgs(dnatArgs))) {
          log(`Rule already exists: DNAT ${config.natIp}:${port} → ${opts.internalIp}:${port}`);
        } else {
          iptables(run, config.firewallIp, dnatArgs);
          log(`Added DNAT: ${config.natIp}:${port} → ${opts.internalIp}:${port}`);
        }

        if (!iptablesCheck(run, config.firewallIp, toCheckArgs(forwardArgs))) {
          iptables(run, config.firewallIp, forwardArgs);
          log(`Added FORWARD: allow ${opts.internalIp}:${port}/${protocol}`);
        }
      }

      if (!config.dryRun) {
        try {
          ssh(run, config.firewallIp, 'iptables-save > /etc/iptables/rules.v4');
          log('Rules saved to /etc/iptables/rules.v4');
        } catch {
          log('Warning: could not persist rules (may not survive reboot)');
        }
      } else {
        log('[DRY RUN] Would save rules: iptables-save > /etc/iptables/rules.v4');
      }

      return { externalIp, natIp: config.natIp };
    },

    async unexposeService(opts: { internalIp: string; ports: number[] }): Promise<void> {
      // exposeService takes one of two paths depending on whether an
      // upstream firewall is wired up:
      //   - direct-external: rule keyed on (externalIface, externalIp)
      //   - upstream-delegation: rule keyed on natIp
      // The two installed rules have different match clauses, so the
      // delete must match the shape that exposeService used. We don't
      // know which path was taken without probing — so try BOTH. The
      // wrong shape silently no-ops (caught below); the right one
      // removes the rule. Was a real bug: prior code only tried the
      // upstream shape, leaving direct-external DNAT rules orphaned
      // forever after every uninstall.
      const externalIface = detectExternalInterface(run, config.firewallIp);

      for (const port of opts.ports) {
        // Direct-external shape (only meaningful if we found an
        // external iface; no harm trying anyway).
        if (externalIface) {
          const directDnatArgs = buildDnatArgs({
            natIp: '',
            externalIface: externalIface.name,
            externalIp: externalIface.ip,
            protocol: 'TCP',
            port,
            destIp: opts.internalIp,
          });
          try {
            iptables(run, config.firewallIp, toDeleteArgs(directDnatArgs));
          } catch {
            // Rule may not exist — ignore
          }
        }

        // Upstream-delegation shape.
        const upstreamDnatArgs = buildDnatArgs({
          natIp: config.natIp,
          protocol: 'TCP',
          port,
          destIp: opts.internalIp,
        });
        try {
          iptables(run, config.firewallIp, toDeleteArgs(upstreamDnatArgs));
        } catch {
          // Rule may not exist — ignore
        }

        // FORWARD rule has the same shape on both paths.
        const forwardArgs = buildForwardArgs({
          protocol: 'TCP',
          port,
          destIp: opts.internalIp,
        });
        try {
          iptables(run, config.firewallIp, toDeleteArgs(forwardArgs));
        } catch {
          // Rule may not exist — ignore
        }
      }

      try {
        ssh(run, config.firewallIp, 'iptables-save > /etc/iptables/rules.v4');
      } catch {
        // Non-fatal
      }
    },

    async listExposedServices(): Promise<ExposedService[]> {
      try {
        const natRules = ssh(
          run,
          config.firewallIp,
          'iptables -t nat -L PREROUTING -n --line-numbers',
        );
        return parseDnatRules(natRules);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to list NAT rules: ${msg}`);
      }
    },
  };
}

