CREATE TABLE `vmid_reservations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`vmid` integer NOT NULL,
	`reason` text NOT NULL,
	`reserved_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vmid_reservations_vmid_unique` ON `vmid_reservations` (`vmid`);