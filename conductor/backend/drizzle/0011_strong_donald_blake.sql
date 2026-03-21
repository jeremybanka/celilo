ALTER TABLE `container_services` ADD `verified` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `container_services` ADD `verified_at` integer;--> statement-breakpoint
ALTER TABLE `container_services` ADD `verification_error` text;