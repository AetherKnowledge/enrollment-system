ALTER TABLE `enrollment_subject` ADD COLUMN `result` text
	CONSTRAINT `enrollment_subject_result_valid`
	CHECK (`result` IS NULL OR (`result` IN ('dropped', 'withdrawn') AND `grade` IS NULL));
