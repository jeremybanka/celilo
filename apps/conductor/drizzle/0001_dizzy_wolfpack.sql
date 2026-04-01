ALTER TABLE `machines` ADD `role` text DEFAULT 'host' NOT NULL;--> statement-breakpoint
ALTER TABLE `machines` ADD `interfaces` text DEFAULT '[]' NOT NULL;