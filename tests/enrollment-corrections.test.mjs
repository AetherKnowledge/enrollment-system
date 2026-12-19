import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { error, isHttpError } from '@sveltejs/kit';
import ts from 'typescript';
import { migrationConfigThrough } from './migration-config.mjs';

const require = createRequire(import.meta.url);
function load(file, dependencies = {}) {
	const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	});
	const exports = {};
	new Function('require', 'exports', outputText)(
		(id) =>
			dependencies[id] ??
			(id === '#lib/server/clearance-settings.js'
				? load('src/lib/server/clearance-settings.ts', { '#lib/schema.js': schema })
				: require(id)),
		exports
	);
	return exports;
}
const roles = load('src/lib/Roles.ts');
const schema = load('src/lib/schema.ts', {
	'#lib/Roles.js': roles,
	'./email': load('src/lib/email.ts')
});
const templates = load('src/lib/server/email/templates.ts', {
	'./html': load('src/lib/server/email/html.ts'),
	'./theme': load('src/lib/server/email/theme.ts', {
		'../../../routes/layout.css?raw': readFileSync('src/routes/layout.css', 'utf8')
	})
});
const admin = { id: 'admin', name: 'Administrator', role: 'admin' };
const registrar = { id: 'registrar', name: 'Registrar', role: 'registrar' };
const url = 'https://school.example/user/enrollment';
const rejects = (status, message) => (cause) =>
	isHttpError(cause) &&
	cause.status === status &&
	(!message || cause.body.message.includes(message));

test('corrections enforce every prerequisite using only this student’s earlier valid attempts', (t) => {
	const f = fixture(t);
	f.sqlite.exec(`
		INSERT INTO curriculum_prerequisite VALUES ('c2','s3','s1'),('c2','s3','s2');
		INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level,finalized_grades,status)
		VALUES ('prior','MA-001','c1','A',2025,2,1,1,'completed');
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade,added_by, teacher_id)
		VALUES ('prior1','prior','s1','extra','GEN101','General Subject',3,3,'registrar', 'fixture-teacher'),
		('prior2','prior','s2','extra','IS101','Old Program Subject',3,2,'registrar', 'fixture-teacher');
	`);
	const before = { row: f.row(), subjects: f.subjects(), counts: f.counts() };
	for (const [grade, finalized, status, year, semester, student] of [
		[4, 1, 'completed', 2025, 2, 'MA-001'],
		[null, 1, 'completed', 2025, 2, 'MA-001'],
		[2, 0, 'enrolled', 2025, 2, 'MA-001'],
		[2, 1, 'dropped', 2025, 2, 'MA-001'],
		[2, 1, 'voided', 2025, 2, 'MA-001'],
		[2, 1, 'completed', 2027, 1, 'MA-001'],
		[2, 1, 'completed', 2025, 2, 'MA-002']
	]) {
		// Current enrollment's saved passing grade cannot satisfy its own prerequisite.
		f.sqlite
			.prepare(
				'UPDATE enrollment SET finalized_grades=?,status=?,school_year_start=?,semester=?,student_id=? WHERE id=?'
			)
			.run(finalized, status, year, semester, student, 'prior');
		f.sqlite.prepare('UPDATE enrollment_subject SET grade=? WHERE id=?').run(grade, 'prior1');
		assert.throws(
			() => f.correctStudentEnrollment(f.db, f.input(), registrar, url),
			rejects(409, 'Prerequisites not completed')
		);
		assert.deepEqual(
			{
				row: f.row(),
				subjects: f.subjects().filter((entry) => entry.enrollment_id === 'current'),
				counts: f.counts()
			},
			{ ...before, subjects: before.subjects.filter((entry) => entry.enrollment_id === 'current') }
		);
	}
	f.sqlite.exec(
		"UPDATE enrollment SET finalized_grades=1,status='completed',school_year_start=2025,semester=2,student_id='MA-001' WHERE id='prior'; UPDATE enrollment_subject SET grade=3 WHERE id='prior1'"
	);
	f.correctStudentEnrollment(f.db, f.input(), registrar, url);
	assert.equal(f.row().revision, 1);
});

