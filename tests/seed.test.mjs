import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { migrationConfigThrough } from './migration-config.mjs';

const require = createRequire(import.meta.url);
function loadModule(filename, dependencies = {}) {
	const source = readFileSync(new URL('../' + filename, import.meta.url), 'utf8');
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	});
	const exports = {};
	new Function('require', 'exports', outputText)((id) => dependencies[id] ?? require(id), exports);
	return exports;
}
const { Role } = loadModule('src/lib/Roles.ts');
const email = loadModule('src/lib/email.ts');
const schema = loadModule('src/lib/schema.ts', {
	'#lib/Roles.js': { Role },
	'./email': email
});
const { seedAcademicData } = loadModule('src/lib/server/db/seed-data.ts', {
	'../../schema.ts': schema,
	'#lib/Roles.js': { Role }
});

function fixture(t) {
	const sqlite = new Database(':memory:');
	t.after(() => sqlite.close());
	const db = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder: 'drizzle' });
	sqlite.exec(
		"INSERT INTO user(id,name,first_name,last_name,email,role) VALUES ('fixture-teacher','Fixture Teacher','Fixture','Teacher','fixture-teacher@example.invalid','teacher');"
	);
	sqlite.pragma('foreign_keys = ON');
	return { sqlite, db };
}
function academicRows(db) {
	return [
		schema.program,
		schema.subject,
		schema.curriculum,
		schema.curriculumSubject,
		schema.curriculumPrerequisite,
		schema.studentData
	].map((table) => db.select().from(table).all());
}

test('seeded migration preserves existing settings, retries safely, and can roll back', (t) => {
	const sqlite = new Database(':memory:');
	t.after(() => sqlite.close());
	migrate(drizzle(sqlite), migrationConfigThrough(t, 19));
	sqlite.exec("INSERT INTO system_settings (id, sender_name) VALUES (1, 'Existing school')");
	const before = sqlite.prepare('SELECT * FROM system_settings WHERE id = 1').get();
	const config = migrationConfigThrough(t, 20);
	migrate(drizzle(sqlite), config);
	assert.deepEqual(sqlite.prepare('SELECT * FROM system_settings WHERE id = 1').get(), {
		...before,
		seeded: 0
	});
	sqlite.exec('UPDATE system_settings SET seeded = 1 WHERE id = 1');
	migrate(drizzle(sqlite), config);
	assert.equal(sqlite.prepare('SELECT seeded FROM system_settings WHERE id = 1').get().seeded, 1);
	sqlite.exec(readFileSync('drizzle/rollback/0020_seeded_flag.sql', 'utf8'));
	assert.deepEqual(sqlite.prepare('SELECT * FROM system_settings WHERE id = 1').get(), before);
	migrate(drizzle(sqlite), config);
	assert.deepEqual(sqlite.prepare('SELECT * FROM system_settings WHERE id = 1').get(), {
		...before,
		seeded: 0
	});
});

test('seed creates linked catalog data and active curricula without student accounts or enrollments', (t) => {
	const { db, sqlite } = fixture(t);
	assert.deepEqual(seedAcademicData(db, 'fixture-teacher'), {
		programs: 3,
		subjects: 49,
		curricula: 3,
		students: 0
	});
	const curricula = db.select().from(schema.curriculum).all();
	const entries = db.select().from(schema.curriculumSubject).all();
	const programs = db.select().from(schema.program).all();
	for (const curriculum of curricula) {
		assert.ok(curriculum.publishedAt instanceof Date);
		assert.equal(
			programs.find((program) => program.code === curriculum.programCode).activeCurriculumId,
			curriculum.id
		);
	}
	assert.equal(entries.length, 77);
	for (const entry of entries) {
		const curriculum = curricula.find((record) => record.id === entry.curriculumId);
		assert.ok(entry.yearLevel >= 1 && entry.yearLevel <= curriculum.yearLevels);
		assert.ok(entry.semester >= 1 && entry.semester <= curriculum.semesters);
		assert.ok(entry.units > 0);
	}
	const students = db.select().from(schema.studentData).all();
	assert.equal(students.length, 0);
	assert.equal(db.select().from(schema.user).all().length, 1);
	assert.equal(sqlite.prepare('SELECT count(*) n FROM enrollment').get().n, 0);
	assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
	sqlite.exec('UPDATE program SET active_curriculum_id=NULL');
	assert.deepEqual(seedAcademicData(db, 'fixture-teacher'), {
		programs: 0,
		subjects: 0,
		curricula: 0,
		students: 0
	});
	assert.ok(
		db
			.select()
			.from(schema.program)
			.all()
			.every((program) => program.activeCurriculumId === null)
	);
});

