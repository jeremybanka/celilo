CREATE TABLE `port_forwards` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`firewall_ip` text NOT NULL,
	`internal_ip` text NOT NULL,
	`port` integer NOT NULL,
	`protocol` text NOT NULL,
	`ingress_ip` text,
	`description` text DEFAULT '' NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `port_forwards_unique_idx` ON `port_forwards` (`firewall_ip`,`internal_ip`,`port`,`protocol`,`ingress_ip`);
