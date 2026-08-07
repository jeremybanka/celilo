-- Replace `dns_registrations.consumer_module_id` with a consumer SET.
--
-- The column was overwritten by every re-assert, and it is not a label: the
-- FK cascade on it decides when a LIVE record is forgotten. Recovering the
-- fleet with `run-hook caddy on_install` re-attributed auth.lunacycle.net,
-- buildyourowninternet.dev, dj-incarnadine.org and peterbanka.org to caddy,
-- so removing caddy would have cascade-deleted registrations that authentik
-- and the site modules still serve. Keep-first has the mirror failure: if
-- module A introduces a name and B later needs it too, removing A drops the
-- row out from under B. Both encode a single owner where there may be several.
--
-- With a set, the row survives until its LAST consumer is removed — which is
-- also the only basis on which "can this record be deleted at the registrar?"
-- could ever be answered. See design.md D5.
--
-- Existing rows are seeded from the single value they carry. The pre-recovery
-- attribution for the four names above is NOT recoverable — it was overwritten
-- in place before this migration existed. Seeding preserves what the table
-- actually holds rather than pretending to reconstruct what it used to.
--
-- Order matters: `dns_registrations` is rebuilt (SQLite refuses to drop a
-- column named in a FOREIGN KEY clause) and `foreign_keys` is ON, so a child
-- table created before the rebuild would be cascade-emptied by the DROP.
-- The seed is parked in an FK-free scratch table across it.

CREATE TABLE `__dns_consumer_seed` (
	`registration_id` integer NOT NULL,
	`module_id` text NOT NULL,
	`first_seen_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__dns_consumer_seed` SELECT `id`, `consumer_module_id`, `registered_at` FROM `dns_registrations`;
--> statement-breakpoint
CREATE TABLE `__new_dns_registrations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider_module_id` text NOT NULL,
	`fqdn` text NOT NULL,
	`registered_at` integer DEFAULT (unixepoch()) NOT NULL,
	`refreshed_at` integer,
	FOREIGN KEY (`provider_module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_dns_registrations` SELECT `id`, `provider_module_id`, `fqdn`, `registered_at`, `refreshed_at` FROM `dns_registrations`;--> statement-breakpoint
DROP TABLE `dns_registrations`;--> statement-breakpoint
ALTER TABLE `__new_dns_registrations` RENAME TO `dns_registrations`;--> statement-breakpoint
CREATE UNIQUE INDEX `dns_registrations_provider_fqdn_idx` ON `dns_registrations` (`provider_module_id`,`fqdn`);
--> statement-breakpoint
CREATE TABLE `dns_registration_consumers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`registration_id` integer NOT NULL,
	`module_id` text NOT NULL,
	`first_seen_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`registration_id`) REFERENCES `dns_registrations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dns_registration_consumers_unique_idx` ON `dns_registration_consumers` (`registration_id`,`module_id`);
--> statement-breakpoint
INSERT INTO `dns_registration_consumers` (`registration_id`, `module_id`, `first_seen_at`)
	SELECT `registration_id`, `module_id`, `first_seen_at` FROM `__dns_consumer_seed`
	WHERE `module_id` IN (SELECT `id` FROM `modules`);
--> statement-breakpoint
DROP TABLE `__dns_consumer_seed`;
