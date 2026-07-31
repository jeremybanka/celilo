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

import { defineHook, execRunner, runAppCommand, tailLog } from '@celilo/capabilities';
import type {
  DeployedSystem,
  DnsInternalCapability,
  DnsRegistrarCapability,
  FirewallCapability,
  HookLogger,
  RemoteTarget,
  RouteReadView,
  Runner,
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
 * Whether Caddy has obtained an ACME cert for `hostname` on the caddy host —
 * true if at least one matching `.crt` file exists. A non-zero exit / empty
 * glob is treated as "no cert yet".
 */
function certExists(target: RemoteTarget, hostname: string, run: Runner): boolean {
  // escape-hatch: cert-file presence is an on-box `ls` whose STDOUT (not exit
  // code) signals a hit — probe's exit-code health doesn't fit. Read-only.
  const r = runAppCommand(target, buildCertExistsCommand(hostname), run, { timeoutMs: 5_000 });
  return r.ok && r.stdout.trim().length > 0;
}

const NO_LISTENER_SENTINEL = '(no :80/:443 listener)';

interface AcmeConvergenceSignals {
  /** Caddy host can resolve the hostname to an address. */
  resolves: boolean;
  /**
   * Caddy is listening on :80/:443 — i.e. it can actually answer the ACME
   * HTTP-01 challenge. False means it can't, so the cert can never validate.
   */
  listening: boolean;
  /** Human-readable diagnostic blob for the loud-failure message. */
  diagnostics: string;
}

/**
 * On an ACME timeout, probe WHY a hostname's cert never issued AND decide
 * whether this is normal convergence or a genuine wiring failure (M2 / #328).
 *
 * Same on-box reads the old `diagnoseAcme` used — does the caddy host resolve
 * the name (getent), is caddy listening on :80/:443, and what did caddy's
 * ACME/TLS journal say — but returns the two structured signals the caller
 * needs alongside the text. If the name resolves and caddy is serving :80/:443,
 * the public path is wired and the cert is merely still converging; if either
 * is missing the cert can never validate and the deploy must fail loudly (D2).
 * Best-effort — a failed probe reads as "not wired" (loud), never a false OK.
 */
function probeAcmeConvergence(
  target: RemoteTarget,
  hostname: string,
  run: Runner,
): AcmeConvergenceSignals {
  const text = (r: RunResultLike): string => r.stdout.trim() || r.stderr.trim() || '(empty)';
  // escape-hatch: best-effort diagnostic reads (name resolution + :80/:443
  // listeners) with no capability; the journal read uses tailLog.
  const resolved = runAppCommand(target, `getent hosts ${hostname}`, run, { timeoutMs: 10_000 });
  const listeners = runAppCommand(
    target,
    `ss -tlnp 2>/dev/null | grep -E ':(80|443)\\b' || netstat -tlnp 2>/dev/null | grep -E ':(80|443)\\b' || echo '${NO_LISTENER_SENTINEL}'`,
    run,
    { timeoutMs: 10_000 },
  );
  const journal = tailLog({
    target,
    unit: 'caddy',
    grep: `ACME|challenge|obtain|tls|${hostname}`,
    regex: true,
    ignoreCase: true,
    lines: 25,
    runner: run,
    timeoutMs: 10_000,
  });
  return {
    resolves: resolved.ok && resolved.stdout.trim().length > 0,
    listening: listeners.ok && !listeners.stdout.includes(NO_LISTENER_SENTINEL),
    diagnostics:
      `resolves(getent): ${text(resolved)}\n` +
      `caddy :80/:443 listeners:\n${text(listeners)}\n` +
      `caddy journal (acme/tls):\n${text(journal)}`,
  };
}

interface RunResultLike {
  stdout: string;
  stderr: string;
}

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
  /** Injectable runner for the remote-ops primitives. Defaults to execRunner. */
  run?: Runner;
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
    run = execRunner,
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

  let natIp: string;
  try {
    const result = await capabilities.firewall.exposeService({
      internalIp: systemIp,
      ports: [80, 443],
      protocol: 'TCP',
      description: 'Caddy HTTPS reverse proxy',
    });
    // `result.externalIp` is deliberately NOT captured. Public DNS registration
    // below omits `ip` so the registrar uses the update request's SOURCE
    // address, which is by construction the address the internet must dial.
    // Storing a copy only creates something that can go stale (#464, #466).
    //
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
        const result = await capabilities.dns_registrar.registerHost({ fqdn });
        if (result.success) {
          // The registrar reports the address it actually published — under
          // source-IP detection that is the only place the value exists.
          logger.success(`DNS registered: ${fqdn} → ${result.outputs.registered_ip || '(source IP)'}`);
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
    // views (openspec/specs/internal-dns-zone-views/spec.md): LAN gets natIp, in-zone gets the dmz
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
      run,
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
    const caddyTarget: RemoteTarget = { ipv4_address: systemIp };
    const stillPending = new Set(hostnames);
    let pollIteration = 0;
    while (stillPending.size > 0 && Date.now() < certDeadline) {
      pollIteration++;
      for (const h of [...stillPending]) {
        if (certExists(caddyTarget, h, run)) {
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
      // A cert didn't land within the budget. Distinguish normal convergence
      // from a genuine wiring failure (M2 / #328) instead of hard-failing every
      // timeout: a first deploy on a NEW hostname is routinely a few seconds (or
      // one stale-record TTL) behind, and marking that deploy `failed` is the
      // false-fail this softens.
      //
      // Probe each pending hostname: does the caddy host resolve it, and is
      // caddy listening on :80/:443 to answer the HTTP-01 challenge? The probe
      // also captures the ACME journal so a genuine failure pinpoints
      // DNS-vs-challenge-vs-rate-limit without a repro.
      const probed = [...stillPending].map((h) => ({
        hostname: h,
        signals: probeAcmeConvergence(caddyTarget, h, run),
      }));
      const diagnostics = probed
        .map((p) => `--- ${p.hostname} ---\n${p.signals.diagnostics}`)
        .join('\n');

      // Genuine wiring failure stays LOUD (D2): if the name doesn't resolve, or
      // caddy isn't listening to answer the challenge, the cert can NEVER
      // validate — that's a broken deploy, not convergence. caddy would report
      // VERIFIED while https://<host>/ returns a TLS internal_error.
      const wiringFailures = probed.filter((p) => !p.signals.resolves || !p.signals.listening);
      if (wiringFailures.length > 0) {
        const names = wiringFailures.map((p) => p.hostname).join(', ');
        throw new Error(
          `ACME timed out after ${Math.floor(acmeTimeoutMs / 1000)}s and the public path is NOT wired for: ${names}. ` +
            `The hostname doesn't resolve on the caddy host, or caddy isn't listening on :80/:443 to answer the ` +
            `ACME HTTP-01 challenge — the cert can never validate. Fix the wiring (dns_registrar record, firewall ` +
            `DNAT, caddy service) and redeploy.` +
            (diagnostics ? `\n=== ACME diagnostics ===\n${diagnostics}` : ''),
        );
      }

      // Otherwise every pending hostname is CONVERGING: its public path IS wired
      // (name resolves, caddy is serving :80/:443) — Caddy just hasn't finished
      // the ACME exchange in the budget (first issue, a stale record's TTL still
      // expiring, or LE/Pebble backoff). Do NOT fail the deploy: Caddy keeps
      // retrying in the background and health_check reports 'degraded' until the
      // cert lands — distinct from 'unhealthy'. D2's loud-failure contract is
      // preserved above; this only separates convergence from genuine failure.
      logger.warn(
        `Cert still converging after ${Math.floor(acmeTimeoutMs / 1000)}s for: ${[...stillPending].join(', ')}. ` +
          `The public path is wired (name resolves, caddy is serving :80/:443); Caddy will finish ACME in the ` +
          `background. Health will report 'degraded' until the cert lands — re-check with ` +
          `'celilo module health caddy'.`,
      );
    }
  }

  // No captured secrets. `public_ip` used to be returned here and was silently
  // discarded — caddy's manifest declares no secrets, so nothing ever stored it
  // (#464). Public DNS now uses source-IP detection and needs no stored copy.
  return {};
}

export default defineHook<
  CaddyConfig,
  [],
  ['firewall', 'dns_registrar', 'dns_internal'],
  'on_install'
>({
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
