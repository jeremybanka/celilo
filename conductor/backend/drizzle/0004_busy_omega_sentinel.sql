CREATE TABLE `ip_allocations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plugin_id` text NOT NULL,
	`vmid` integer NOT NULL,
	`container_ip` text NOT NULL,
	`zone` text NOT NULL,
	`allocated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`plugin_id`) REFERENCES `plugins`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ip_allocations_vmid_unique` ON `ip_allocations` (`vmid`);--> statement-breakpoint
CREATE UNIQUE INDEX `ip_allocations_container_ip_unique` ON `ip_allocations` (`container_ip`);--> statement-breakpoint
CREATE TABLE `ip_reservations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ip_start` text NOT NULL,
	`ip_end` text,
	`zone` text NOT NULL,
	`reason` text NOT NULL,
	`reserved_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `plugin_builds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plugin_id` text NOT NULL,
	`version` text NOT NULL,
	`built_at` integer DEFAULT (unixepoch()) NOT NULL,
	`artifacts` text NOT NULL,
	`environment` text,
	`status` text NOT NULL,
	`build_log` text,
	FOREIGN KEY (`plugin_id`) REFERENCES `plugins`(`id`) ON UPDATE no action ON DELETE cascade
);