test('latest earlier attempt controls prerequisites; a passed retake clears a prior failure', (t) => {
	const f = fixture(t);
	f.sqlite.exec(`
		INSERT INTO curriculum_prerequisite VALUES ('c2','s3','s1');
		INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level,finalized_grades,status)
		VALUES ('early','MA-001','c1','A',2024,2,1,1,'completed'), ('retake','MA-001','c1','A',2025,2,1,1,'completed');
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade,added_by, teacher_id)
		VALUES ('early1','early','s1','extra','GEN101','General Subject',3,2,'registrar', 'fixture-teacher'),('retake1','retake','s1','extra','GEN101','General Subject',3,4,'registrar', 'fixture-teacher');
	`);
	assert.throws(
		() => f.correctStudentEnrollment(f.db, f.input(), admin, url),
		rejects(409, 'Failed')
	);
	f.sqlite.exec(
		"UPDATE enrollment_subject SET grade=4 WHERE id='early1'; UPDATE enrollment_subject SET grade=2 WHERE id='retake1'"
	);
	f.correctStudentEnrollment(f.db, f.input(), admin, url);
	assert.equal(f.row().revision, 1);
});

function fixture(t, proveMigration = false) {
	const sqlite = new Database(':memory:');
	t.after(() => sqlite.close());
	const db = drizzle(sqlite, { schema });
	sqlite.pragma('foreign_keys=OFF');
	migrate(db, proveMigration ? migrationConfigThrough(t, 29) : { migrationsFolder: 'drizzle' });
	if (!proveMigration)
		sqlite.exec(
			"INSERT INTO user(id,name,first_name,last_name,email,role) VALUES ('fixture-teacher','Fixture Teacher','Fixture','Teacher','fixture-teacher@example.invalid','teacher');"
		);
	sqlite.pragma('foreign_keys=ON');
	for (const [id, name, email, role, first, last] of [
		['admin', 'Administrator', 'admin@example.com', 'admin', 'Administrator', ''],
		['registrar', 'Registrar', 'registrar@example.com', 'registrar', 'Registrar', ''],
		['student', 'Alice Student', 'alice@example.com', 'student', 'Alice', 'Student'],
		['other', 'Other Student', 'other@example.com', 'student', 'Other', 'Student']
	]) {
		if (proveMigration)
			sqlite
				.prepare('INSERT INTO user(id,name,email,role,setup_complete) VALUES (?,?,?,?,1)')
				.run(id, name, email, role);
		else
			sqlite
				.prepare(
					'INSERT INTO user(id,name,email,role,setup_complete,first_name,last_name) VALUES (?,?,?,?,1,?,?)'
				)
				.run(id, name, email, role, first, last);
	}
	sqlite.exec(
		proveMigration
			? "INSERT INTO student(id,user_id) VALUES ('MA-001','student'),('MA-002','other')"
			: "INSERT INTO student(id,user_id,birth_date,sex) VALUES ('MA-001','student','2000-01-01','female'),('MA-002','other','2000-01-01','female')"
	);
	sqlite.exec(`
		INSERT INTO program(id,code,name,is_active) VALUES
		('p1','BSIS','Information Systems',1),('p2','BSA','Accountancy',1);
		INSERT INTO curriculum(id,program_code,name,year_levels,semesters,published_at) VALUES
		('c1','BSIS','IS Curriculum',4,2,1000),('c2','BSA','Accounting Curriculum',4,2,1000);
		UPDATE program SET active_curriculum_id='c1' WHERE id='p1';
		UPDATE program SET active_curriculum_id='c2' WHERE id='p2';
		INSERT INTO subject(id,code,name) VALUES
		('s1','GEN101','General Subject'),('s2','IS101','Old Program Subject'),('s3','ACC101','New Program Subject');
		INSERT INTO curriculum_subject(id,curriculum_id,subject_id,subject_code,subject_name,units,year_level,semester${proveMigration ? '' : ', teacher_id'}) VALUES
		('cs1','c2','s1','GEN101','Published General Subject',3,1,1${proveMigration ? '' : ", 'fixture-teacher'"}),
		('cs3','c2','s3','ACC101','Published Accounting Subject',3,1,1${proveMigration ? '' : ", 'fixture-teacher'"});
		INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level) VALUES
		('current','MA-001','c1','A',2026,1,1);
		UPDATE student SET enrollment_id='current' WHERE id='MA-001';
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade,added_by${proveMigration ? '' : ', teacher_id'}) VALUES
		('attempt1','current','s1','extra','GEN101','General Subject',3,2,'registrar'${proveMigration ? '' : ", 'fixture-teacher'"}),
		('attempt2','current','s2','extra','IS101','Old Program Subject',3,4,'registrar'${proveMigration ? '' : ", 'fixture-teacher'"});
	`);
	if (proveMigration) {
		// Legacy enrollments may have no recorded date; preserve this value too.
		sqlite.exec("UPDATE enrollment SET enrolled_at=NULL WHERE id='current'");
		sqlite.exec(
			"INSERT INTO notification(id,recipient_id,actor_id,enrollment_id,type,title,message) VALUES('legacy-notice','student','registrar','current','enrollment_confirmed','Enrolled','Enrollment confirmed')"
		);
		const before = {
			enrollment: sqlite.prepare('SELECT * FROM enrollment').get(),
			subjects: sqlite.prepare('SELECT * FROM enrollment_subject ORDER BY id').all(),
			student: sqlite.prepare("SELECT * FROM student WHERE id='MA-001'").get(),
			notification: sqlite.prepare("SELECT * FROM notification WHERE id='legacy-notice'").get()
		};
		// Exercise the actual migrator's outer transaction with foreign keys enabled.
		assert.equal(sqlite.pragma('foreign_keys', { simple: true }), 1);
		migrate(db, migrationConfigThrough(t, 30));
		assert.deepEqual(sqlite.prepare('SELECT * FROM enrollment').get(), {
			...before.enrollment,
			revision: 0
		});
		assert.deepEqual(
			sqlite.prepare('SELECT * FROM enrollment_subject ORDER BY id').all(),
			before.subjects
		);
		assert.deepEqual(
			sqlite.prepare("SELECT * FROM student WHERE id='MA-001'").get(),
			before.student
		);
		assert.deepEqual(
			sqlite.prepare("SELECT * FROM notification WHERE id='legacy-notice'").get(),
			before.notification
		);
		assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
		sqlite.exec(readFileSync('drizzle/rollback/0030_enrollment_corrections.sql', 'utf8'));
		assert.deepEqual(sqlite.prepare('SELECT * FROM enrollment').get(), before.enrollment);
		assert.deepEqual(
			sqlite.prepare('SELECT * FROM enrollment_subject ORDER BY id').all(),
			before.subjects
		);
		assert.deepEqual(
			sqlite.prepare("SELECT * FROM student WHERE id='MA-001'").get(),
			before.student
		);
		assert.deepEqual(
			sqlite.prepare("SELECT * FROM notification WHERE id='legacy-notice'").get(),
			before.notification
		);
		// This populated proof targets 0030. Later required-personal-details migration
		// deliberately requires an empty database; exercise current commands in a fresh fixture.
		assert.deepEqual(sqlite.pragma('foreign_key_check'), []);
		return;
	}
	const dependencies = {
		'#lib/Roles.js': roles,
		'#lib/schema.js': schema,
		'#lib/enrollment-grades.js': load('src/lib/enrollment-grades.ts'),
		'#lib/subject-prerequisites.js': load('src/lib/subject-prerequisites.ts', {
			'#lib/enrollment-grades.js': load('src/lib/enrollment-grades.ts')
		}),
		'#lib/server/db/index.js': { db },
		'@sveltejs/kit': { error }
	};
	dependencies['#lib/server/documents.js'] = load('src/lib/server/documents.ts', {
		...dependencies,
		'#lib/documents.js': load('src/lib/documents.ts'),
		'./notifications': load('src/lib/server/notifications.ts', dependencies)
	});
	dependencies['#lib/server/teacher-assignments.js'] = load(
		'src/lib/server/teacher-assignments.ts',
		dependencies
	);
	const enrollment = load('src/lib/server/enrollment.ts', dependencies);
	const guards = load('src/lib/server/student-enrollment.ts', dependencies);
	const actions = load('src/lib/server/enrollment-corrections.ts', {
		...dependencies,
		'./enrollment': enrollment,
		'./student-enrollment': guards,
		'./email/templates': templates,
		'./notifications': load('src/lib/server/notifications.ts', dependencies)
	});
	const input = (overrides = {}) => ({
		userId: 'student',
		enrollmentId: 'current',
		currentEnrollmentId: 'current',
		revision: 0,
		reason: 'Correct incorrectly selected program',
		programCode: 'BSA',
		curriculumId: 'c2',
		schoolYearStart: 2026,
		semester: 1,
		yearLevel: 1,
		section: 'B',
		subjects: [
			{ id: 's1', units: 4.5 },
			{ id: 's2', units: 2, teacherId: 'fixture-teacher' },
			{ id: 's3', units: 3 }
		],
		...overrides
	});
	const row = (id = 'current') => sqlite.prepare('SELECT * FROM enrollment WHERE id=?').get(id);
	const subjects = () => sqlite.prepare('SELECT * FROM enrollment_subject ORDER BY id').all();
	const audit = () => sqlite.prepare('SELECT * FROM enrollment_audit ORDER BY created_at,id').all();
	const counts = () => ({
		audits: audit().length,
		notifications: sqlite.prepare('SELECT count(*) AS n FROM notification').get().n
	});
	const change = (overrides = {}) => ({
		userId: 'student',
		enrollmentId: 'current',
		revision: 0,
		reason: 'Enrollment recorded in error',
		...overrides
	});
	return {
		sqlite,
		db,
		...actions,
		guards,
		enrollment,
		input,
		change,
		row,
		subjects,
		audit,
		counts
	};
}

