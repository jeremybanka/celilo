import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveDerivedValue } from './system-config-derivation';
import type { SystemConfigProperty } from './system-config-schema-types';

describe('Derivation Functions', () => {
	describe('first_usable_ip', () => {
		it('extracts gateway from /24 CIDR', () => {
			const property: SystemConfigProperty = {
				type: 'string',
				description: 'Gateway IP',
				derived_from: {
					source: 'network.dmz.subnet',
					function: 'first_usable_ip',
				},
			};

			const config = { 'network.dmz.subnet': '10.0.10.0/24' };

			const result = resolveDerivedValue('network.dmz.gateway', property, config);
			expect(result).toBe('10.0.10.1');
		});

		it('handles different subnets', () => {
			const property: SystemConfigProperty = {
				type: 'string',
				description: 'Gateway IP',
				derived_from: {
					source: 'network.app.subnet',
					function: 'first_usable_ip',
				},
			};

			const testCases = [
				{ subnet: '10.0.20.0/24', expected: '10.0.20.1' },
				{ subnet: '10.0.30.0/24', expected: '10.0.30.1' },
				{ subnet: '192.168.0.0/24', expected: '192.168.0.1' },
				{ subnet: '172.16.0.0/24', expected: '172.16.0.1' },
			];

			for (const { subnet, expected } of testCases) {
				const config = { 'network.app.subnet': subnet };
				const result = resolveDerivedValue('network.app.gateway', property, config);
				expect(result).toBe(expected);
			}
		});
	});
});

describe('resolveDerivedValue', () => {
	it('throws error if source value missing', () => {
		const property: SystemConfigProperty = {
			type: 'string',
			description: 'Gateway IP',
			derived_from: {
				source: 'network.dmz.subnet',
				function: 'first_usable_ip',
			},
		};

		const config = {}; // Missing source

		expect(() => resolveDerivedValue('network.dmz.gateway', property, config)).toThrow(
			'Source value not found: network.dmz.subnet',
		);
	});

	it('throws error for unknown derivation function', () => {
		const property: SystemConfigProperty = {
			type: 'string',
			description: 'Test',
			derived_from: {
				source: 'test.source',
				function: 'unknown_function',
			},
		};

		const config = { 'test.source': 'value' };

		expect(() => resolveDerivedValue('test.key', property, config)).toThrow(
			'Unknown derivation function: unknown_function',
		);
	});

	it('throws error if no derivation defined', () => {
		const property: SystemConfigProperty = {
			type: 'string',
			description: 'Test',
			// No derived_from
		};

		const config = {};

		expect(() => resolveDerivedValue('test.key', property, config)).toThrow(
			'No derivation defined for test.key',
		);
	});
});
