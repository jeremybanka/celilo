/**
 * Conductor Module Contract Registry
 *
 * Maps contract version strings to their canonical hook signatures. The
 * manifest's `conductor_contract` field selects which contract applies; the
 * registry is the single source of truth for what each version promises.
 *
 * To mint a new contract version: add a new file (e.g. `./v2.ts`), import its
 * contract object here, and register it in `CONTRACTS`. Old contracts stay
 * registered indefinitely so legacy modules continue to validate.
 */

import { V1_CONTRACT } from './v1';
import type { ContractHookSignature, ContractHooks } from './v1';

export type { ContractHooks, ContractHookSignature };

/**
 * The shape of a registered contract.
 */
export interface Contract {
  /** Semver-style version string (e.g. "1.0"). */
  version: string;
  /** Canonical hook signatures for this version. */
  hooks: ContractHooks;
}

/**
 * Registry of every contract version Conductor knows about.
 * The keys are the strings users write in `conductor_contract`.
 *
 * When minting a new version, also add its string literal to
 * `SUPPORTED_CONTRACT_VERSIONS` below so Zod's enum picks it up.
 */
export const CONTRACTS: Record<string, Contract> = {
  '1.0': V1_CONTRACT,
};

/**
 * Const tuple of supported contract version strings, used to drive the Zod
 * enum that validates the manifest's `conductor_contract` field.
 */
export const SUPPORTED_CONTRACT_VERSIONS = ['1.0'] as const;
export type SupportedContractVersion = (typeof SUPPORTED_CONTRACT_VERSIONS)[number];

/**
 * Look up a contract by version string.
 *
 * @returns The contract, or `undefined` if the version is not registered.
 */
export function resolveContract(version: string): Contract | undefined {
  return CONTRACTS[version];
}

/**
 * List of all registered contract version strings, used for error messages
 * and for validating the `conductor_contract` field's enum.
 */
export function supportedContractVersions(): string[] {
  return Object.keys(CONTRACTS);
}
