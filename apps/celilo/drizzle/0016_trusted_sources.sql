CREATE TABLE `trusted_sources` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`firewall_ip` text NOT NULL,
	`subnet` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`registered_by` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `trusted_sources_unique_idx` ON `trusted_sources` (`firewall_ip`,`subnet`);