test('seed reuses existing catalog IDs and preserves edited and published records on reruns', (t) => {
	const { db, sqlite } = fixture(t);
	db.insert(schema.program)
		.values({ id: 'existing-program', code: 'BSIS', name: 'Custom program' })
		.run();
	db.insert(schema.subject)
		.values({ id: 'existing-subject', code: 'IS101', name: 'Custom subject' })
		.run();
	assert.deepEqual(seedAcademicData(db, 'fixture-teacher'), {
		programs: 2,
		subjects: 48,
		curricula: 3,
		students: 0
	});
	assert.ok(
		db
			.select()
			.from(schema.curriculum)
			.all()
			.some((row) => row.programCode === 'BSIS')
	);
	assert.ok(
		db
			.select()
			.from(schema.curriculumSubject)
			.all()
			.some((row) => row.subjectId === 'existing-subject' && row.subjectName === 'Custom subject')
	);
	sqlite.exec(
		"UPDATE curriculum SET published_at = 1234; DELETE FROM curriculum_subject WHERE subject_id = 'existing-subject'; UPDATE student SET address = 'Edited address';"
	);
	const before = academicRows(db);
	assert.deepEqual(seedAcademicData(db, 'fixture-teacher'), {
		programs: 0,
		subjects: 0,
		curricula: 0,
		students: 0
	});
	assert.deepEqual(academicRows(db), before);
});

test('seed rolls back academic inserts when curriculum activation fails', (t) => {
	const { db, sqlite } = fixture(t);
	sqlite.exec(
		"CREATE TRIGGER reject_seed BEFORE UPDATE OF active_curriculum_id ON program BEGIN SELECT RAISE(ABORT, 'test failure'); END;"
	);
	assert.throws(() => seedAcademicData(db, 'fixture-teacher'), /test failure/);
	assert.ok(academicRows(db).every((rows) => rows.length === 0));
});

test('sample prerequisites exist in earlier terms for every curriculum and reruns preserve rule edits', (t) => {
	const { db, sqlite } = fixture(t);
	seedAcademicData(db, 'fixture-teacher');
	const curricula = db.select().from(schema.curriculum).all();
	const entries = db.select().from(schema.curriculumSubject).all();
	const rules = db.select().from(schema.curriculumPrerequisite).all();
	assert.ok(rules.length >= 30);
	for (const curriculum of curricula) {
		const placements = new Map(
			entries
				.filter((entry) => entry.curriculumId === curriculum.id)
				.map((entry) => [entry.subjectId, entry])
		);
		for (const rule of rules.filter((rule) => rule.curriculumId === curriculum.id)) {
			const dependent = placements.get(rule.subjectId);
			if (!dependent) continue;
			const prerequisite = placements.get(rule.prerequisiteId);
			assert.ok(prerequisite, `Prerequisite missing from ${curriculum.programCode}`);
			assert.ok(
				prerequisite.yearLevel < dependent.yearLevel ||
					(prerequisite.yearLevel === dependent.yearLevel &&
						prerequisite.semester < dependent.semester),
				`Prerequisite must precede dependent in ${curriculum.programCode}`
			);
		}
	}
	sqlite.exec('DELETE FROM curriculum_prerequisite');
	seedAcademicData(db, 'fixture-teacher');
	assert.deepEqual(db.select().from(schema.curriculumPrerequisite).all(), []);
});

