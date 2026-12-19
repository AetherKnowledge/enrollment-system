CREATE TEMP TABLE __0043_subject_teacher_guard (subject_count integer CONSTRAINT reset_subject_data_before_migrating CHECK(subject_count=0));
--> statement-breakpoint
INSERT INTO __0043_subject_teacher_guard SELECT count(*) FROM curriculum_subject;
--> statement-breakpoint
INSERT INTO __0043_subject_teacher_guard SELECT count(*) FROM enrollment_subject;
--> statement-breakpoint
DROP TABLE __0043_subject_teacher_guard;
--> statement-breakpoint
ALTER TABLE `curriculum_subject` ADD `teacher_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE RESTRICT;
--> statement-breakpoint
ALTER TABLE `enrollment_subject` ADD `teacher_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE RESTRICT;
