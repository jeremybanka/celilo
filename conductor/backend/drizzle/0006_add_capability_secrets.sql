CREATE TABLE `capability_secrets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`capability_id` integer NOT NULL,
	`name` text NOT NULL,
	`encrypted_value` text NOT NULL,
	`iv` text NOT NULL,
	`auth_tag` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`capability_id`) REFERENCES `capabilities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `capability_secrets_capability_id_name_unique` ON `capability_secrets` (`capability_id`,`name`);
