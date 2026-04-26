-- Caddy hostname list refactor (CADDY_HOSTNAME_LIST design).
-- web_routes used to carry `subdomain` + `custom_domain` and a flat
-- unique index on `path`. The new model has a single `hostname` FQDN
-- and a (hostname, path) unique index. Phase 0 / no production users
-- means this is a destructive migration — modules repopulate routes
-- on their next deploy after the migration runs.
DROP TABLE IF EXISTS `web_routes`;
--> statement-breakpoint
CREATE TABLE `web_routes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`slug` text NOT NULL,
	`module_id` text NOT NULL,
	`type` text NOT NULL,
	`path` text NOT NULL,
	`hostname` text NOT NULL,
	`target_host` text,
	`target_port` integer,
	`websocket` integer DEFAULT false NOT NULL,
	`content_hash` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `web_routes_hostname_path_idx` ON `web_routes` (`hostname`,`path`);
