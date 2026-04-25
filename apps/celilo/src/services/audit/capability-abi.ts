/**
 * Capability ABI compatibility check (CELILO_UPDATE D4).
 *
 * For each installed module, compares the version it claims for each
 * capability (in `provides` / `requires`) against:
 *   - the framework's runtime registry (`CAPABILITY_CONTRACT_VERSIONS`),
 *     for providers
 *   - the actually-deployed provider's claimed version, for consumers
 *
 * Mismatches produce `blocked` findings with concrete remediation
 * (rebuild the provider, upgrade the consumer, etc.).
 */

import {
  CAPABILITY_CONTRACT_VERSIONS,
  type KnownCapabilityName,
  compareConsumerToProvider,
  compareProviderToRuntime,
} from '@celilo/capabilities';
import type {
  CapabilityProvider,
  CapabilityRequirement,
  ModuleManifest,
} from '../../manifest/schema';
import type { DriftFinding } from './types';

export interface InstalledCapabilityModule {
  id: string;
  manifest: ModuleManifest;
}

export interface CapabilityAbiAuditDeps {
  modules: InstalledCapabilityModule[];
  /** Override the framework registry — for tests. Defaults to `CAPABILITY_CONTRACT_VERSIONS`. */
  contractVersions?: Record<string, string>;
}

function isKnownCapability(name: string): name is KnownCapabilityName {
  return name in CAPABILITY_CONTRACT_VERSIONS;
}

interface ProviderClaim {
  capability: string;
  version: string;
  moduleId: string;
}

function collectProviders(modules: InstalledCapabilityModule[]): Map<string, ProviderClaim> {
  // capability name → { module that provides it, version it claims }.
  // If multiple modules provide the same capability, the first one wins
  // for the audit's consumer-vs-provider check; the framework's
  // capability-loader handles real provider selection elsewhere.
  const map = new Map<string, ProviderClaim>();
  for (const m of modules) {
    const provides: CapabilityProvider[] = m.manifest.provides?.capabilities ?? [];
    for (const p of provides) {
      if (!map.has(p.name)) {
        map.set(p.name, { capability: p.name, version: p.version, moduleId: m.id });
      }
    }
  }
  return map;
}

export async function auditCapabilityAbi(deps: CapabilityAbiAuditDeps): Promise<DriftFinding[]> {
  const findings: DriftFinding[] = [];
  const contractVersions = deps.contractVersions ?? CAPABILITY_CONTRACT_VERSIONS;
  const providers = collectProviders(deps.modules);

  // 1. Provider checks: each `provides[X].version` must match the
  //    framework's runtime registry (within compareProviderToRuntime's rules).
  for (const m of deps.modules) {
    const provides: CapabilityProvider[] = m.manifest.provides?.capabilities ?? [];
    for (const p of provides) {
      if (!isKnownCapability(p.name)) {
        // Capability isn't registered in the framework — that's fine
        // (third-party / well-known-extension scenario).
        continue;
      }
      const runtimeVersion = contractVersions[p.name];
      const result = compareProviderToRuntime(p.version, runtimeVersion);
      if (result.compatible) continue;

      const remediation =
        result.reason === 'major_mismatch_higher'
          ? `Update the framework: ${p.name}@${p.version} expects a newer @celilo/capabilities than is installed`
          : `Rebuild ${m.id} against @celilo/capabilities (provides ${p.name}@${p.version}; runtime requires ${runtimeVersion})`;

      findings.push({
        category: 'capability_abi',
        severity: 'blocked',
        code: 'capability_abi_provider_mismatch',
        message: `${m.id} provides ${p.name}@${p.version} but framework runtime expects ${runtimeVersion}`,
        remediation,
        subject: m.id,
      });
    }
  }

  // 2. Consumer checks: each `requires[X].version` must be satisfied by
  //    the actual provider's `provides[X].version`.
  for (const m of deps.modules) {
    const requires: CapabilityRequirement[] = m.manifest.requires?.capabilities ?? [];
    const optional: CapabilityRequirement[] = m.manifest.optional?.capabilities ?? [];

    for (const need of [...requires, ...optional]) {
      const provider = providers.get(need.name);
      if (!provider) {
        // No installed provider for this capability — that's a deploy-time
        // concern, not an ABI concern. The deploy preflight handles missing
        // providers; we skip here.
        continue;
      }
      const result = compareConsumerToProvider(need.version, provider.version);
      if (result.compatible) continue;

      const remediation =
        result.reason === 'caller_minor_too_old'
          ? `Upgrade ${provider.moduleId} (provides ${need.name}@${provider.version}; ${m.id} requires ${need.version})`
          : `Rebuild ${m.id} against the new ${need.name} contract (currently requires ${need.version}; ${provider.moduleId} provides ${provider.version})`;

      findings.push({
        category: 'capability_abi',
        severity: 'blocked',
        code: 'capability_abi_consumer_mismatch',
        message: `${m.id} requires ${need.name}@${need.version} but ${provider.moduleId} provides ${provider.version}`,
        remediation,
        subject: m.id,
      });
    }
  }

  return findings;
}
