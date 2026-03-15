PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_plugin_integrity` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plugin_id` text NOT NULL,
	`checksums` text NOT NULL,
	`signature` text,
	`imported_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`plugin_id`) REFERENCES `plugins`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_plugin_integrity`("id", "plugin_id", "checksums", "signature", "imported_at", "updated_at") SELECT "id", "plugin_id", "checksums", "signature", "imported_at", "updated_at" FROM `plugin_integrity`;--> statement-breakpoint
DROP TABLE `plugin_integrity`;--> statement-breakpoint
ALTER TABLE `__new_plugin_integrity` RENAME TO `plugin_integrity`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `plugin_integrity_plugin_id_unique` ON `plugin_integrity` (`plugin_id`);
