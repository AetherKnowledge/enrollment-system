CREATE TABLE `enrollment_drop_details` (
	`enrollment_id` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	`notes` text,
	FOREIGN KEY (`enrollment_id`) REFERENCES `enrollment`(`id`) ON UPDATE no action ON DELETE cascade
);
