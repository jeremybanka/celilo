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
 */

import { execSync } from 'node:child_process';

interface FirewallConfig {
  firewallIp: string;
  natIp: string;
  dryRun?: boolean;
}

interface ExposeServiceOpts {
  internalIp: string;
  ports: Array<number | { start: number; end: number }>;
  protocol?: 'TCP' | 'UDP';
  description: string;
}

interface ExposeServiceResult {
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

function ssh(ip: string, cmd: string, timeoutMs = 10000): string {
  return execSync(
    `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${ip} ${JSON.stringify(cmd)}`,
    { encoding: 'utf-8', timeout: timeoutMs },
  ).trim();
}

// Internal zone subnets — anything NOT matching these is considered external
const INTERNAL_SUBNETS = [
  '192.168.', // internal
  '10.0.10.', // dmz
  '10.0.20.', // app
  '10.0.30.', // secure
  '127.',     // loopback
];

/**
 * Detect if the firewall machine has an external interface (not on any internal zone).
 * Returns the interface name and IP, or null if no external interface found.
 */
function detectExternalInterface(firewallIp: string): { name: string; ip: string } | null {
  try {
    const output = ssh(firewallIp, 'ip -o addr show scope global');
    for (const line of output.split('\n')) {
      const match = line.match(/^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/);
      if (!match) continue;
      const [, iface, ip] = match;
      if (INTERNAL_SUBNETS.some((prefix) => ip.startsWith(prefix))) continue;
      return { name: iface, ip };
    }
  } catch {
    // SSH failed — no external interface detectable
  }
  return null;
}

function flattenPorts(ports: Array<number | { start: number; end: number }>): number[] {
  const result: number[] = [];
  for (const p of ports) {
    if (typeof p === 'number') {
      result.push(p);
    } else {
      for (let i = p.start; i <= p.end; i++) result.push(i);
    }
  }
  return result;
}

/**
 * Create a firewall capability interface
 *
 * @param config - Firewall config (IPs, upstream zone)
 * @param upstreamFirewall - Optional upstream firewall capability (for delegation)
 */
export function createFirewall(config: FirewallConfig, upstreamFirewall?: UpstreamFirewall) {
  return {
    async exposeService(opts: ExposeServiceOpts): Promise<ExposeServiceResult> {
      const ports = flattenPorts(opts.ports);
      const protocol = opts.protocol || 'TCP';

      // Step 1: Delegate upstream OR handle directly if we have external access
      let externalIp: string;

      if (upstreamFirewall) {
        // Delegate to upstream firewall with our NAT IP
        const upstreamResult = await upstreamFirewall.exposeService({
          internalIp: config.natIp,
          ports: opts.ports,
          protocol,
          description: opts.description,
        });
        externalIp = upstreamResult.externalIp;
      } else {
        // No upstream — check if we have direct external access
        // Detect external interface (any interface NOT on internal/dmz/app/secure subnets)
        const externalIface = detectExternalInterface(config.firewallIp);
        if (!externalIface) {
          throw new Error(
            `Firewall at ${config.firewallIp} has no external interface and no upstream firewall was found. ` +
              `Deploy a firewall module that covers a connected zone.`,
          );
        }

        externalIp = externalIface.ip;
        const log = (msg: string) => process.stderr.write(`[iptables] ${msg}\n`);
        log(`Direct external access on ${externalIface.name} (${externalIp})`);

        // Create DNAT rules on the external interface directly
        for (const port of ports) {
          const dnatRule = `-t nat -A PREROUTING -i ${externalIface.name} -d ${externalIp} -p ${protocol.toLowerCase()} --dport ${port} -j DNAT --to-destination ${opts.internalIp}:${port}`;
          const forwardRule = `-A FORWARD -d ${opts.internalIp} -p ${protocol.toLowerCase()} --dport ${port} -j ACCEPT`;

          try {
            ssh(config.firewallIp, `iptables ${dnatRule.replace('-A ', '-C ')} 2>/dev/null`);
            log(`Rule already exists: ext DNAT ${externalIp}:${port} → ${opts.internalIp}:${port}`);
          } catch {
            ssh(config.firewallIp, `iptables ${dnatRule}`);
            log(`Added ext DNAT: ${externalIp}:${port} → ${opts.internalIp}:${port}`);
          }

          try {
            ssh(config.firewallIp, `iptables ${forwardRule.replace('-A ', '-C ')} 2>/dev/null`);
          } catch {
            ssh(config.firewallIp, `iptables ${forwardRule}`);
            log(`Added FORWARD: allow ${opts.internalIp}:${port}/${protocol}`);
          }
        }

        // Persist rules
        try {
          ssh(config.firewallIp, 'iptables-save > /etc/iptables/rules.v4');
        } catch {
          log('Warning: could not persist rules (may not survive reboot)');
        }

        return { externalIp, natIp: config.natIp };
      }

      // Step 2: Ensure NAT IP is assigned to an interface on the firewall
      // The NAT IP must exist as a secondary address so the kernel accepts traffic for it
      const log = (msg: string) => process.stderr.write(`[iptables] ${msg}\n`);

      try {
        // Find which interface has the firewall's management IP
        const ifaceOutput = ssh(config.firewallIp, `ip -o addr show to ${config.firewallIp}/32`);
        const ifaceMatch = ifaceOutput.match(/^\d+:\s+(\S+)/);
        const iface = ifaceMatch?.[1];

        if (iface) {
          // Add NAT IP as secondary address (ignore error if already exists)
          try {
            ssh(config.firewallIp, `ip addr add ${config.natIp}/32 dev ${iface}`);
            log(`NAT IP ${config.natIp} added to ${iface}`);
          } catch {
            // Already exists — that's fine
            log(`NAT IP ${config.natIp} already on ${iface}`);
          }
        } else {
          log(`Warning: could not find interface for ${config.firewallIp}`);
        }
      } catch (err) {
        log(`Warning: could not ensure NAT IP: ${err instanceof Error ? err.message : String(err)}`);
      }

      // Step 3: Create local DNAT + FORWARD rules
      for (const port of ports) {
        const dnatRule =
          `-t nat -A PREROUTING -d ${config.natIp} -p ${protocol.toLowerCase()} --dport ${port} -j DNAT --to-destination ${opts.internalIp}:${port}`;
        const forwardRule =
          `-A FORWARD -d ${opts.internalIp} -p ${protocol.toLowerCase()} --dport ${port} -j ACCEPT`;

        if (config.dryRun) {
          log(`[DRY RUN] Would run on ${config.firewallIp}:`);
          log(`  iptables ${dnatRule}`);
          log(`  iptables ${forwardRule}`);
          continue;
        }

        try {
          // Check if rule already exists before adding (suppress stderr on check)
          const checkDnat = dnatRule.replace('-A ', '-C ');
          try {
            ssh(config.firewallIp, `iptables ${checkDnat} 2>/dev/null`);
            log(`Rule already exists: DNAT ${config.natIp}:${port} → ${opts.internalIp}:${port}`);
          } catch {
            ssh(config.firewallIp, `iptables ${dnatRule}`);
            log(`Added DNAT: ${config.natIp}:${port} → ${opts.internalIp}:${port}`);
          }

          const checkForward = forwardRule.replace('-A ', '-C ');
          try {
            ssh(config.firewallIp, `iptables ${checkForward} 2>/dev/null`);
          } catch {
            ssh(config.firewallIp, `iptables ${forwardRule}`);
            log(`Added FORWARD: allow ${opts.internalIp}:${port}/${protocol}`);
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          throw new Error(`Failed to create iptables rule for port ${port}: ${msg}`);
        }
      }

      // Step 3: Save rules persistently
      if (!config.dryRun) {
        try {
          ssh(config.firewallIp, 'iptables-save > /etc/iptables/rules.v4');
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
      for (const port of opts.ports) {
        try {
          ssh(
            config.firewallIp,
            `iptables -t nat -D PREROUTING -d ${config.natIp} -p tcp --dport ${port} -j DNAT --to-destination ${opts.internalIp}:${port}`,
          );
          ssh(
            config.firewallIp,
            `iptables -D FORWARD -d ${opts.internalIp} -p tcp --dport ${port} -j ACCEPT`,
          );
        } catch {
          // Rule may not exist — ignore
        }
      }

      try {
        ssh(config.firewallIp, 'iptables-save > /etc/iptables/rules.v4');
      } catch {
        // Non-fatal
      }
    },

    async listExposedServices(): Promise<ExposedService[]> {
      try {
        const natRules = ssh(config.firewallIp, 'iptables -t nat -L PREROUTING -n --line-numbers');
        const services: ExposedService[] = [];

        // Parse iptables output lines like:
        // 1    DNAT       tcp  --  0.0.0.0/0    192.168.0.253     tcp dpt:80 to:10.0.10.10:80
        for (const line of natRules.split('\n')) {
          const match = line.match(
            /DNAT\s+(\w+)\s+--\s+\S+\s+(\S+)\s+\w+\s+dpt:(\d+)\s+to:(\S+):(\d+)/,
          );
          if (match) {
            services.push({
              externalPort: Number.parseInt(match[3]),
              internalIp: match[4],
              internalPort: Number.parseInt(match[5]),
              protocol: match[1].toUpperCase(),
              description: `DNAT ${match[2]}:${match[3]} → ${match[4]}:${match[5]}`,
            });
          }
        }

        return services;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to list NAT rules: ${msg}`);
      }
    },
  };
}
