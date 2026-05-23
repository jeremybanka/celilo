CREATE TABLE `module_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`module_id` text NOT NULL,
	`operation` text NOT NULL,
	`status` text DEFAULT 'in_progress' NOT NULL,
	`pid` integer NOT NULL,
	`started_at` integer DEFAULT (unixepoch()) NOT NULL,
	`completed_at` integer,
	`error_message` text
);
--> statement-breakpoint
CREATE INDEX `module_operations_status_idx` ON `module_operations` (`status`, `operation`);
