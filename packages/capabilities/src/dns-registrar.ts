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

/**
 * A registration request carries only a name. There is deliberately no
 * way to supply the address to publish: the provider re-derives it from
 * the source IP of its own update on every assert, which is by
 * construction the address the internet must dial and is therefore
 * correct again for free when the fleet's external address moves.
 *
 * A supplied address has no expiry, no re-derivation and no validation —
 * right on the day it was passed and silently wrong from the next address
 * change onward. celilo#626: five public names dark (including the apt
 * repo and the module registry) because a 15-minute refresh faithfully
 * republished addresses stored under the old contract, while every
 * in-fleet check stayed green. See #464 / #466.
 */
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
   * `MissingProviderInputError(<registrar>, "managed_domain", <registrable domain>)`,
   * triggering the cross-module ensure interview to add the domain.
   * See apps/celilo/designs/DNS_REGISTRAR_MULTI_DOMAIN.md.
   */
  fqdn: string;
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
