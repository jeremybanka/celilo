/**
 * Ensure every network a module REQUIRES is defined before the deploy proceeds
 * (openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md).
 *
 * celilo owns the network namespace. A module names the networks it depends on
 * under `requires.networks`; it never carries their values. When one of those
 * networks has no `network.<name>.subnet` in system config, this asks for the
 * range over the event bus and writes it — celilo asking, celilo writing.
 *
 * Two properties matter and both come from WHERE this runs rather than from
 * anything clever it does:
 *
 *   - It runs in the deploy's interview phase, before generation and before any
 *     hook. So by the time a hook executes, the network is defined — whether the
 *     consumer reading declared networks captured them eagerly or reads at point
 *     of use. That is what retires the live-reader mitigation the firewall
 *     capability carries today (celilo#759).
 *   - It asks through the generic bus interview, so it is answerable by whatever
 *     responder is attached — a terminal, `celilo events reply`, an automated
 *     policy — and behaves identically interactive or headless.
 *
 * A suggested range is OFFERED for a well-known name so an operator new to
 * networking is not made to invent one. A default in an interview is not a
 * default row in config: nothing is written until someone answers. The
 * suggestions live in celilo's own `schemas/system_config.json` under
 * `suggested`, deliberately not `default` — see the field's comment in
 * [[services/system-init.ts]].
 */

import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { systemConfig } from '../db/schema';
import { type ModuleManifest, getRequiredNetworkNames } from '../manifest/schema';
import { askText } from './bus-interview';
import { computeGateway, loadSchema } from './system-init';

/** Attributes celilo will ask for, in the order it asks. */
const ASKED_ATTRIBUTES = ['subnet', 'gateway'] as const;

export interface NetworkEnsureResult {
  success: boolean;
  error?: string;
  /** Networks this call defined, as `<name>.<attribute>=<value>` lines for the deploy log. */
  applied: string[];
}

/** The one piece of I/O here, injectable so the rules are testable without a bus. */
export type NetworkAsker = (question: {
  scope: string;
  key: string;
  message: string;
  description: string;
  defaultValue?: string;
  placeholder?: string;
  required: boolean;
  pattern?: string;
}) => Promise<string>;

function readSystemConfigValue(db: DbClient, key: string): string | undefined {
  const row = db.select().from(systemConfig).where(eq(systemConfig.key, key)).get();
  return row?.value && row.value.length > 0 ? row.value : undefined;
}

function writeSystemConfigValue(db: DbClient, key: string, value: string): void {
  db.insert(systemConfig)
    .values({ key, value })
    .onConflictDoUpdate({ target: systemConfig.key, set: { value } })
    .run();
}

/**
 * Ensure each of `manifest.requires.networks` has a subnet — and, for the
 * networks celilo's config schema says have one, a gateway.
 *
 * Which attributes a network HAS is celilo's answer, not the requiring module's:
 * `schemas/system_config.json` declares `network.<name>.gateway` for the routed
 * segments and omits it for the control-plane VPN, which has no gateway in the
 * routing sense. So a module never has to state which attributes it reads, and
 * asking a nonsense question is impossible by construction.
 *
 * `vlan` is not asked. It is genuinely optional (an untagged segment has none)
 * and celilo has nothing to suggest, so it stays an operator-set key:
 * `celilo system config set network.<name>.vlan <tag>`.
 */
export async function ensureRequiredNetworks(
  moduleId: string,
  manifest: ModuleManifest,
  db: DbClient,
  ask: NetworkAsker = askText,
): Promise<NetworkEnsureResult> {
  const names = getRequiredNetworkNames(manifest);
  if (names.length === 0) return { success: true, applied: [] };

  const schema = loadSchema();
  const applied: string[] = [];

  for (const name of names) {
    const subnetKey = `network.${name}.subnet`;
    if (!schema.properties[subnetKey]) {
      return {
        success: false,
        applied,
        error: [
          `Module "${moduleId}" requires a network called "${name}", which celilo does not know`,
          `about: there is no "${subnetKey}" in celilo's system-config schema. Networks are`,
          "celilo's to define, so a new one is added to schemas/system_config.json — a module",
          'cannot introduce one.',
        ].join(' '),
      };
    }

    for (const attribute of ASKED_ATTRIBUTES) {
      const key = `network.${name}.${attribute}`;
      const property = schema.properties[key];
      // A network with no gateway key in the schema has no gateway. Don't ask.
      if (!property) continue;
      if (readSystemConfigValue(db, key) !== undefined) continue;

      // The gateway's offer is derived from the subnet just answered (or
      // already recorded) rather than carried in the schema: it is a fact about
      // THIS network, not about the name.
      const suggested =
        attribute === 'gateway'
          ? gatewayOffer(readSystemConfigValue(db, subnetKey))
          : property.suggested;

      const answer = (
        await ask({
          scope: `network:${name}`,
          key: attribute,
          message: `${describeNetwork(name, attribute)}:`,
          description: [
            `${moduleId} requires the "${name}" network, and celilo has no ${attribute} for it.`,
            "This becomes celilo's definition of the network — every module that needs it reads",
            'this one value.',
          ].join(' '),
          defaultValue: suggested,
          // Rule: a defaultValue MUST have a matching placeholder, or the
          // operator cannot see what pressing Enter would accept.
          placeholder: suggested,
          required: true,
          pattern: property.pattern,
        })
      ).trim();

      if (answer.length === 0) {
        return {
          success: false,
          applied,
          error: `No ${attribute} supplied for the "${name}" network; ${moduleId} cannot deploy without it.`,
        };
      }

      writeSystemConfigValue(db, key, answer);
      applied.push(`${key} = ${answer}`);
    }
  }

  return { success: true, applied };
}

/** First usable address of the subnet — the shape a gateway almost always takes. */
function gatewayOffer(subnet: string | undefined): string | undefined {
  if (!subnet) return undefined;
  try {
    return computeGateway(subnet);
  } catch {
    return undefined;
  }
}

function describeNetwork(name: string, attribute: 'subnet' | 'gateway'): string {
  return attribute === 'subnet'
    ? `Subnet CIDR for the "${name}" network`
    : `Gateway address for the "${name}" network`;
}
