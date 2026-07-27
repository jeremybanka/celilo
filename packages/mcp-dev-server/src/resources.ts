/**
 * MCP resources — the "deep understanding" the server delivers into the
 * developer's repo. Docs and the manifest schema are served from the installed
 * @celilo/cli / the monorepo; each capability's raw `.ts` contract from
 * @celilo/capabilities; the hook contract from the bundled table.
 *
 * A resource that can't be resolved *here* (e.g. a doc not shipped in a bare
 * consumer install) is omitted from `resources/list` rather than erroring.
 */

import { KNOWN_CAPABILITY_NAMES } from '@celilo/capabilities';
import { CONTRACT_VERSION, HOOK_CONTRACT } from './hook-contract';
import { readCapabilitySource, readDoc, readManifestSchema } from './sources';

export interface ResourceDescriptor {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

interface ResourceEntry extends ResourceDescriptor {
  /** Resolve the text, or null if not available in this environment. */
  load: () => string | null;
}

const DOC_RESOURCES: ResourceEntry[] = [
  {
    uri: 'guide://module-development',
    name: 'Module Development Guide',
    description: 'How to author a celilo module end to end.',
    mimeType: 'text/markdown',
    load: () => readDoc('MODULE_DEVELOPMENT_GUIDE.md'),
  },
  {
    uri: 'guide://primitives',
    name: 'Module Primitives',
    description: 'The remote-ops primitives — how hooks touch machines (never hand-built ssh).',
    mimeType: 'text/markdown',
    load: () => readDoc('MODULE_PRIMITIVES.md'),
  },
  {
    uri: 'guide://subsystems',
    name: 'Celilo Subsystems',
    description:
      'Infrastructure primitives celilo already provides (IPAM, secrets, DNS, firewall…).',
    mimeType: 'text/markdown',
    load: () => readDoc('CELILO_SUBSYSTEMS.md'),
  },
  {
    uri: 'guide://core-modules',
    name: 'Celilo Core Modules',
    description: 'The production modules celilo ships and what each provides/requires.',
    mimeType: 'text/markdown',
    load: () => readDoc('CELILO_CORE_MODULES.md'),
  },
  {
    uri: 'guide://glossary',
    name: 'Glossary',
    description:
      'Celilo terminology (module, capability, zone, natIp, the three senses of "internal"…).',
    mimeType: 'text/markdown',
    load: () => readDoc('GLOSSARY.md'),
  },
  {
    uri: 'guide://versioning',
    name: 'Module Versioning',
    description:
      'When to bump manifest.yml#version (X.Y.Z) vs the auto-assigned +N recipe revision — read before you publish.',
    mimeType: 'text/markdown',
    load: () => readDoc('MODULE_VERSIONING.md'),
  },
  {
    uri: 'schema://manifest',
    name: 'manifest.yml JSON Schema',
    description: 'JSON Schema for a module manifest.yml.',
    mimeType: 'application/json',
    load: () => readManifestSchema(),
  },
];

function capabilityResource(name: string): ResourceEntry {
  return {
    uri: `capability://${name}`,
    name: `Capability contract: ${name}`,
    description: `Raw TypeScript interface for the ${name} capability (the source-of-truth data + method contract).`,
    mimeType: 'text/x-typescript',
    load: () => readCapabilitySource(name),
  };
}

function hookContractResource(): ResourceEntry {
  return {
    uri: 'hooks://contract',
    name: `Hook contract v${CONTRACT_VERSION}`,
    description: 'Every lifecycle hook, its purpose, and its inputs/outputs.',
    mimeType: 'application/json',
    load: () => JSON.stringify({ version: CONTRACT_VERSION, hooks: HOOK_CONTRACT }, null, 2),
  };
}

function allEntries(): ResourceEntry[] {
  return [
    ...DOC_RESOURCES,
    hookContractResource(),
    ...KNOWN_CAPABILITY_NAMES.map((n) => capabilityResource(n)),
  ];
}

/** Descriptors for every resource resolvable in this environment (omits unavailable ones). */
export function resourceList(): ResourceDescriptor[] {
  return allEntries()
    .filter((e) => e.load() !== null)
    .map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType }));
}

/** Read a resource by uri. Throws if unknown or unavailable here. */
export function readResource(uri: string): Array<{ uri: string; mimeType: string; text: string }> {
  const entry = allEntries().find((e) => e.uri === uri);
  if (!entry) {
    // Capability URIs are dynamic; give a targeted hint for an unknown one.
    if (uri.startsWith('capability://')) {
      const name = uri.slice('capability://'.length);
      throw new Error(
        `unknown capability resource '${name}'. Known: ${KNOWN_CAPABILITY_NAMES.join(', ')}.`,
      );
    }
    throw new Error(`unknown resource: ${uri}`);
  }
  const text = entry.load();
  if (text === null) {
    throw new Error(
      `resource ${uri} is not available in this environment (source not found — ` +
        `${uri.startsWith('capability://') ? 'is @celilo/capabilities installed?' : 'run from a celilo checkout or an install with @celilo/cli'}).`,
    );
  }
  return [{ uri, mimeType: entry.mimeType, text }];
}
