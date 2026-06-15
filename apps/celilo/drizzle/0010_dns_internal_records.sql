CREATE TABLE `dns_internal_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider_module_id` text NOT NULL,
	`consumer_module_id` text NOT NULL,
	`host` text NOT NULL,
	`ip` text NOT NULL,
	`registered_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`provider_module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`consumer_module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dns_internal_records_provider_host_idx` ON `dns_internal_records` (`provider_module_id`,`host`);
