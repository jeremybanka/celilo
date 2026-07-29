CREATE TABLE `people` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`timezone` text NOT NULL,
	`quiet_hours_start` text,
	`quiet_hours_end` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `people_name_unique` ON `people` (`name`);--> statement-breakpoint
CREATE TABLE `routes` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`transport_module_id` text NOT NULL,
	`address` text NOT NULL,
	`severity_floor` text DEFAULT 'warning' NOT NULL,
	`can_ack` integer DEFAULT false NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`verified_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transport_module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `routes_person_id_transport_module_id_address_unique` ON `routes` (`person_id`,`transport_module_id`,`address`);--> statement-breakpoint
CREATE TABLE `escalation_policies` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`bypass_quiet_hours` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `escalation_policies_name_unique` ON `escalation_policies` (`name`);--> statement-breakpoint
CREATE TABLE `escalation_steps` (
	`policy_id` text NOT NULL,
	`step_index` integer NOT NULL,
	`route_id` text NOT NULL,
	`delay_minutes` integer NOT NULL,
	PRIMARY KEY(`policy_id`, `step_index`),
	FOREIGN KEY (`policy_id`) REFERENCES `escalation_policies`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`route_id`) REFERENCES `routes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `monitors` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`interval_minutes` integer NOT NULL,
	`severity` text DEFAULT 'critical' NOT NULL,
	`suppressible` integer DEFAULT true NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`escalation_policy_id` text,
	`last_run_at` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`escalation_policy_id`) REFERENCES `escalation_policies`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `monitors_kind_target_unique` ON `monitors` (`kind`,`target`);--> statement-breakpoint
CREATE TABLE `monitor_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`monitor_id` text NOT NULL,
	`ran_at` integer DEFAULT (unixepoch()) NOT NULL,
	`outcome` text NOT NULL,
	`error_message` text,
	FOREIGN KEY (`monitor_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `suppression_windows` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`scope_module_id` text NOT NULL,
	`started_at` integer DEFAULT (unixepoch()) NOT NULL,
	`ends_at` integer,
	FOREIGN KEY (`scope_module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`active_key` text,
	`monitor_id` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`severity` text NOT NULL,
	`first_fired_at` integer DEFAULT (unixepoch()) NOT NULL,
	`last_seen_at` integer DEFAULT (unixepoch()) NOT NULL,
	`grace_until` integer NOT NULL,
	`suppressed_by_alert_id` text,
	`suppressed_by_window_id` text,
	`unsuppressed_at` integer,
	`awaiting_confirmation` integer DEFAULT false NOT NULL,
	`acked_by` text,
	`acked_at` integer,
	`silenced_until` integer,
	`escalation_step` integer DEFAULT 0 NOT NULL,
	`next_escalation_at` integer,
	`deferred_until` integer,
	`deferred_route_id` text,
	`escalation_policy_id` text,
	`message` text NOT NULL,
	`details` text,
	`resolved_at` integer,
	FOREIGN KEY (`monitor_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`suppressed_by_window_id`) REFERENCES `suppression_windows`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`acked_by`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`deferred_route_id`) REFERENCES `routes`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`escalation_policy_id`) REFERENCES `escalation_policies`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `alerts_live_key_idx` ON `alerts` (`active_key`);--> statement-breakpoint
CREATE INDEX `alerts_key_idx` ON `alerts` (`key`);--> statement-breakpoint
CREATE TABLE `notification_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`route_id` text NOT NULL,
	`sent_at` integer DEFAULT (unixepoch()) NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	FOREIGN KEY (`route_id`) REFERENCES `routes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notification_deliveries_token_unique` ON `notification_deliveries` (`token`);
