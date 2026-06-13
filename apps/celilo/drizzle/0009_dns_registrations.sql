CREATE TABLE `dns_registrations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider_module_id` text NOT NULL,
	`consumer_module_id` text NOT NULL,
	`fqdn` text NOT NULL,
	`ip` text,
	`registered_at` integer DEFAULT (unixepoch()) NOT NULL,
	`refreshed_at` integer,
	FOREIGN KEY (`provider_module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`consumer_module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dns_registrations_provider_fqdn_idx` ON `dns_registrations` (`provider_module_id`,`fqdn`);
