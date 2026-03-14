PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_capability_secrets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`capability_id` integer NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`encrypted_value` text,
	`iv` text,
	`auth_tag` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`capability_id`) REFERENCES `capabilities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_capability_secrets`("id", "capability_id", "name", "description", "encrypted_value", "iv", "auth_tag", "created_at", "updated_at") SELECT "id", "capability_id", "name", "description", "encrypted_value", "iv", "auth_tag", "created_at", "updated_at" FROM `capability_secrets`;--> statement-breakpoint
DROP TABLE `capability_secrets`;--> statement-breakpoint
ALTER TABLE `__new_capability_secrets` RENAME TO `capability_secrets`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `capability_secrets_capability_id_name_unique` ON `capability_secrets` (`capability_id`,`name`);