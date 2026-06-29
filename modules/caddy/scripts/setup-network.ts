/**
 * Caddy Network Setup Hook (on_install)
 *
 * Runs after Caddy is deployed. Sets up:
 * 1. Port exposure via firewall capability (handles full chain to internet)
 * 2. DNS A records via dns_registrar capability — one per configured hostname
 * 3. Internal DNS records via dns_internal capability (best-effort)
 * 4. Replaces the bootstrap Caddyfile with one covering every hostname
 *
 * Migrated to HOOK_API_V2 Phase 8: defineHook with hook: 'on_install'
 * + framework-managed capability logging.
 *
 * The core logic is exposed as `caddySetupNetwork` so tests can pass in
 * mock capabilities directly.
 */

import { execSync } from 'node:child_process';
import { defineHook, shellEscape } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  DnsRegistrarCapability,
  FirewallCapability,
  HookLogger,
  RouteReadView,
  SecretCapturingHookOutput,
  WebRoute,
} from '@celilo/capabilities';
import type { CaddyConfig } from '../celilo/types';
import { reconcileCaddyfile, servedHostnames } from './reconcile';

/**
 * Build the remote shell command that probes for an ACME cert on the
 * caddy host. Caddy writes ACME-issued certs to
 * `~caddy/.local/share/caddy/certificates/<issuer>/<hostname>/<hostname>.crt`
 * — the actual filesystem location depends on the caddy user's home
 * directory, which differs between distros (Debian's apt package puts
 * it at /var/lib/caddy, recent Ubuntu builds at /home/caddy). Tilde
 * expansion (`~caddy`) lets the remote bash resolve whichever applies
 * without us hardcoding either path.
 *
 * Pure function — unit-tested separately so a regression on the path
 * shape (e.g. switching back to a hardcoded /var/lib/caddy) shows up
 * as a failing assertion rather than a silent ACME-timeout in
 * production.
 */
export function buildCertExistsCommand(hostname: string): string {
  return `ls ~caddy/.local/share/caddy/certificates/*/${hostname}/${hostname}.crt 2>/dev/null | head -1`;
}

/**
 * Check whether Caddy has obtained an ACME cert for `hostname` on the
 * remote caddy host. Returns true if at least one matching `.crt`
 * file exists.
 *
 * Defensive: SSH non-zero exit (e.g. empty glob) is treated as
 * "no cert yet" rather than a hard failure.
 */
