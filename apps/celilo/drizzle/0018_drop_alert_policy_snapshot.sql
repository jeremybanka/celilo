-- Drop `alerts.escalation_policy_id`.
--
-- The escalation policy was copied onto each alert when the alert was created,
-- and the sweep resolved it from that copy. An operator assigning a policy to a
-- monitor therefore changed nothing for any alert that was ALREADY firing —
-- which is the only situation in which anyone runs `escalation-policy assign`.
-- The policy now lives only on the monitor and is resolved on every sweep.
--
-- Table rebuild rather than DROP COLUMN: SQLite refuses to drop a column named
-- in a FOREIGN KEY clause.

CREATE TABLE `__new_alerts` (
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
	`message` text NOT NULL,
	`details` text,
	`resolved_at` integer,
	FOREIGN KEY (`monitor_id`) REFERENCES `monitors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`suppressed_by_window_id`) REFERENCES `suppression_windows`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`acked_by`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`deferred_route_id`) REFERENCES `routes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_alerts` SELECT `id`, `key`, `active_key`, `monitor_id`, `state`, `severity`, `first_fired_at`, `last_seen_at`, `grace_until`, `suppressed_by_alert_id`, `suppressed_by_window_id`, `unsuppressed_at`, `awaiting_confirmation`, `acked_by`, `acked_at`, `silenced_until`, `escalation_step`, `next_escalation_at`, `deferred_until`, `deferred_route_id`, `message`, `details`, `resolved_at` FROM `alerts`;--> statement-breakpoint
DROP TABLE `alerts`;--> statement-breakpoint
ALTER TABLE `__new_alerts` RENAME TO `alerts`;--> statement-breakpoint
CREATE UNIQUE INDEX `alerts_live_key_idx` ON `alerts` (`active_key`);--> statement-breakpoint
CREATE INDEX `alerts_key_idx` ON `alerts` (`key`);
