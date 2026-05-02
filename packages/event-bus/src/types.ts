export type DeliveryStatus =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'abandoned';

export interface BusEvent<TType extends string = string, TPayload = unknown> {
  id: number;
  type: TType;
  payload: TPayload;
  emittedAt: number;
  emittedBy: string | null;
  dedupKey: string | null;
  replyTo: string | null;
  replyFor: number | null;
}

export interface Subscriber {
  id: number;
  name: string;
  pattern: string;
  likePattern: string;
  segmentCount: number;
  handler: string;
  maxAttempts: number;
  timeoutMs: number;
  registeredAt: number;
  registeredBy: string | null;
}

export interface Delivery {
  eventId: number;
  subscriberId: number;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  lastError: string | null;
}

export interface DispatcherHeartbeat {
  dispatcherId: string;
  lastHeartbeat: number;
  startedAt: number;
  pid: number;
  version: string | null;
}

export interface BusHealth {
  status: 'healthy' | 'recovering' | 'stuck' | 'no_dispatcher';
  lastHeartbeatAgeMs: number | null;
  stuckRunningCount: number;
  oldestPendingAgeMs: number | null;
}

export interface EmitOptions {
  dedupKey?: string;
  emittedBy?: string;
  replyTo?: string;
  replyFor?: number;
}

export interface SubscribeOptions {
  name: string;
  pattern: string;
  handler: string;
  maxAttempts?: number;
  timeoutMs?: number;
  registeredBy?: string;
}

export interface QueryOptions {
  timeoutMs?: number;
  expect?: 'first' | 'all' | { count: number };
  emittedBy?: string;
}

export interface DispatcherOptions {
  pollIntervalMs?: number;
  concurrency?: number;
  staleHandlerMultiplier?: number;
  haltOnRecovery?: boolean;
}

export interface RetentionOptions {
  eventsRetentionDays?: number;
  failedRetentionDays?: number;
}