test('program correction preserves matching attempt IDs, grades and attribution while accepting custom units', (t) => {
	const f = fixture(t);
	f.sqlite.exec(`
		INSERT INTO user(id,name,first_name,last_name,email,role) VALUES
			('override-teacher','Override Teacher','Override','Teacher','override@example.invalid','teacher');
		UPDATE enrollment_subject SET teacher_id = 'override-teacher' WHERE id = 'attempt1';
	`);
	const result = f.correctStudentEnrollment(f.db, f.input(), registrar, url);
	const kept = f.subjects().find((subject) => subject.subject_id === 's1');
	assert.equal(kept.id, 'attempt1');
	assert.equal(kept.grade, 2);
	assert.equal(kept.added_by, 'registrar');
	assert.equal(kept.units, 4.5);
	assert.equal(kept.teacher_id, 'override-teacher');
	assert.equal(kept.subject_name, 'Published General Subject');
	assert.equal(kept.source, 'curriculum');
	const added = f.subjects().find((subject) => subject.subject_id === 's3');
	assert.equal(added.teacher_id, 'fixture-teacher');
	assert.equal(added.grade, null);
	assert.equal(added.added_by, registrar.id);
	assert.equal(f.row().curriculum_id, 'c2');
	assert.equal(f.row().section, 'B');
	assert.equal(f.row().revision, 1);
	assert.deepEqual(f.counts(), { audits: 1, notifications: 1 });
	assert.equal(result.message.notification.type, 'enrollment_corrected');
});

