CREATE TABLE `enrollment_request` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`source_enrollment_id` text,
	`program_code` text,
	`school_year_start` integer NOT NULL,
	`semester` integer NOT NULL,
	`year_level` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`requested_at` integer NOT NULL,
	`result_enrollment_id` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_enrollment_id`) REFERENCES `enrollment`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`program_code`) REFERENCES `program`(`code`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`result_enrollment_id`) REFERENCES `enrollment`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `enrollment_request_pending_user_unique` ON `enrollment_request` (`user_id`) WHERE "enrollment_request"."status" = 'pending';--> statement-breakpoint
-- Preserve request history. The previous flow did not capture a selected program.
WITH previous_requests AS (
	SELECT
		e.*,
		s.user_id,
		s.enrollment_id AS current_enrollment_id,
		c.semesters,
		(
			SELECT next.id
			FROM enrollment next
			WHERE next.student_id = e.student_id AND next.id <> e.id AND next.status <> 'voided'
				AND next.enrolled_at >= e.enrollment_requested_at
				AND (next.school_year_start, next.semester) > (e.school_year_start, e.semester)
			ORDER BY next.school_year_start, next.semester, next.enrolled_at, next.id
			LIMIT 1
		) AS result_id
	FROM enrollment e
	JOIN student s ON s.id = e.student_id
	JOIN curriculum c ON c.id = e.curriculum_id
	WHERE e.enrollment_requested_at IS NOT NULL
)
INSERT INTO `enrollment_request` (
	`id`, `user_id`, `source_enrollment_id`, `school_year_start`, `semester`, `year_level`, `requested_at`, `status`, `result_enrollment_id`
)
SELECT
	lower(hex(randomblob(16))),
	user_id,
	id,
	school_year_start + (semester >= semesters),
	CASE WHEN semester >= semesters THEN 1 ELSE semester + 1 END,
	year_level + (semester >= semesters),
	enrollment_requested_at,
	CASE
		WHEN id = current_enrollment_id AND status = 'completed' AND finalized_grades = 1 AND submitted_clearance = 1 THEN 'pending'
		WHEN id IS NOT current_enrollment_id AND result_id IS NOT NULL THEN 'enrolled'
		ELSE 'cancelled'
	END,
	CASE WHEN id = current_enrollment_id THEN NULL ELSE result_id END
FROM previous_requests;
--> statement-breakpoint
ALTER TABLE `enrollment` DROP COLUMN `enrollment_requested_at`;
