CREATE TABLE `module_systems` (
	`module_id` text NOT NULL,
	`name` text NOT NULL,
	`hostname` text NOT NULL,
	`ipv4_address` text NOT NULL,
	`zone` text NOT NULL,
	`infra_type` text NOT NULL,
	`machine_id` text,
	`service_id` text,
	`vmid` integer,
	`created_at` integer DEFAULT (unixepoch()) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch()) NOT NULL,
	PRIMARY KEY(`module_id`, `name`),
	FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`service_id`) REFERENCES `container_services`(`id`) ON UPDATE no action ON DELETE no action
);