test('removing a graded subject requires confirmation and retains its old grade in audit history', (t) => {
	const f = fixture(t);
	const input = f.input({
		subjects: [
			{ id: 's1', units: 3 },
			{ id: 's3', units: 3 }
		]
	});
	const before = { row: f.row(), subjects: f.subjects() };
	assert.throws(
		() => f.correctStudentEnrollment(f.db, input, registrar, url),
		rejects(409, 'Confirm removal')
	);
	assert.deepEqual({ row: f.row(), subjects: f.subjects() }, before);
	assert.deepEqual(f.counts(), { audits: 0, notifications: 0 });
	f.correctStudentEnrollment(f.db, { ...input, confirmGradedSubjectRemoval: true }, registrar, url);
	assert.equal(
		f.subjects().some((subject) => subject.id === 'attempt2'),
		false
	);
	const audit = f.audit()[0];
	assert.equal(audit.actor_id, registrar.id);
	assert.equal(audit.action, 'corrected');
	assert.equal(audit.reason, input.reason);
	assert.equal(
		JSON.parse(audit.before).subjects.find((subject) => subject.id === 'attempt2').grade,
		4
	);
	assert.equal(
		JSON.parse(audit.after).subjects.some((subject) => subject.id === 'attempt2'),
		false
	);
});

