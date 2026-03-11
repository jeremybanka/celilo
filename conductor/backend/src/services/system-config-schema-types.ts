/**
 * System Config Schema Types
 *
 * TypeScript types for the YAML-based system configuration schema
 */

/**
 * Derivation function definition
 */
export interface DerivationDefinition {
	source: string;
	function: string;
}

/**
 * System config property schema
 */
export interface SystemConfigProperty {
	type: 'string' | 'integer' | 'boolean' | 'array' | 'object';
	pattern?: string;
	minimum?: number;
	maximum?: number;
	default?: string | number | boolean;
	description: string;
	format?: 'email';
	base_value?: boolean;
	derives?: string[];
	derived_from?: DerivationDefinition;
}

/**
 * Full system config schema
 */
export interface SystemConfigSchema {
	properties: Record<string, SystemConfigProperty>;
}