test('seed CLI can add a teacher and an unenrolled student without changing existing data', () => {
	const directory = mkdtempSync(path.join(tmpdir(), 'enrollment-seed-test-'));
	const filename = path.join(directory, 'seed.sqlite');
	let sqlite;
	try {
		sqlite = new Database(filename);
		migrate(drizzle(sqlite, { schema }), { migrationsFolder: 'drizzle' });
		sqlite.close();
		sqlite = undefined;
		const env = {
			...process.env,
			DATABASE_URL: filename,
			ORIGIN: 'http://localhost:5173',
			BETTER_AUTH_SECRET: 'seed-test-secret-for-local-testing-only',
			INITIAL_ADMIN_EMAIL: ' Seed.Admin@example.com ',
			INITIAL_ADMIN_PASSWORD: 'SeedTestPassword123',
			INITIAL_TEACHER_EMAIL: 'seed.admin@example.com',
			INITIAL_TEACHER_PASSWORD: '',
			INITIAL_STUDENT_EMAIL: '',
			INITIAL_STUDENT_PASSWORD: 'UnusedStudentPassword123'
		};
		const runSeed = () =>
			execFileSync(
				process.execPath,
				[require.resolve('tsx/cli'), path.resolve('src/lib/server/db/seed.ts')],
				{ env, encoding: 'utf8', timeout: 30000 }
			);
		assert.match(runSeed(), /No enrollments created/);
		sqlite = new Database(filename);
		assert.equal(sqlite.prepare('SELECT seeded FROM system_settings WHERE id = 1').get().seeded, 1);
		assert.equal(sqlite.prepare('SELECT count(*) AS count FROM user').get().count, 1);
		sqlite.exec("UPDATE user SET name = 'Edited admin', role = 'student', setup_complete = 0;");
		sqlite.close();
		sqlite = undefined;

		env.INITIAL_TEACHER_EMAIL = ' Seed.Teacher@example.com ';
		env.INITIAL_TEACHER_PASSWORD = 'TeacherTestPassword123';
		env.INITIAL_STUDENT_EMAIL = ' Seed.Student@example.com ';
		env.INITIAL_STUDENT_PASSWORD = 'StudentTestPassword123';
		const backfill = runSeed();
		assert.match(backfill, /Created teacher user successfully/);
		assert.match(backfill, /Created test student without an enrollment/);
		assert.match(backfill, /Database already seeded; skipping/);
		assert.doesNotMatch(backfill, /Added|Seeding complete/);
		assert.doesNotMatch(runSeed(), /Created teacher user successfully|Created test student/);

		sqlite = new Database(filename, { readonly: true });
		const users = sqlite
			.prepare('SELECT email, name, role, setup_complete FROM user ORDER BY email')
			.all();
		assert.deepEqual(users, [
			{ email: 'seed.admin@example.com', name: 'Edited admin', role: 'student', setup_complete: 0 },
			{
				email: 'seed.student@example.com',
				name: 'Enrollment Test Student',
				role: 'student',
				setup_complete: 1
			},
			{
				email: 'seed.teacher@example.com',
				name: 'Seed Teacher',
				role: 'teacher',
				setup_complete: 1
			}
		]);
		assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM student').get().count, 1);
		assert.equal(sqlite.prepare('SELECT enrollment_id FROM student').get().enrollment_id, null);
		assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM enrollment').get().count, 0);
		assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM account').get().count, 3);
		assert.ok(
			sqlite
				.prepare(
					"SELECT account.password FROM account JOIN user ON user.id = account.user_id WHERE user.email = 'seed.student@example.com' AND account.provider_id = 'credential'"
				)
				.get().password
		);
		assert.ok(
			sqlite
				.prepare(
					`
			SELECT account.password FROM account JOIN user ON user.id = account.user_id
			WHERE user.role = 'teacher' AND account.provider_id = 'credential'
		`
				)
				.get().password
		);
		assert.equal(
			sqlite.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name='applicant'").get()
				.count,
			0
		);
		assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
	} finally {
		sqlite?.close();
		for (const suffix of ['', '-wal', '-shm', '-journal'])
			rmSync(filename + suffix, { force: true });
		rmdirSync(directory);
	}
});