function saveClearance(f, status = 'verified') {
	f.db
		.insert(schema.clearanceSubmission)
		.values({
			enrollmentId: 'current',
			objectKey: 'student-clearances/MA-001/original.jpg',
			filename: 'original.jpg',
			contentType: 'image/jpeg',
			size: 1024,
			templateRevision: crypto.randomUUID(),
			definition: {},
			corners: [],
			report: { evidence: 'original findings' },
			status,
			uploadedAt: new Date(1000),
			requestedAt: status === 'ready' ? null : new Date(2000),
			reviewedAt: status === 'verified' ? new Date(3000) : null,
			reviewedBy: status === 'verified' ? 'registrar' : null,
			reviewerName: status === 'verified' ? 'Registrar' : null
		})
		.run();
	f.sqlite
		.prepare("UPDATE enrollment SET submitted_clearance=? WHERE id='current'")
		.run(status === 'verified' ? 1 : 0);
	return f.sqlite.prepare('SELECT * FROM clearance_submission').get();
}

test('finalized enrollments stay locked until admin reopens; same-term correction retains verified clearance', (t) => {
	const f = fixture(t);
	const clearance = saveClearance(f);
	f.sqlite.exec(
		"UPDATE enrollment SET status='completed',finalized_grades=1,submitted_clearance=1,meeting_request_sent_at=1000,follow_up_completed_at=2000 WHERE id='current'"
	);
	for (const actor of [admin, registrar]) {
		assert.throws(() => f.correctStudentEnrollment(f.db, f.input(), actor, url), rejects(409));
		assert.throws(() => f.voidStudentEnrollment(f.db, f.change(), actor, url), rejects(409));
		assert.equal(
			f.guards.canFinalizeEnrollmentGrades(
				actor.role,
				f.guards.getStudentEnrollment(f.db, 'student', 'current')
			),
			false
		);
	}
	assert.throws(() => f.reopenStudentEnrollment(f.db, f.change(), registrar, url), rejects(403));
	f.reopenStudentEnrollment(f.db, f.change(), admin, url);
	const reopened = f.row();
	assert.equal(reopened.status, 'enrolled');
	assert.equal(reopened.finalized_grades, 0);
	assert.equal(reopened.submitted_clearance, 1);
	assert.deepEqual(f.sqlite.prepare('SELECT * FROM clearance_submission').get(), clearance);
	for (const key of [
		'meeting_request_sent_at',
		'meeting_request_started_at',
		'follow_up_completed_at'
	])
		assert.equal(reopened[key], null);
	assert.equal(f.subjects()[0].grade, 2);
	f.correctStudentEnrollment(f.db, f.input({ revision: 1 }), admin, url);
	assert.equal(f.row().submitted_clearance, 1);
	assert.deepEqual(f.sqlite.prepare('SELECT * FROM clearance_submission').get(), clearance);
	const record = f.guards.getStudentEnrollment(f.db, 'student', 'current');
	assert.equal(f.guards.canFinalizeEnrollmentGrades('admin', record), true);
	assert.equal(f.guards.canFinalizeEnrollmentGrades('registrar', record), true);
	assert.deepEqual(f.counts(), { audits: 2, notifications: 2 });
	assert.deepEqual(
		new Set(f.audit().map((entry) => entry.action)),
		new Set(['reopened', 'corrected'])
	);
});

test('reopening and same-term corrections preserve unverified evidence without approving it', (t) => {
	for (const state of ['ready', 'requested', 'rejected', 'invalidated']) {
		const f = fixture(t);
		const clearance = saveClearance(f, state);
		f.sqlite.exec("UPDATE enrollment SET finalized_grades=1 WHERE id='current'");
		f.reopenStudentEnrollment(f.db, f.change(), admin, url);
		assert.equal(f.row().submitted_clearance, 0);
		assert.deepEqual(f.sqlite.prepare('SELECT * FROM clearance_submission').get(), clearance);
		f.correctStudentEnrollment(f.db, f.input({ revision: 1 }), admin, url);
		assert.equal(f.row().submitted_clearance, 0);
		assert.deepEqual(f.sqlite.prepare('SELECT * FROM clearance_submission').get(), clearance);
	}
	const empty = fixture(t);
	empty.sqlite.exec("UPDATE enrollment SET finalized_grades=1 WHERE id='current'");
	empty.reopenStudentEnrollment(empty.db, empty.change(), admin, url);
	assert.equal(empty.row().submitted_clearance, 0);
	assert.equal(empty.sqlite.prepare('SELECT count(*) AS n FROM clearance_submission').get().n, 0);
});

test('correcting semester or school year invalidates approval but retains original clearance file', (t) => {
	for (const term of [{ semester: 2 }, { schoolYearStart: 2027 }]) {
		const f = fixture(t);
		const clearance = saveClearance(f);
		f.correctStudentEnrollment(f.db, f.input(term), registrar, url);
		assert.equal(f.row().submitted_clearance, 0);
		assert.deepEqual(f.sqlite.prepare('SELECT * FROM clearance_submission').get(), {
			...clearance,
			status: 'invalidated'
		});
	}
});

