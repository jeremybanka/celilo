/**
 * @celilo/capabilities - dns_registrar capability interface
 *
 * Shape of the DNS registrar capability. Modules that require
 * `dns_registrar` consume this interface via
 * `context.capabilities.dns_registrar`; modules that provide it (e.g.
 * namecheap) implement the methods via a capability factory registered
 * in `apps/celilo/src/hooks/capability-loader.ts`.
 */

import type { HookResult } from './types';

export interface RegisterHostRequest {
  /**
   * Fully-qualified domain name to point at `ip`. The capability
   * resolves the parent domain by longest-suffix match against its
   * `domains`; everything to the left becomes the host label sent to
   * the underlying DDNS API.
   *
   * Examples (with domains = ["example.net", "celilo.computer"]):
   *   "www.example.net"     → domain=example.net,    host=www
   *   "example.net"         → domain=example.net,    host=@
   *   "celilo.computer"       → domain=celilo.computer,  host=@
   *   "static.celilo.computer"→ domain=celilo.computer,  host=static
   *
   * An FQDN that doesn't match any managed domain throws
   * `MissingProviderInputError(<registrar>, "managed_domain", <fqdn>)`,
   * triggering the cross-module ensure interview to add the domain.
   * See apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md.
   */
  fqdn: string;
  /**
   * IP address to set. If omitted, the underlying provider uses the
   * source IP of the DDNS request (Namecheap-style auto-detection).
   *
   * OMIT IT when the name should point at the fleet's own public ingress.
   * The update leaves through the same SNAT that inbound traffic returns
   * to, so the observed source address IS the address the internet must
   * dial — correct by construction, and correct again automatically when
   * the WAN address changes. Nothing is stored, so nothing can go stale.
   *
   * PASS IT only when the name points somewhere the update does NOT come
   * from — an external-zone VPS, a third-party host, any target outside
   * our SNAT. There the source address is simply the wrong answer.
   *
   * "Always omit" is NOT the rule; "omit for our own ingress" is.
   *
   * The stakes are asymmetric, because `refresh_registrations` replays the
   * ledger every 15 minutes with `ip: ip ?? undefined`:
   *   - a row with `ip: null` re-detects each tick and SELF-HEALS;
   *   - a row with a stored ip re-asserts THAT value each tick, so the
   *     refresh PRESERVES staleness instead of repairing it.
   * That is how git-ssh.git.celilo.computer stayed pinned to a dead
   * 71.36.115.155 for 33 days after the WAN address moved to
   * 71.36.112.98 — re-published ~3,100 times, each one "successful".
   * See #464 / #466. A stored ip is a standing commitment to keep it
   * accurate; only make it when the source address genuinely won't do.
   */
  ip?: string;
}

/**
 * Public interface exposed by the `dns_registrar` capability to
 * consuming modules.
 */
export interface DnsRegistrarCapability {
  /**
   * Register or update an A record for the given FQDN. Domain is
   * resolved from the registrar's `domains` list — callers don't
   * pass it explicitly. See `RegisterHostRequest` for examples.
   */
  registerHost(request: RegisterHostRequest): Promise<HookResult>;
}

/**
 * One ledger row handed to a provider's `refresh_registrations` hook.
 * The framework records every successful `registerHost` in its
 * dns_registrations ledger and injects the provider's rows back as the
 * hook's `registrations` input — module scripts never read the celilo
 * DB themselves.
 */
export interface DnsRegistration {
  fqdn: string;
  /** null = the original registration used source-IP auto-detection. */
  ip: string | null;
}

/**
 * Contract inputs for the `refresh_registrations` hook — part of the
 * dns_registrar capability contract: every dns_registrar provider
 * implements this hook (re-send each registration to the underlying
 * DNS API; fail loudly if ANY cannot be re-asserted) and subscribes it
 * to a `timer.tick.*` event, e.g.:
 *
 *   subscriptions:
 *     - name: ddns-refresh
 *       pattern: timer.tick.15m
 *       hook: refresh_registrations
 *
 * See designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md (B3).
 */
export interface RefreshRegistrationsInputs {
  registrations: DnsRegistration[];
}
