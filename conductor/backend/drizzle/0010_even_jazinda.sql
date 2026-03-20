CREATE TABLE `container_services` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`provider_name` text NOT NULL,
	`zones` text NOT NULL,
	`api_credentials_encrypted` text NOT NULL,
	`provider_config` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `machines` (
	`id` text PRIMARY KEY NOT NULL,
	`hostname` text NOT NULL,
	`zone` text NOT NULL,
	`ip_address` text NOT NULL,
	`ssh_user` text NOT NULL,
	`ssh_key_encrypted` text NOT NULL,
	`hardware` text NOT NULL,
	`assigned_plugin_ids` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `plugin_infrastructure` (
	`id` text PRIMARY KEY NOT NULL,
	`plugin_id` text NOT NULL,
	`infrastructure_type` text NOT NULL,
	`machine_id` text,
	`service_id` text,
	`container_metadata` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`plugin_id`) REFERENCES `plugins`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`service_id`) REFERENCES `container_services`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_plugin_integrity` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plugin_id` text NOT NULL,
	`checksums` text NOT NULL,
	`signature` text,
	`imported_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`plugin_id`) REFERENCES `plugins`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_plugin_integrity`("id", "plugin_id", "checksums", "signature", "imported_at", "updated_at") SELECT "id", "plugin_id", "checksums", "signature", "imported_at", "updated_at" FROM `plugin_integrity`;--> statement-breakpoint
DROP TABLE `plugin_integrity`;--> statement-breakpoint
ALTER TABLE `__new_plugin_integrity` RENAME TO `plugin_integrity`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `plugin_integrity_plugin_id_unique` ON `plugin_integrity` (`plugin_id`);