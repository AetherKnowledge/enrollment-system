-- Revert application code first. Preserve any assigned teachers by refusing a lossy rollback.
BEGIN IMMEDIATE;
CREATE TEMP TABLE __0043_rollback_guard (violations integer NOT NULL CHECK(violations=0));
INSERT INTO __0043_rollback_guard SELECT count(*) FROM __drizzle_migrations WHERE created_at>1797645799396;
INSERT INTO __0043_rollback_guard SELECT count(*) FROM curriculum_subject WHERE teacher_id IS NOT NULL;
INSERT INTO __0043_rollback_guard SELECT count(*) FROM enrollment_subject WHERE teacher_id IS NOT NULL;
DROP TABLE __0043_rollback_guard;
ALTER TABLE enrollment_subject DROP COLUMN teacher_id;
ALTER TABLE curriculum_subject DROP COLUMN teacher_id;
DELETE FROM __drizzle_migrations WHERE created_at=1797645799396;
COMMIT;
