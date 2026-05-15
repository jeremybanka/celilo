/**
 * Umbrella executor — runs a `PublishPlan` top to bottom.
 *
 * Mirrors the phase gating in plan.ts: if a per-phase items array is
 * empty, the corresponding execute is skipped. Workspace runs first
 * (its result feeds Phase 3's force-pin targets); the rest follow the
 * spec's Phase 2 → 3 → 4 ordering.
 */

import { executeConsumerPins } from './consumer-pins';
import { executeGlobalUpdate } from './global-install';
import { executeModulePublish } from './module-registry';
import type { PublishPlan, PublishResult } from './types';
import { executeWorkspace } from './workspace';

export interface ExecutePlanInput {
  plan: PublishPlan;
  confirm: (question: string) => Promise<boolean>;
}

export async function executePlan(input: ExecutePlanInput): Promise<PublishResult> {
  const { plan, confirm } = input;

  // Build the workspace-versions map from the plan's items. The
  // planner already tightened versions for alpha mode; we just need
  // the lookup table for cross-package workspace:^ rewrites.
  const workspaceVersions = new Map<string, string>();
  for (const item of plan.workspace) {
    workspaceVersions.set(item.name, item.versionToPublish);
  }

  const result = await executeWorkspace({
    items: plan.workspace,
    workspaceVersions,
    mode: plan.mode,
    confirm,
  });

  if (plan.consumerPins.length > 0) {
    executeConsumerPins(plan.consumerPins);
  }

  if (plan.globalUpdate.length > 0) {
    executeGlobalUpdate(plan.globalUpdate);
  }

  if (plan.modulePublish.length > 0) {
    executeModulePublish(plan.modulePublish, { allowStale: plan.options.allowStale });
  }

  return result;
}
