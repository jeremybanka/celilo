/**
 * Capability ABI compatibility check.
 *
 * Phase 1 stub. The real check (per CELILO_UPDATE D4) compares
 * `CAPABILITY_CONTRACT_VERSIONS` from `@celilo/capabilities` against
 * each installed module's manifest's claimed `provides[X].version` /
 * `requires[X].version`. That registry lands in Phase 2; until then
 * this returns no findings so the audit pipeline runs end-to-end.
 *
 * Intentionally pure and dep-injected so Phase 2 can swap in the
 * real comparator without touching the aggregator.
 */

import type { DriftFinding } from './types';

export interface CapabilityAbiAuditDeps {
  // Placeholder. Phase 2 will add:
  //   contractVersions: Record<string, string>; // framework's current view
  //   modules: Array<{ id: string; manifest: ModuleManifest }>;
  // along with a comparator and the real finding logic.
  modules: unknown[];
}

export async function auditCapabilityAbi(_deps: CapabilityAbiAuditDeps): Promise<DriftFinding[]> {
  return [];
}