test('refinalizing reopened grades completes enrollment using the same clearance and unlocks next enrollment', async (t) => {
	const f = fixture(t);
	const clearance = saveClearance(f);
	f.sqlite.exec(
		"UPDATE enrollment SET finalized_grades=1,status='completed' WHERE id='current'; UPDATE enrollment_subject SET grade=2;"
	);
	f.reopenStudentEnrollment(f.db, f.change(), admin, url);
	const next = f.input({ semester: 2 });
	assert.throws(() => f.enrollment.getEnrollmentPlan(f.db, next), rejects(409));
	const grades = load('src/lib/actions/grades.remote.ts', {
		'@sveltejs/kit': { error },
		'#lib/Roles.js': roles,
		'#lib/schema.js': schema,
		'#lib/enrollment-grades.js': load('src/lib/enrollment-grades.ts'),
		'#lib/server/db/index.js': { db: f.db },
		'#lib/server/student-enrollment.js': f.guards,
		'#lib/server/clearance-workflow.js': {},
		'#lib/server/email/index.js': { sendEmail: async () => true },
		'#lib/server/notifications.js': load('src/lib/server/notifications.ts', {
			'@sveltejs/kit': { error },
			'#lib/Roles.js': roles,
			'#lib/schema.js': schema
		}),
		'#lib/server/email/templates.js': templates,
		'#lib/server/auth.js': { validateUser: () => {} },
		'$app/server': {
			getRequestEvent: () => ({ locals: { user: admin } }),
			command: (validator, handler) => (input) => handler(validator.parse(input))
		},
		'$app/paths': { resolve: (path) => path },
		'$app/env/private': { ORIGIN: 'https://school.example' }
	});
	await grades.finalizeEnrollmentGrades({
		userId: 'student',
		enrollmentId: 'current',
		revision: f.row().revision,
		grades: f.subjects().map((row) => ({ id: row.id, grade: row.grade }))
	});
	assert.equal(f.row().status, 'completed');
	assert.equal(f.row().submitted_clearance, 1);
	assert.deepEqual(f.sqlite.prepare('SELECT * FROM clearance_submission').get(), clearance);
	assert.doesNotThrow(() => f.enrollment.getEnrollmentPlan(f.db, next));
});

test('populated migration preserves grades and links; historical corrections and reopening remain admin-only', (t) => {
	fixture(t, true);
	const f = fixture(t);
	f.sqlite.exec(
		"INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level,status,finalized_grades,submitted_clearance) VALUES('old','MA-001','c1','A',2025,2,1,'completed',1,1)"
	);
	const change = f.change({ enrollmentId: 'old' });
	assert.throws(() => f.reopenStudentEnrollment(f.db, change, registrar, url), rejects(403));
	f.reopenStudentEnrollment(f.db, change, admin, url);
	const correction = f.input({
		enrollmentId: 'old',
		revision: 1,
		schoolYearStart: 2025,
		semester: 2
	});
	assert.throws(() => f.correctStudentEnrollment(f.db, correction, registrar, url), rejects(409));
	assert.throws(
		() => f.voidStudentEnrollment(f.db, { ...change, revision: 1 }, registrar, url),
		rejects(409)
	);
	f.correctStudentEnrollment(f.db, correction, admin, url);
	assert.equal(f.row('old').curriculum_id, 'c2');
	assert.equal(
		f.sqlite.prepare("SELECT enrollment_id FROM student WHERE id='MA-001'").get().enrollment_id,
		'current'
	);
	const record = f.guards.getStudentEnrollment(f.db, 'student', 'old');
	assert.equal(f.guards.canFinalizeEnrollmentGrades('admin', record), true);
	assert.equal(f.guards.canFinalizeEnrollmentGrades('registrar', record), false);
});

