CREATE TABLE `web_routes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`slug` text NOT NULL,
	`module_id` text NOT NULL,
	`type` text NOT NULL,
	`path` text NOT NULL,
	`target_host` text,
	`target_port` integer,
	`websocket` integer DEFAULT false NOT NULL,
	`content_hash` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `web_routes_path_unique` ON `web_routes` (`path`);