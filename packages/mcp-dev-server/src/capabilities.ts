/**
 * Capability metadata the server serves.
 *
 * Names + contract versions are imported live from `@celilo/capabilities` (the
 * source of truth). The provider map + one-line summaries are authored here for
 * the developer audience — keep the provider list in step with
 * apps/celilo/CELILO_CORE_MODULES.md.
 */

import { CAPABILITY_CONTRACT_VERSIONS, KNOWN_CAPABILITY_NAMES } from '@celilo/capabilities';

interface CapabilityMeta {
  /** One-line, what a consuming/providing module gets. */
  summary: string;
  /** Core modules that PROVIDE this capability (empty for framework privileges). */
  providers: string[];
}

const META: Record<string, CapabilityMeta> = {
  public_web: {
    summary:
      'Front an HTTP service on the public internet through the reverse proxy (TLS + routing).',
    providers: ['caddy'],
  },
  idp: {
    summary: 'Issue OIDC clients, users, and tokens from the identity provider (single sign-on).',
    providers: ['authentik'],
  },
  dns_registrar: {
    summary: 'Register public DNS names (DDNS) with the domain registrar.',
    providers: ['namecheap'],
  },
  firewall: {
    summary:
      'Expose a service through the firewall (DNAT / port-forward) to its zone or the internet.',
    providers: ['greenwave', 'iptables'],
  },
  source_forge: {
    summary: 'Mint runner-registration and repo tokens from the git forge.',
    providers: ['forgejo'],
  },
  registry_publish: {
    summary: 'Publish packages to (and mint scoped tokens for) the celilo module registry.',
    providers: ['celilo-registry'],
  },
  dhcp_server: {
    summary: 'Hand out DHCP leases on a managed network.',
    providers: ['greenwave'],
  },
  dns_internal: {
    summary: 'Register split-horizon internal DNS records (the internal resolver view).',
    providers: ['knot-unbound-internal', 'technitium'],
  },
  external_web: {
    summary:
      'Publish a static site to an OFF-FLEET host celilo does not govern (it owns the domain, DNS, TLS and web server).',
    providers: ['generic-cpanel-hosting-provider'],
  },
  notification: {
    summary: 'Page a person and collect their reply (the operator notification transport).',
    providers: ['signal'],
  },
  control_plane_vpn: {
    // Says what enrolling actually grants, because that is the part a module
    // author browsing this list needs to know before reaching for it: the
    // tunnel's client subnet is a registered trusted source, so a registered
    // client reaches every managed zone (design D9).
    summary:
      'Enrol a client on the control-plane VPN by public key — which grants it administrative reach into every managed zone.',
    providers: ['wireguard'],
  },
  private_web: {
    // Names the boundary, because that is the whole reason to pick this over
    // public_web: it serves the fleet and nothing else, and its certificate
    // comes from an internal CA rather than ACME.
    summary:
      'Front an HTTP service to the FLEET ONLY — internal DNS, an internally-issued certificate, and no public ingress.',
    providers: ['caddy-internal'],
  },
  cross_module_read: {
    summary: "Framework privilege: read other modules' state during backup/restore (allow-listed).",
    providers: [],
  },
};

export interface CapabilityInfo {
  name: string;
  version: string;
  summary: string;
  providers: string[];
}

/** Every known capability with its live contract version + authored metadata. */
export function listCapabilities(): CapabilityInfo[] {
  return KNOWN_CAPABILITY_NAMES.map((name) => {
    const meta = META[name] ?? { summary: '(no summary on file)', providers: [] };
    return {
      name,
      version: CAPABILITY_CONTRACT_VERSIONS[name] ?? 'unknown',
      summary: meta.summary,
      providers: meta.providers,
    };
  });
}

export function isKnownCapability(name: string): boolean {
  return (KNOWN_CAPABILITY_NAMES as readonly string[]).includes(name);
}

export function capabilityInfo(name: string): CapabilityInfo | null {
  if (!isKnownCapability(name)) return null;
  const meta = META[name] ?? { summary: '(no summary on file)', providers: [] };
  const versions = CAPABILITY_CONTRACT_VERSIONS as Record<string, string>;
  return {
    name,
    version: versions[name] ?? 'unknown',
    summary: meta.summary,
    providers: meta.providers,
  };
}
