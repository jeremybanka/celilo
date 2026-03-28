CREATE TABLE `capabilities` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`module_id` text NOT NULL,
	`capability_name` text NOT NULL,
	`version` text NOT NULL,
	`data` text NOT NULL,
	`zones` text,
	`registered_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `capability_secrets` (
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
CREATE UNIQUE INDEX `capability_secrets_capability_id_name_unique` ON `capability_secrets` (`capability_id`,`name`);--> statement-breakpoint
CREATE TABLE `container_services` (
	`id` text PRIMARY KEY NOT NULL,
	`service_id` text NOT NULL,
	`name` text NOT NULL,
	`provider_name` text NOT NULL,
	`zones` text NOT NULL,
	`api_credentials_encrypted` text NOT NULL,
	`provider_config` text NOT NULL,
	`verified` integer DEFAULT false NOT NULL,
	`verified_at` integer,
	`verification_error` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `container_services_service_id_unique` ON `container_services` (`service_id`);--> statement-breakpoint
CREATE TABLE `ip_allocations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`module_id` text NOT NULL,
	`vmid` integer NOT NULL,
	`container_ip` text NOT NULL,
	`zone` text NOT NULL,
	`allocated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ip_allocations_vmid_unique` ON `ip_allocations` (`vmid`);--> statement-breakpoint
CREATE UNIQUE INDEX `ip_allocations_container_ip_unique` ON `ip_allocations` (`container_ip`);--> statement-breakpoint
CREATE TABLE `ip_reservations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ip_start` text NOT NULL,
	`ip_end` text,
	`zone` text NOT NULL,
	`reason` text NOT NULL,
	`reserved_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `machines` (
	`id` text PRIMARY KEY NOT NULL,
	`hostname` text NOT NULL,
	`zone` text NOT NULL,
	`ip_address` text NOT NULL,
	`ssh_user` text NOT NULL,
	`ssh_key_encrypted` text NOT NULL,
	`hardware` text NOT NULL,
	`assigned_module_ids` text DEFAULT '[]' NOT NULL,
	`earmarked_module` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `module_builds` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`module_id` text NOT NULL,
	`version` text NOT NULL,
	`built_at` integer DEFAULT (unixepoch()) NOT NULL,
	`artifacts` text NOT NULL,
	`environment` text,
	`status` text NOT NULL,
	`build_log` text,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `module_configs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`module_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`value_json` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `module_configs_module_id_key_unique` ON `module_configs` (`module_id`,`key`);--> statement-breakpoint
CREATE TABLE `module_infrastructure` (
	`id` text PRIMARY KEY NOT NULL,
	`module_id` text NOT NULL,
	`infrastructure_type` text NOT NULL,
	`machine_id` text,
	`service_id` text,
	`container_metadata` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`service_id`) REFERENCES `container_services`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `module_integrity` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`module_id` text NOT NULL,
	`checksums` text NOT NULL,
	`signature` text,
	`imported_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `module_integrity_module_id_unique` ON `module_integrity` (`module_id`);--> statement-breakpoint
CREATE TABLE `modules` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`version` text NOT NULL,
	`description` text,
	`state` text DEFAULT 'IMPORTED' NOT NULL,
	`manifest_data` text NOT NULL,
	`source_path` text NOT NULL,
	`imported_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	`error_message` text
);
--> statement-breakpoint
CREATE TABLE `secrets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`module_id` text NOT NULL,
	`name` text NOT NULL,
	`encrypted_value` text NOT NULL,
	`iv` text NOT NULL,
	`auth_tag` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `system_config` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`description` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `system_config_key_unique` ON `system_config` (`key`);--> statement-breakpoint
CREATE TABLE `system_secrets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`encrypted_value` text NOT NULL,
	`iv` text NOT NULL,
	`auth_tag` text NOT NULL,
	`description` text,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `system_secrets_key_unique` ON `system_secrets` (`key`);--> statement-breakpoint
CREATE TABLE `vmid_reservations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`vmid` integer NOT NULL,
	`reason` text NOT NULL,
	`reserved_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vmid_reservations_vmid_unique` ON `vmid_reservations` (`vmid`);