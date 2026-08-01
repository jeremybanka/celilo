/**
 * Module config command
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { modules } from '../../db/schema';
import {
  formatConfigValue,
  getAllModuleConfigValues,
  getModuleConfigValue,
  setModuleConfigValue,
} from '../../services/module-config';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Operator keys that EVERY module accepts, whether or not its manifest declares
 * them, with their permitted values.
 *
 * These describe how celilo TREATS a module (its CD policy), not how the module
 * configures itself, so gating them on `variables.owns` had it backwards: it
 * required each module author to opt into being manageable. The failure was
 * silent — `upgrade_policy` was declared by no module at all, so
 * `pickUpgradePolicy()` could only ever read `undefined` and fall back to
 * `by-semver`, leaving `always-safe` (the ONLY control over unattended-upgrade
 * risk) permanently unreachable. `auto_upgrade` worked only because lunacycle
 * happened to declare it. See #515.
 *
 * Values are checked at SET time rather than coerced at read time. Both readers
 * fail OPEN on an unrecognized value — `pickUpgradePolicy()` returns
 * `by-semver`, which for a patch means fast posture and NO backup. So a typo
 * like `alwayssafe` would leave the operator believing they had armed the safe
 * floor while nothing changed. A safety control that fails open on a typo is
 * worse than no control.
 */
export const FRAMEWORK_CONFIG_KEYS: Record<string, readonly string[]> = {
  auto_upgrade: ['true', 'false'],
  upgrade_policy: ['by-semver', 'always-safe', 'always-fast'],
};

/**
 * PURE (Rule 10.1): validate a framework key's value. Returns an error message,
 * or null when the key is not a framework key or the value is permitted.
 */
export function validateFrameworkConfigValue(key: string, value: string): string | null {
  const allowed = FRAMEWORK_CONFIG_KEYS[key];
  if (!allowed) return null;
  if (allowed.includes(value)) return null;
  return `Invalid value '${value}' for '${key}'.\n\nAllowed: ${allowed.join(', ')}\n\nRejected rather than coerced: an unrecognized value silently falls back to the PERMISSIVE default (upgrade_policy → by-semver, which skips the pre-deploy backup on a patch), so a typo would look like it took effect.`;
}

/**
 * Handle module config set command
 *
 * Usage: celilo module config set <module-id> <key> <value>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleModuleConfigSet(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 3);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: celilo module config set <module-id> <key> <value>`,
    };
  }

  const moduleId = getArg(args, 0);
  const key = getArg(args, 1);
  const value = getArg(args, 2);

  if (!moduleId || !key || !value) {
    return {
      success: false,
      error: 'Module ID, key, and value are required',
    };
  }

  const db = getDb();

  // Check if module exists
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) {
    return {
      success: false,
      error: `Module not found: ${moduleId}`,
    };
  }

  // Framework keys bypass the manifest check entirely — see FRAMEWORK_CONFIG_KEYS.
  const frameworkError = validateFrameworkConfigValue(key, value);
  if (frameworkError) return { success: false, error: frameworkError };
  const isFrameworkKey = key in FRAMEWORK_CONFIG_KEYS;

  // Validate key against manifest
  const manifest = module.manifestData as Record<string, unknown>;
  const variables = manifest.variables as
    | { owns?: Array<{ name: string; required?: boolean; default?: string; source?: string }> }
    | undefined;
  const declaredVars = variables?.owns || [];

  // Check if key is declared in manifest
  const declaredVar = declaredVars.find((v) => v.name === key);
  if (!declaredVar && !isFrameworkKey) {
    const settableKeys = declaredVars
      .filter((v) => v.source !== 'infrastructure')
      .map((v) => v.name)
      .join(', ');
    const frameworkKeys = Object.keys(FRAMEWORK_CONFIG_KEYS).join(', ');
    return {
      success: false,
      error: `Invalid config key '${key}' for module ${moduleId}.\n\nValid keys: ${settableKeys || '(none declared)'}\nCelilo-managed keys (any module): ${frameworkKeys}`,
    };
  }

  // ISS-0069: reject infrastructure-managed keys at SET time rather than
  // accepting-then-silently-overriding them at deploy. `source: infrastructure`
  // variables (vmid, target_ip, target_node, gateway, vlan, lxc_template) are
  // derived by the deploy (IPAM allocates vmid/IP; the container service supplies
  // node/template/gateway/vlan), so a value set here would be ignored.
  if (declaredVar?.source === 'infrastructure') {
    return {
      success: false,
      error: `'${key}' is infrastructure-managed by celilo (source: infrastructure) — not operator-settable.\nThe deploy derives it automatically, so a value set here would be silently ignored.\n  • node placement: set the service default for NEW deploys (celilo service reconfigure); move an existing container with 'celilo proxmox migrate' (ISS-0062).\n  • vmid / IP: auto-allocated by IPAM.`,
    };
  }

  // Set config value using service (handles primitive and complex types)
  try {
    await setModuleConfigValue(moduleId, key, value);

    return {
      success: true,
      message: `Set config for ${moduleId}: ${key}`,
    };
  } catch (error) {
    return {
      success: false,
      error: `Failed to set config: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Handle module config get command
 *
 * Usage: celilo module config get <module-id> [key]
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleModuleConfigGet(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: celilo module config get <module-id> [key]`,
    };
  }

  const moduleId = getArg(args, 0);
  const key = getArg(args, 1);

  if (!moduleId) {
    return {
      success: false,
      error: 'Module ID is required',
    };
  }

  const db = getDb();

  // Check if module exists
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();
  if (!module) {
    return {
      success: false,
      error: `Module not found: ${moduleId}`,
    };
  }

  if (key) {
    // Get specific config value
    const configValue = getModuleConfigValue(moduleId, key);

    if (!configValue) {
      return {
        success: false,
        error: `Config key not found: ${key}`,
      };
    }

    const formatted = formatConfigValue(configValue);

    return {
      success: true,
      message: `${key} = ${formatted}`,
      data: { key, value: configValue.value },
    };
  }

  // Get all config for module
  const configs = getAllModuleConfigValues(moduleId);

  if (configs.length === 0) {
    return {
      success: true,
      message: `No configuration set for ${moduleId}`,
    };
  }

  const lines = [`Configuration for ${moduleId}:`, ''];
  for (const config of configs) {
    const formatted = formatConfigValue(config);
    lines.push(`${config.key} = ${formatted}`);
  }

  return {
    success: true,
    message: lines.join('\n'),
    data: configs.map((c) => ({ key: c.key, value: c.value })),
  };
}
