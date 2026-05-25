CREATE TABLE `aspect_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`module_id` text NOT NULL,
	`version` text NOT NULL,
	`scope_hash` text NOT NULL,
	`approved_at` integer DEFAULT (unixepoch()) NOT NULL,
	`approver` text,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `aspect_approvals_module_version` ON `aspect_approvals` (`module_id`,`version`);
--> statement-breakpoint
ALTER TABLE `machines` ADD `api_only` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `module_infrastructure` ADD `api_only` integer DEFAULT false NOT NULL;
