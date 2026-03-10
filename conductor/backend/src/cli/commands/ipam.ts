/**
 * IPAM (IP Address Management) commands
 * Manage VMID and IP address reservations and allocations
 */

import { getDb } from '../../db/client';
import {
	listReservations,
	listVMIDReservations,
	reserveIP,
	reserveVMID,
	unreserveIP,
	unreserveVMID,
} from '../../ipam/allocator';
import { getArg, getFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle IPAM VMID reserve command
 *
 * Usage: conductor ipam vmid reserve <vmid-or-range> --reason <reason>
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleIpamVmidReserve(
	args: string[],
	flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	const error = validateRequiredArgs(args, 1);
	if (error) {
		return {
			success: false,
			error: `${error}\n\nUsage: conductor ipam vmid reserve <vmid-or-range> --reason <reason>`,
		};
	}

	const vmidArg = getArg(args, 0);
	if (!vmidArg) {
		return {
			success: false,
			error: 'VMID or range is required',
		};
	}

	// Parse reason flag
	const reason = getFlag(flags, 'reason');
	if (!reason) {
		return {
			success: false,
			error: 'Reason is required. Use --reason "description"',
		};
	}

	const db = getDb();

	try {
		// Parse VMID or range
		if (vmidArg.includes('-')) {
			// Range format: "2100-2110"
			const [startStr, endStr] = vmidArg.split('-');
			const start = Number.parseInt(startStr, 10);
			const end = Number.parseInt(endStr, 10);

			if (Number.isNaN(start) || Number.isNaN(end)) {
				return {
					success: false,
					error: `Invalid VMID range: ${vmidArg}`,
				};
			}

			if (start >= end) {
				return {
					success: false,
					error: `Invalid range: start must be less than end`,
				};
			}

			// Reserve each VMID in range
			for (let vmid = start; vmid <= end; vmid++) {
				await reserveVMID(vmid, reason, db);
			}

			return {
				success: true,
				message: `Reserved VMIDs ${start}-${end}: ${reason}`,
			};
		}

		// Single VMID
		const vmid = Number.parseInt(vmidArg, 10);
		if (Number.isNaN(vmid)) {
			return {
				success: false,
				error: `Invalid VMID: ${vmidArg}`,
			};
		}

		await reserveVMID(vmid, reason, db);

		return {
			success: true,
			message: `Reserved VMID ${vmid}: ${reason}`,
		};
	} catch (err) {
		return {
			success: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Handle IPAM VMID unreserve command
 *
 * Usage: conductor ipam vmid unreserve <vmid-or-range>
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleIpamVmidUnreserve(
	args: string[],
	flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	const error = validateRequiredArgs(args, 1);
	if (error) {
		return {
			success: false,
			error: `${error}\n\nUsage: conductor ipam vmid unreserve <vmid-or-range>`,
		};
	}

	const vmidArg = getArg(args, 0);
	if (!vmidArg) {
		return {
			success: false,
			error: 'VMID or range is required',
		};
	}

	const db = getDb();

	try {
		// Parse VMID or range
		if (vmidArg.includes('-')) {
			// Range format: "2100-2110"
			const [startStr, endStr] = vmidArg.split('-');
			const start = Number.parseInt(startStr, 10);
			const end = Number.parseInt(endStr, 10);

			if (Number.isNaN(start) || Number.isNaN(end)) {
				return {
					success: false,
					error: `Invalid VMID range: ${vmidArg}`,
				};
			}

			if (start >= end) {
				return {
					success: false,
					error: `Invalid range: start must be less than end`,
				};
			}

			// Unreserve each VMID in range
			for (let vmid = start; vmid <= end; vmid++) {
				await unreserveVMID(vmid, db);
			}

			return {
				success: true,
				message: `Unreserved VMIDs ${start}-${end}`,
			};
		}

		// Single VMID
		const vmid = Number.parseInt(vmidArg, 10);
		if (Number.isNaN(vmid)) {
			return {
				success: false,
				error: `Invalid VMID: ${vmidArg}`,
			};
		}

		await unreserveVMID(vmid, db);

		return {
			success: true,
			message: `Unreserved VMID ${vmid}`,
		};
	} catch (err) {
		return {
			success: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Handle IPAM VMID list-reservations command
 *
 * Usage: conductor ipam vmid list-reservations
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleIpamVmidListReservations(
	args: string[],
	flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	const db = getDb();

	try {
		const reservations = await listVMIDReservations(db);

		if (reservations.length === 0) {
			return {
				success: true,
				message: 'No VMID reservations',
			};
		}

		const lines = ['VMID Reservations:', ''];
		for (const reservation of reservations) {
			lines.push(`VMID ${reservation.vmid}: ${reservation.reason}`);
			lines.push(`  Reserved: ${new Date(reservation.reservedAt).toLocaleString()}`);
		}

		return {
			success: true,
			message: lines.join('\n'),
			data: reservations,
		};
	} catch (err) {
		return {
			success: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Handle IPAM IP reserve command
 *
 * Usage: conductor ipam ip reserve <ip-range> --zone <zone> --reason <reason>
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleIpamIpReserve(
	args: string[],
	flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	const error = validateRequiredArgs(args, 1);
	if (error) {
		return {
			success: false,
			error: `${error}\n\nUsage: conductor ipam ip reserve <ip-range> --zone <zone> --reason <reason>`,
		};
	}

	const ipArg = getArg(args, 0);
	if (!ipArg) {
		return {
			success: false,
			error: 'IP or range is required',
		};
	}

	// Parse zone flag
	const zone = getFlag(flags, 'zone');
	if (!zone) {
		return {
			success: false,
			error: 'Zone is required. Use --zone <dmz|app|secure>',
		};
	}

	if (zone !== 'dmz' && zone !== 'app' && zone !== 'secure') {
		return {
			success: false,
			error: `Invalid zone: ${zone}. Must be dmz, app, or secure`,
		};
	}

	// Parse reason flag
	const reason = getFlag(flags, 'reason');
	if (!reason) {
		return {
			success: false,
			error: 'Reason is required. Use --reason "description"',
		};
	}

	const db = getDb();

	try {
		// Parse IP or range
		let ipStart: string;
		let ipEnd: string | null = null;

		if (ipArg.includes('-')) {
			// Range format: "10.0.10.1-10.0.10.9"
			const [start, end] = ipArg.split('-');
			ipStart = start.trim();
			ipEnd = end.trim();
		} else {
			// Single IP
			ipStart = ipArg;
		}

		await reserveIP(ipStart, zone, reason, ipEnd, db);

		return {
			success: true,
			message: `Reserved IP ${ipEnd ? `${ipStart}-${ipEnd}` : ipStart} in zone ${zone}: ${reason}`,
		};
	} catch (err) {
		return {
			success: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Handle IPAM IP unreserve command
 *
 * Usage: conductor ipam ip unreserve <ip-or-range> --zone <zone>
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleIpamIpUnreserve(
	args: string[],
	flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	const error = validateRequiredArgs(args, 1);
	if (error) {
		return {
			success: false,
			error: `${error}\n\nUsage: conductor ipam ip unreserve <ip-or-range> --zone <zone>`,
		};
	}

	const ipArg = getArg(args, 0);
	if (!ipArg) {
		return {
			success: false,
			error: 'IP is required',
		};
	}

	// Parse zone flag
	const zone = getFlag(flags, 'zone');
	if (!zone) {
		return {
			success: false,
			error: 'Zone is required. Use --zone <dmz|app|secure>',
		};
	}

	if (zone !== 'dmz' && zone !== 'app' && zone !== 'secure') {
		return {
			success: false,
			error: `Invalid zone: ${zone}. Must be dmz, app, or secure`,
		};
	}

	const db = getDb();

	try {
		// Parse IP (take first part if range)
		const ipStart = ipArg.includes('-') ? ipArg.split('-')[0].trim() : ipArg;

		await unreserveIP(ipStart, zone, db);

		return {
			success: true,
			message: `Unreserved IP ${ipArg} in zone ${zone}`,
		};
	} catch (err) {
		return {
			success: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Handle IPAM IP list-reservations command
 *
 * Usage: conductor ipam ip list-reservations
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleIpamIpListReservations(
	args: string[],
	flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	const db = getDb();

	try {
		const reservations = await listReservations(db);

		if (reservations.length === 0) {
			return {
				success: true,
				message: 'No IP reservations',
			};
		}

		const lines = ['IP Reservations:', ''];
		for (const reservation of reservations) {
			const range = reservation.ipEnd ? `${reservation.ipStart}-${reservation.ipEnd}` : reservation.ipStart;
			lines.push(`${range} (${reservation.zone}): ${reservation.reason}`);
			lines.push(`  Reserved: ${new Date(reservation.reservedAt).toLocaleString()}`);
		}

		return {
			success: true,
			message: lines.join('\n'),
			data: reservations,
		};
	} catch (err) {
		return {
			success: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Handle IPAM list-allocations command
 *
 * Usage: conductor ipam list-allocations
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleIpamListAllocations(
	args: string[],
	flags: Record<string, string | boolean>,
): Promise<CommandResult> {
	const db = getDb();

	try {
		const { ipAllocations } = await import('../../db/schema');
		const allocations = await db.select().from(ipAllocations).all();

		if (allocations.length === 0) {
			return {
				success: true,
				message: 'No IPAM allocations',
			};
		}

		const lines = ['IPAM Allocations:', ''];
		for (const allocation of allocations) {
			lines.push(`Plugin: ${allocation.pluginId}`);
			lines.push(`  VMID: ${allocation.vmid}`);
			lines.push(`  IP: ${allocation.containerIp}`);
			lines.push(`  Zone: ${allocation.zone}`);
			lines.push(`  Allocated: ${new Date(allocation.allocatedAt).toLocaleString()}`);
			lines.push('');
		}

		return {
			success: true,
			message: lines.join('\n'),
			data: allocations,
		};
	} catch (err) {
		return {
			success: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}
