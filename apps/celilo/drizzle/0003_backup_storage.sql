CREATE TABLE `backup_storages` (
	`id` text PRIMARY KEY NOT NULL,
	`storage_id` text NOT NULL,
	`name` text NOT NULL,
	`provider_name` text NOT NULL,
	`credentials_encrypted` text NOT NULL,
	`provider_config` text NOT NULL,
	`verified` integer DEFAULT false NOT NULL,
	`verified_at` integer,
	`verification_error` text,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `backup_storages_storage_id_unique` ON `backup_storages` (`storage_id`);
--> statement-breakpoint
CREATE TABLE `backups` (
	`id` text PRIMARY KEY NOT NULL,
	`module_id` text REFERENCES `modules`(`id`) ON DELETE set null,
	`storage_id` text NOT NULL REFERENCES `backup_storages`(`id`),
	`storage_path` text NOT NULL,
	`backup_type` text NOT NULL,
	`module_version` text,
	`schema_version` text,
	`size_bytes` integer,
	`metadata` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'in_progress' NOT NULL,
	`error_message` text,
	`started_at` integer DEFAULT (unixepoch()) NOT NULL,
	`completed_at` integer
);