test('voiding preserves evidence, restores previous current enrollment or null, and permits same-term replacement', (t) => {
	for (const previous of [false, true]) {
		const f = fixture(t);
		if (previous)
			f.sqlite.exec(
				"INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level,status,finalized_grades,submitted_clearance) VALUES('old','MA-001','c1','A',2025,2,1,'completed',1,1)"
			);
		const subjects = f.subjects();
		f.voidStudentEnrollment(f.db, f.change(), registrar, url);
		assert.equal(f.row().status, 'voided');
		assert.deepEqual(f.subjects(), subjects);
		assert.equal(
			f.sqlite.prepare("SELECT enrollment_id FROM student WHERE id='MA-001'").get().enrollment_id,
			previous ? 'old' : null
		);
		assert.equal(f.audit()[0].action, 'voided');
		assert.equal(JSON.parse(f.audit()[0].before).enrollment.status, 'enrolled');
		assert.equal(JSON.parse(f.audit()[0].after).enrollment.status, 'voided');
		assert.deepEqual(
			f.sqlite.prepare('SELECT type,actor_id,recipient_id,enrollment_id FROM notification').get(),
			{
				type: 'enrollment_voided',
				actor_id: 'registrar',
				recipient_id: 'student',
				enrollment_id: 'current'
			}
		);
		assert.equal(
			f.guards.canFinalizeEnrollmentGrades(
				'admin',
				f.guards.getStudentEnrollment(f.db, 'student', 'current')
			),
			false
		);
		const replacement = f.input({ currentEnrollmentId: previous ? 'old' : null });
		assert.equal(f.enrollment.getEnrollmentPlan(f.db, replacement).curriculum.id, 'c2');
		f.sqlite.exec(
			"INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level) VALUES('replacement','MA-001','c2','B',2026,1,1)"
		);
		assert.equal(f.row('replacement').status, 'enrolled');
	}
});

test('stale revisions, wrong student ownership and unauthorized actors cannot mutate enrollment or evidence', (t) => {
	const f = fixture(t);
	f.correctStudentEnrollment(f.db, f.input(), registrar, url);
	const before = { row: f.row(), subjects: f.subjects(), counts: f.counts() };
	assert.throws(
		() => f.correctStudentEnrollment(f.db, f.input({ section: 'D' }), admin, url),
		rejects(409, 'Enrollment changed')
	);
	assert.throws(
		() => f.voidStudentEnrollment(f.db, f.change(), admin, url),
		rejects(409, 'Enrollment changed')
	);
	assert.throws(
		() => f.correctStudentEnrollment(f.db, f.input({ userId: 'other', revision: 1 }), admin, url),
		rejects(404)
	);
	assert.throws(
		() => f.voidStudentEnrollment(f.db, f.change({ userId: 'other', revision: 1 }), admin, url),
		rejects(404)
	);
	const student = { id: 'student', name: 'Alice Student', role: 'student' };
	assert.throws(
		() => f.correctStudentEnrollment(f.db, f.input({ revision: 1 }), student, url),
		rejects(409)
	);
	assert.throws(
		() => f.voidStudentEnrollment(f.db, f.change({ revision: 1 }), student, url),
		rejects(409)
	);
	assert.deepEqual({ row: f.row(), subjects: f.subjects(), counts: f.counts() }, before);
	// Rollback must refuse to erase new audit history.
	assert.throws(() =>
		f.sqlite.exec(readFileSync('drizzle/rollback/0030_enrollment_corrections.sql', 'utf8'))
	);
	f.sqlite.exec('ROLLBACK');
	assert.deepEqual({ row: f.row(), subjects: f.subjects(), counts: f.counts() }, before);
});

test('paper clearance audit survives reopen and same-term correction but resets for another term', (t) => {
	const f = fixture(t);
	f.sqlite.exec(
		"UPDATE enrollment SET finalized_grades=1,submitted_clearance=1,manual_clearance_verified_at=1000,manual_clearance_verified_by='registrar',manual_clearance_verifier_name='Registrar' WHERE id='current'"
	);
	f.reopenStudentEnrollment(f.db, f.change(), admin, url);
	assert.equal(f.row().manual_clearance_verified_at, 1000);
	f.correctStudentEnrollment(f.db, f.input({ revision: 1 }), admin, url);
	assert.equal(f.row().manual_clearance_verified_at, 1000);
	f.correctStudentEnrollment(f.db, f.input({ revision: 2, semester: 2 }), admin, url);
	assert.equal(f.row().submitted_clearance, 0);
	assert.equal(f.row().manual_clearance_verified_at, null);
	assert.equal(f.row().manual_clearance_verified_by, null);
	assert.equal(f.row().manual_clearance_verifier_name, null);
});
