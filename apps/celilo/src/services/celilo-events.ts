/**
 * Celilo's own lifecycle events. Emitted on every `module deploy`
 * (started / completed / failed) so subscribers can react — production
 * smoke tests, alerting, dashboards, etc.
 *
 * The event types are dot-segmented with the module id as the last
 * segment: `deploy.started.lunacycle`, `deploy.completed.lunacycle`.
 * This lets subscribers target one module (`deploy.completed.lunacycle`)
 * or fan out (`deploy.completed.*`).
 *
 * Bus errors are best-effort: a sick bus shouldn't break a deploy. Each
 * helper opens-emits-closes; per-event overhead is a few ms.
 */

import { defineEvents, openBus } from '@celilo/event-bus';
import { z } from 'zod';
import { getEventBusPath } from '../config/paths';

const NO_SCHEMAS = defineEvents({});

export interface DeployStartedPayload {
  module: string;
  startedAt: number;
}

export interface DeployCompletedPayload {
  module: string;
  startedAt: number;
  durationMs: number;
}

export interface DeployFailedPayload {
  module: string;
  startedAt: number;
  durationMs: number;
  error: string;
}

export interface HealthCheckFailedPayload {
  module: string;
  reason: string;
}

export interface UninstallStartedPayload {
  module: string;
  startedAt: number;
}

export interface UninstallCompletedPayload {
  module: string;
  startedAt: number;
  durationMs: number;
}

export interface UninstallFailedPayload {
  module: string;
  startedAt: number;
  durationMs: number;
  error: string;
}

/**
 * A deployed system (a machine or container-service instance hosting a
 * module) has come up / been torn down. Carries the system's identity so a
 * subscriber (e.g. a dns_internal provider) can register/deregister internal
 * DNS records without re-querying the deploying module's config.
 * v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md D5.
 */
export interface SystemCreatedPayload {
  /** The module whose deploy produced this system (lets handlers resolve zones, etc.). */
  module: string;
  /** Bare hostname (e.g. "dns-int"), no domain. */
  hostname: string;
  /** IPv4 address, CIDR stripped (e.g. "192.168.0.53"). */
  targetIp: string;
}

export type SystemDestroyedPayload = SystemCreatedPayload;

const DeployStartedSchema = z.object({
  module: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
});

const DeployCompletedSchema = z.object({
  module: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
});

const DeployFailedSchema = z.object({
  module: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  error: z.string(),
});

const HealthCheckFailedSchema = z.object({
  module: z.string().min(1),
  reason: z.string(),
});

const UninstallStartedSchema = z.object({
  module: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
});

const UninstallCompletedSchema = z.object({
  module: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
});

const UninstallFailedSchema = z.object({
  module: z.string().min(1),
  startedAt: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  error: z.string(),
});

const SystemCreatedSchema = z.object({
  module: z.string().min(1),
  hostname: z.string().min(1),
  targetIp: z.string().min(1),
});

const SystemDestroyedSchema = SystemCreatedSchema;

export function emitDeployStarted(payload: DeployStartedPayload): void {
  DeployStartedSchema.parse(payload);
  emitBest(`deploy.started.${payload.module}`, payload);
}

export function emitDeployCompleted(payload: DeployCompletedPayload): void {
  DeployCompletedSchema.parse(payload);
  emitBest(`deploy.completed.${payload.module}`, payload);
}

export function emitDeployFailed(payload: DeployFailedPayload): void {
  DeployFailedSchema.parse(payload);
  emitBest(`deploy.failed.${payload.module}`, payload);
}

export function emitHealthCheckFailed(payload: HealthCheckFailedPayload): void {
  HealthCheckFailedSchema.parse(payload);
  emitBest(`health-check.failed.${payload.module}`, payload);
}

export function emitUninstallStarted(payload: UninstallStartedPayload): void {
  UninstallStartedSchema.parse(payload);
  emitBest(`uninstall.started.${payload.module}`, payload);
}

export function emitUninstallCompleted(payload: UninstallCompletedPayload): void {
  UninstallCompletedSchema.parse(payload);
  emitBest(`uninstall.completed.${payload.module}`, payload);
}

export function emitUninstallFailed(payload: UninstallFailedPayload): void {
  UninstallFailedSchema.parse(payload);
  emitBest(`uninstall.failed.${payload.module}`, payload);
}

/**
 * Emit `system.created.<module>` (D5). Last segment is the module id so
 * subscribers can fan out (`system.created.*`) or target one.
 */
export function emitSystemCreated(payload: SystemCreatedPayload): void {
  SystemCreatedSchema.parse(payload);
  emitBest(`system.created.${payload.module}`, payload);
}

/** Emit `system.destroyed.<module>` (D5). */
export function emitSystemDestroyed(payload: SystemDestroyedPayload): void {
  SystemDestroyedSchema.parse(payload);
  emitBest(`system.destroyed.${payload.module}`, payload);
}

/**
 * Emit `public_web.routes_changed` (ISS-0035). A coarse "the route table
 * changed, re-read it" signal: a consumer registered or unregistered a route,
 * so the public_web PROVIDER (caddy) should reconcile its running config from
 * web_routes. The provider subscribes via a manifest `subscriptions:` entry.
 * Best-effort — a failed emit never breaks register_route; the route is already
 * persisted in web_routes and the provider's next deploy reconciles it anyway.
 */
export function emitWebRoutesChanged(triggeredBy: string): void {
  emitBest('public_web.routes_changed', { triggeredBy });
}

/**
 * Open the bus, emit, close. Errors are caught and logged so a
 * misbehaving bus never wedges the caller. The empty-registry mode
 * skips bus-side payload validation; we validate above with our own
 * schemas before calling.
 */
function emitBest(type: string, payload: unknown): void {
  let bus: ReturnType<typeof openBus> | undefined;
  try {
    bus = openBus({ dbPath: getEventBusPath(), events: NO_SCHEMAS });
    bus.emitRaw(type, payload);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[celilo] failed to emit ${type}: ${msg}`);
  } finally {
    bus?.close();
  }
}