function certExistsForHostname(caddyIp: string, hostname: string): boolean {
  try {
    const remoteCmd = buildCertExistsCommand(hostname);
    const out = execSync(
      `ssh -o StrictHostKeyChecking=no root@${caddyIp} ${shellEscape(remoteCmd)}`,
      { timeout: 5_000, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
    );
    return out.toString().trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Single seam for everything that touches the remote caddy host: shipping
 * the Caddyfile, hot-reloading it, and probing for ACME-issued certs.
 * Default implementation shells out via SSH; tests override with a stub.
 */
export interface RemoteExec {
  installCaddyfile: (host: string, caddyfile: string) => void;
  reloadCaddy: (host: string) => void;
  certExists: (host: string, hostname: string) => boolean;
  /**
   * Optional: on an ACME timeout, capture WHY a hostname's cert never issued —
   * caddy's own ACME/TLS journal (which records Pebble's reported failure mode:
   * DNS problem, connection refused, rate limit, ...) plus the host's view of
   * the name's resolution. Makes an intermittent in-suite ACME flake
   * self-diagnosing instead of a bare "ACME timed out". Optional so test stubs
   * needn't implement it.
   */
  diagnoseAcme?: (host: string, hostname: string) => string;
}

export const defaultRemoteExec: RemoteExec = {
  installCaddyfile(host, caddyfile) {
    // stdio:'pipe' captures stderr so any caddy/ssh chatter is held
    // until the process completes. On a non-zero exit, execSync throws
    // with the stderr included in the error — better diagnostics than
    // letting it dribble into the user's terminal.
    execSync(
      `ssh -o StrictHostKeyChecking=no root@${host} "cat > /etc/caddy/Caddyfile" <<'CADDYFILE_EOF'\n${caddyfile}\nCADDYFILE_EOF`,
      { timeout: 30_000, stdio: 'pipe' },
    );
  },
  reloadCaddy(host) {
    // Use `caddy reload` over SSH. (We tried `systemctl reload caddy`,
    // but with the bootstrap Caddyfile's `:2019 { bind 127.0.0.1 }`
    // block creating a SO_REUSEPORT race against the admin endpoint,
    // POSTs to /load were landing on an empty server-block listener and
    // silently no-op'ing — same bug, different layer. With that block
    // dropped from both Caddyfile.j2 and generateCaddyfile, the admin
    // endpoint owns localhost:2019 cleanly and `caddy reload` reliably
    // reaches it.)
    //
    // stdio:'pipe' suppresses caddy's own JSON log output ("using
    // config from file", "adapted config to JSON", "Caddyfile input
    // is not formatted") that would otherwise leak into the parent
    // terminal during deploy.
    execSync(
      `ssh -o StrictHostKeyChecking=no root@${host} ${shellEscape(
        'caddy reload --config /etc/caddy/Caddyfile --force',
      )}`,
      { timeout: 30_000, stdio: 'pipe' },
    );
  },
  certExists(host, hostname) {
    return certExistsForHostname(host, hostname);
  },
  diagnoseAcme(host, hostname) {
    const run = (cmd: string): string => {
      try {
        return (
          execSync(`ssh -o StrictHostKeyChecking=no root@${host} ${shellEscape(cmd)}`, {
            timeout: 10_000,
            encoding: 'utf-8',
            stdio: ['pipe', 'pipe', 'pipe'],
          })
            .toString()
            .trim() || '(empty)'
        );
      } catch (e) {
        const err = e as { stderr?: { toString(): string }; message?: string };
        return (err.stderr?.toString().trim() || err.message || 'error').slice(0, 300);
      }
    };
    // getent: does the caddy host resolve the name at all, and to what?
    // listeners: was caddy actually listening on :80/:443 at the failure? This
    //   discriminates the connection-refused (#271): caddy listening + refused =>
    //   the firewall/DNAT/network layer flickered, NOT caddy; no listener => a
    //   caddy problem.
    // journal: caddy logs Pebble's ACME failure reason (challenge/DNS/connref).
    const resolved = run(`getent hosts ${hostname}`);
    const listeners = run(
      "ss -tlnp 2>/dev/null | grep -E ':(80|443)\\b' || netstat -tlnp 2>/dev/null | grep -E ':(80|443)\\b' || echo '(no :80/:443 listener)'",
    );
    const journal = run(
      `journalctl -u caddy --no-pager | grep -iE "ACME|challenge|obtain|tls|${hostname}" | tail -25`,
    );
    return `resolves(getent): ${resolved}\ncaddy :80/:443 listeners:\n${listeners}\ncaddy journal (acme/tls):\n${journal}`;
  },
};

export interface CaddySetupNetworkDeps {
  config: CaddyConfig;
  /**
   * The full web-route table, from the injected read-only `web_routes` view
   * (ISS-0035). The Caddyfile is rendered from these REAL routes — not an empty
   * list (the ISS-0032 outage) — and the served-hostname set is derived from
   * them ∪ the route-less extras. Defaults to empty (caddy serving only extras).
   */
  routes?: WebRoute[];
  systems: DeployedSystem[];
  logger: HookLogger;
  capabilities: {
    firewall?: FirewallCapability;
    dns_registrar?: DnsRegistrarCapability;
    dns_internal?: DnsInternalCapability;
  };
  /** Seam for SSH/cert-probe side effects. Defaults to real shell-outs. */
  remoteExec?: RemoteExec;
  /**
   * Sleep used between ACME poll iterations. Defaults to 3000ms; tests
   * pass `0` to keep the wait loop fast.
   */
  pollIntervalMs?: number;
  /**
   * Total time we wait for ACME certs to land. Defaults to 90s; tests
   * pass `0` to skip the loop entirely.
   */
  acmeTimeoutMs?: number;
}

export async function caddySetupNetwork(
  deps: CaddySetupNetworkDeps,
): Promise<SecretCapturingHookOutput> {
  const {
    config,
    routes = [],
    systems,
    logger,
    capabilities,
    remoteExec = defaultRemoteExec,
    pollIntervalMs = 3_000,
    acmeTimeoutMs = 90_000,
  } = deps;

  if (!capabilities.firewall) {
    throw new Error(
      'firewall capability not available — deploy a firewall module first (e.g., greenwave or iptables)',
    );
  }

  const looseConfig = config as unknown as Record<string, unknown>;
  // caddy's OWN host IP, regardless of host kind (LXC / VPS / bare metal).
  const systemIp = systems[0]?.ipv4_address ?? '';
  if (!systemIp) {
    throw new Error('No deployed system found');
  }

  // Served hostnames = the FQDNs from registered web_routes, plus any
  // route-less extras the operator configured. web_routes is the source of
  // truth (ISS-0032); `config.hostnames` is treated as the extras set here
  // until that field is renamed to `extra_hostnames` (ISS-0035 follow-up).
  const extraHostnames = Array.isArray(config.hostnames)
    ? (config.hostnames as unknown[]).filter(
        (h): h is string => typeof h === 'string' && h.length > 0,
      )
    : [];
  const hostnames = servedHostnames(routes, extraHostnames);
  if (hostnames.length === 0) {
    throw new Error(
      'Caddy has no served hostnames — register a route via public_web, or set hostnames (extra_hostnames).',
    );
  }

  let publicIp: string;
  let natIp: string;
  try {
    const result = await capabilities.firewall.exposeService({
      internalIp: systemIp,
      ports: [80, 443],
      protocol: 'TCP',
      description: 'Caddy HTTPS reverse proxy',
    });
    publicIp = result.externalIp;
    // natIp is the firewall's internal NAT ingress — the address the shared
    // internal resolver must hand to the operator's LAN devices (see the
    // dns_internal block below). ISS-0094.
    natIp = result.natIp;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Port exposure failed: ${msg}`);
  }

  if (capabilities.dns_registrar) {
    for (const fqdn of hostnames) {
      try {
        const result = await capabilities.dns_registrar.registerHost({ fqdn, ip: publicIp });
        if (result.success) {
          logger.success(
            `DNS registered: ${fqdn} → ${result.outputs.registered_ip || publicIp}`,
          );
        } else {
          throw new Error(
            `DNS registration failed for ${fqdn}: ${result.error}\n\nRecovery: fix the issue above, then run:\n  celilo module run-hook caddy on_install`,
          );
        }
      } catch (error) {
        // Re-throw MissingProviderInputError unchanged — the framework
        // catches it to run the cross-module ensure interview. Wrapping
        // it would mask the structured fields the executor inspects.
        if (error instanceof Error && error.name === 'MissingProviderInputError') {
          throw error;
        }
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(
          `DNS registration failed for ${fqdn}: ${msg}\n\nRecovery: fix the issue above, then run:\n  celilo module run-hook caddy on_install`,
        );
      }
    }
  } else {
    logger.warn('dns_registrar capability not available — skipping DNS registration');
    logger.warn('Deploy a DNS registrar module first (e.g., namecheap)');
  }

  if (capabilities.dns_internal) {
    // The shared internal resolver hands the operator's UNMANAGED LAN devices
    // the firewall NAT ingress (`natIp`) — they reach caddy only through DNAT and
    // have no route into the 10-net zones (the ISS-0094 outage was registering
    // caddy's own host IP here).
    //
    // Managed systems INSIDE the segmented zones can't route to the natIp either;
    // they need caddy's zone-routable IP (its dmz address = systemIp). Rather than
    // each consumer pinning /etc/hosts (the superseded ISS-0095 approach, which
    // also didn't survive a cloud-init VM reboot — ISS-0156), we carry that IP as
    // `zoneRoutableValue` so the resolver materializes source-based split-horizon
    // views (v2/INTERNAL_DNS_ZONE_VIEWS.md): LAN gets natIp, in-zone gets the dmz
    // IP. Omit it on a flat network where natIp == systemIp (no view needed).
    const zoneRoutableValue = systemIp && natIp !== systemIp ? systemIp : undefined;
    for (const fqdn of hostnames) {
      try {
        await capabilities.dns_internal.registerRecord({
          host: fqdn,
          type: 'A',
          value: natIp,
          zoneRoutableValue,
        });
        const viewNote = zoneRoutableValue ? ` (in-zone view → ${zoneRoutableValue})` : '';
        logger.success(`Internal DNS registered: ${fqdn} → ${natIp}${viewNote}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.warn(`Internal DNS registration failed for ${fqdn} (non-fatal): ${msg}`);
      }
    }
  }

  // DNAT (firewall.exposeService) and DDNS (dns_registrar.registerHost) are
  // in place. Replace the minimal bootstrap Caddyfile with one that lists
  // every configured hostname. Caddy reloads via the admin API and starts
  // ACME with the public path fully wired up — no boot-time race against
  // the deploy timeout.
  const acmeEmail = String(looseConfig.acme_email ?? '');
  const acmeCa = String(looseConfig.acme_ca ?? '');
  try {
    logger.info('Reconciling Caddyfile from web_routes (post DNAT+DDNS)');
    // Render from the REAL routes (∪ extras), not an empty list — this is the
    // ISS-0032 fix: a caddy redeploy no longer clobbers registered routes to
    // placeholders. The same reconcile runs from the route-changed subscription.
    reconcileCaddyfile({
      routes,
      extraHostnames,
      email: acmeEmail,
      acmeCa: acmeCa || undefined,
      caddyIp: systemIp,
      remoteExec,
      logger,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to load Caddyfile: ${msg}\n\nDNAT and DDNS are in place but Caddy didn't accept the new config. Check /etc/caddy/Caddyfile on ${systemIp} for syntax errors.`,
    );
  }

  // Wait for ACME to finish so the next hook (or health_check) sees a
  // ready cert. Without this, register_route from a downstream module
  // returns before the cert is obtained, and the consumer's health
  // check times out trying to TLS-handshake against a cert-less site.
  // We poll Caddy's data directory for `<hostname>/<hostname>.crt`
  // files — Caddy writes these once an ACME issue completes. Budget
  // is 90s per hostname; real Let's Encrypt with a cached account
  // typically takes 5-30s, so this is comfortable headroom.
  if (acmeTimeoutMs > 0) {
    logger.info(`Waiting for ACME certs (${hostnames.length} hostname(s))`);
    const certStart = Date.now();
    const certDeadline = certStart + acmeTimeoutMs;
    const stillPending = new Set(hostnames);
    let pollIteration = 0;
    while (stillPending.size > 0 && Date.now() < certDeadline) {
      pollIteration++;
      for (const h of [...stillPending]) {
        if (remoteExec.certExists(systemIp, h)) {
          stillPending.delete(h);
          logger.success(`Cert ready: ${h}`);
        }
      }
      if (stillPending.size > 0) {
        // Heartbeat log on every poll — without this the hook's 30s
        // idle-timeout kills us before ACME has a chance to finish.
        const elapsed = Math.floor((Date.now() - certStart) / 1000);
        logger.info(
          `ACME pending after ${elapsed}s (poll ${pollIteration}): waiting on ${[...stillPending].join(', ')}`,
        );
        if (pollIntervalMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
        }
      }
    }
    if (stillPending.size > 0) {
      // The whole point of this wait is to ensure downstream consumers
      // see ready certs. Treating a timeout as a warning means caddy
      // reports VERIFIED while https://<host>/ returns a TLS internal
      // error — exactly the symptom that motivated this wait loop in
      // the first place. Fail loudly so the deploy doesn't claim
      // success it can't back up.
      //
      // Self-diagnosing: this is an intermittent in-suite flake (one hostname
      // of several stalls — e.g. auth while www succeeds). Capture caddy's
      // ACME journal + the name's resolution per pending hostname so the
      // failure pinpoints DNS-vs-challenge-vs-rate-limit without a repro.
      const diagnostics = remoteExec.diagnoseAcme
        ? [...stillPending]
            .map((h) => `--- ${h} ---\n${remoteExec.diagnoseAcme?.(systemIp, h)}`)
            .join('\n')
        : '';
      throw new Error(
        `ACME timed out after ${Math.floor(acmeTimeoutMs / 1000)}s for: ${[...stillPending].join(', ')}. ` +
          `Caddy is still retrying in the background — re-run the deploy in a few minutes once certs are obtained, ` +
          `or check caddy's journal for the ACME failure mode (rate limit, HTTP-01 challenge unreachable, etc.).` +
          (diagnostics ? `\n=== ACME diagnostics ===\n${diagnostics}` : ''),
      );
    }
  }

  return { public_ip: publicIp };
}

export default defineHook<CaddyConfig, [], ['firewall', 'dns_registrar', 'dns_internal'], 'on_install'>({
  hook: 'on_install',
  requires: [],
  optional: ['firewall', 'dns_registrar', 'dns_internal'],
  handler: async ({ config, systems, logger, capabilities }) => {
    // `web_routes` is the read-only route view the framework injects into the
    // public_web provider's own hooks (ISS-0035). Absent only if caddy isn't
    // yet registered as the provider — treat as no routes (serve extras only).
    const routeView = (capabilities as Record<string, unknown>).web_routes as
      | RouteReadView
      | undefined;
    const routes = routeView?.getAllRoutes() ?? [];
    return caddySetupNetwork({ config, routes, systems, logger, capabilities });
  },
});
