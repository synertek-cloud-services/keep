CREATE TABLE `timesheets` (
	`id` text PRIMARY KEY NOT NULL,
	`resource_id` text NOT NULL,
	`period_start` integer NOT NULL,
	`status` text NOT NULL,
	`submitted_at` integer,
	`approved_at` integer,
	`approved_by` text,
	`rejected_at` integer,
	`rejection_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`resource_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `timesheets_one_per_resource_period` ON `timesheets` (`resource_id`,`period_start`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_time_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`ticket_id` text,
	`resource_id` text NOT NULL,
	`contract_id` text,
	`contract_billing_model` text,
	`contract_rate_cents` integer,
	`duration_minutes` integer NOT NULL,
	`notes` text,
	`internal_notes` text,
	`work_date` integer NOT NULL,
	`start_at` integer,
	`end_at` integer,
	`billing_offset_minutes` integer DEFAULT 0 NOT NULL,
	`work_type_id` text,
	`resource_role_id` text,
	`work_type_name` text,
	`resource_role_name` text,
	`resource_role_rate_cents` integer,
	`minimum_billable_minutes` integer DEFAULT 0 NOT NULL,
	`billing_rounding_minutes` integer DEFAULT 0 NOT NULL,
	`billable_minutes` integer,
	`billable` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resource_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`contract_id`) REFERENCES `contracts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`work_type_id`) REFERENCES `work_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`resource_role_id`) REFERENCES `resource_roles`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_time_entries`("id", "ticket_id", "resource_id", "contract_id", "contract_billing_model", "contract_rate_cents", "duration_minutes", "notes", "internal_notes", "work_date", "start_at", "end_at", "billing_offset_minutes", "work_type_id", "resource_role_id", "work_type_name", "resource_role_name", "resource_role_rate_cents", "minimum_billable_minutes", "billing_rounding_minutes", "billable_minutes", "billable", "created_at") SELECT "id", "ticket_id", "resource_id", "contract_id", "contract_billing_model", "contract_rate_cents", "duration_minutes", "notes", "internal_notes", "work_date", "start_at", "end_at", "billing_offset_minutes", "work_type_id", "resource_role_id", "work_type_name", "resource_role_name", "resource_role_rate_cents", "minimum_billable_minutes", "billing_rounding_minutes", "billable_minutes", "billable", "created_at" FROM `time_entries`;--> statement-breakpoint
DROP TABLE `time_entries`;--> statement-breakpoint
ALTER TABLE `__new_time_entries` RENAME TO `time_entries`;--> statement-breakpoint
PRAGMA foreign_keys=ON;