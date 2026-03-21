ALTER TABLE `container_services` ADD `service_id` text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `container_services_service_id_unique` ON `container_services` (`service_id`);