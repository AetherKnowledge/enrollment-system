import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { error, isHttpError, redirect } from '@sveltejs/kit';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { loadHistoricalModule } from './historical-enrollment-modules.mjs';
import { migrationConfigThrough } from './migration-config.mjs';
const require = createRequire(import.meta.url);
function load(file, deps = {}, source) {
	const { outputText } = ts.transpileModule(source ?? readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	});
	const exports = {};
	new Function('require', 'exports', outputText)(
		(id) =>
			deps[id] ??
			(id === '#lib/student-csv.js' ? studentCsv : undefined) ??
			loadHistoricalModule(id, load, () => ({ studentCsv, schema })) ??
			(['#lib/server/clearance-settings.js', './clearance-settings'].includes(id)
				? load('src/lib/server/clearance-settings.ts', { '#lib/schema.js': schema })
				: require(id)),
		exports
	);
	return exports;
}
const studentCsv = load('src/lib/student-csv.ts', {
	'./students': load('src/lib/students.ts', {
		'./person-name': load('src/lib/person-name.ts'),
		'./student-demographics': load('src/lib/student-demographics.ts')
	})
});

const { Role } = load('src/lib/Roles.ts');
const deliveryModule = load('src/lib/server/email/account-setup.ts');
const schema = load('src/lib/schema.ts', {
	'#lib/Roles.js': { Role },
	'./email': load('src/lib/email.ts')
});
const emailTemplates = load('src/lib/server/email/templates.ts', {
	'./html': load('src/lib/server/email/html.ts'),
	'./theme': load('src/lib/server/email/theme.ts', {
		'../../../routes/layout.css?raw': readFileSync('src/routes/layout.css', 'utf8')
	})
});
const guard = ts
	.createSourceFile(
		'auth.ts',
		readFileSync('src/lib/server/auth.ts', 'utf8'),
		ts.ScriptTarget.Latest,
		true
	)
	.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'validateUser')
	.getText();
const { validateUser } = load(
	'',
	{ '@sveltejs/kit': { error } },
	"import {error} from '@sveltejs/kit';\n" + guard
);
const status = (n) => (cause) => isHttpError(cause) && cause.status === n;
const personal = {
	name: 'New Student',
	firstName: 'New',
	middleName: '',
	lastName: 'Student',
	birthDate: '2000-02-29',
	sex: 'female',
	email: 'new@example.com',
	address: 'Malolos, Bulacan',
	contactNumber: '09171234567'
};

test('staff delete only unfinished students without enrollment history and clean linked auth data', async (t) => {
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		const f = fixture(t);
		f.state.role = role;
		const created = await f.createStudent(personal);
		for (const denied of [Role.STUDENT, null]) {
			f.state.role = denied;
			await assert.rejects(f.deleteStudent({ userId: created.userId }), status(denied ? 403 : 401));
		}
		f.state.role = role;
		await assert.rejects(f.deleteStudent({ userId: 'caller' }), status(404));
		f.db
			.insert(schema.account)
			.values({
				id: 'a',
				accountId: created.userId,
				providerId: 'credential',
				userId: created.userId,
				password: 'hash'
			})
			.run();
		f.db
			.insert(schema.session)
			.values({
				id: 's',
				token: 'session-token',
				userId: created.userId,
				expiresAt: new Date(Date.now() + 60000)
			})
			.run();
		f.db
			.insert(schema.twoFactor)
			.values({ id: 'two', userId: created.userId, secret: 'secret', backupCodes: 'codes' })
			.run();
		f.db
			.insert(schema.verification)
			.values([
				{
					id: 'v1',
					identifier: 'reset-password:student-token',
					value: created.userId,
					expiresAt: new Date(Date.now() + 60000)
				},
				{
					id: 'v2',
					identifier: 'reset-password:other-token',
					value: 'caller',
					expiresAt: new Date(Date.now() + 60000)
				}
			])
			.run();
		f.db
			.insert(schema.notification)
			.values({
				recipientId: created.userId,
				actorId: 'caller',
				type: 'account_setup',
				title: 'Setup',
				message: 'Setup requested'
			})
			.run();
		await f.deleteStudent({ userId: created.userId });
		assert.equal(
			f.db
				.select()
				.from(schema.user)
				.all()
				.filter((user) => user.id !== 'fixture-teacher').length,
			1
		);
		for (const table of [
			schema.studentData,
			schema.account,
			schema.session,
			schema.twoFactor,
			schema.notification
		])
			assert.equal(f.db.select().from(table).all().length, 0);
		assert.deepEqual(
			f.db
				.select()
				.from(schema.verification)
				.all()
				.map((row) => row.id),
			['v2']
		);
		assert.equal(f.db.select().from(schema.studentSequence).get().lastNumber, 1);
		assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
	}
});

test('stale deletion requests preserve completed setup and all enrollment statuses, and failures roll back cleanup', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	f.sqlite.prepare('UPDATE user SET setup_complete=1 WHERE id=?').run(created.userId);
	await assert.rejects(f.deleteStudent({ userId: created.userId }), status(409));
	f.sqlite.prepare('UPDATE user SET setup_complete=0 WHERE id=?').run(created.userId);
	const enrolled = await f.enrollStudent(f.input(created));
	f.sqlite.prepare('UPDATE student SET enrollment_id=NULL WHERE user_id=?').run(created.userId);
	for (const enrollmentStatus of ['enrolled', 'completed', 'dropped']) {
		f.sqlite
			.prepare('UPDATE enrollment SET status=? WHERE id=?')
			.run(enrollmentStatus, enrolled.enrollmentId);
		await assert.rejects(f.deleteStudent({ userId: created.userId }), status(409));
	}
	const fresh = await f.createStudent({ ...personal, email: 'fresh@example.com' });
	f.sqlite.exec(
		"CREATE TRIGGER fail_student_deletion BEFORE DELETE ON user BEGIN SELECT RAISE(ABORT, 'SECRET database detail'); END"
	);
	await assert.rejects(
		f.deleteStudent({ userId: fresh.userId }),
		(cause) => status(500)(cause) && !cause.body.message.includes('SECRET')
	);
	assert.ok(f.sqlite.prepare('SELECT id FROM student WHERE user_id=?').get(fresh.userId));
	assert.ok(f.sqlite.prepare('SELECT id FROM user WHERE id=?').get(fresh.userId));
});
function fixture(t, { migrationsFolder = 'drizzle' } = {}) {
	const sqlite = new Database(':memory:');
	t.after(() => sqlite.close());
	const db = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder });
	sqlite.exec(
		"INSERT INTO user(id,name,first_name,last_name,email,role) VALUES ('fixture-teacher','Fixture Teacher','Fixture','Teacher','fixture-teacher@example.invalid','teacher');"
	);
	sqlite.pragma('foreign_keys = ON');
	sqlite.exec(`INSERT INTO user(id,name,first_name,last_name,email,role) VALUES ('caller','Registrar','Test','Registrar','staff@example.com','registrar');
 INSERT INTO program(id,code,name) VALUES('p','BSIS','Information Systems');
 INSERT INTO curriculum(id,program_code,name,published_at,year_levels,semesters) VALUES('c','BSIS','Published Curriculum',1000,4,2);
 UPDATE program SET active_curriculum_id='c';
 INSERT INTO subject(id,code,name) VALUES('s1','IS101','Introduction'),('s2','IS201','Programming');
 INSERT INTO curriculum_subject(id,curriculum_id,subject_id,subject_code,subject_name,year_level,semester,units, teacher_id) VALUES('cs1','c','s1','IS101','Introduction',1,1,3, 'fixture-teacher'),('cs2','c','s2','IS201','Programming',2,2,4, 'fixture-teacher');`);
	const state = { role: Role.REGISTRAR, creates: 0, emails: 0, mailFail: false, authFail: false };
	state.meetingEmails = [];
	state.enrollmentEmails = [];
	state.dropEmails = [];
	const auth = {
		api: {
			async createUser({ body }) {
				state.creates++;
				if (state.authFail) throw new Error('SECRET auth credentials');
				const user = {
					id: crypto.randomUUID(),
					name: body.name,
					...body.data,
					email: body.email,
					role: body.role ?? Role.STUDENT
				};
				db.insert(schema.user).values(user).run();
				return { user };
			},
			async requestPasswordReset() {
				state.emails++;
				if (state.mailFail) throw new Error('SECRET SMTP credentials');
				deliveryModule.accountSetupEmailDelivery.getStore().sent = true;
			}
		}
	};
	const deps = {
		'#lib/enrollment-grades.js': load('src/lib/enrollment-grades.ts'),
		'#lib/subject-prerequisites.js': load('src/lib/subject-prerequisites.ts', {
			'#lib/enrollment-grades.js': load('src/lib/enrollment-grades.ts')
		}),
		'#lib/server/email/templates.js': emailTemplates,
		'#lib/server/email/index.js': {
			sendEmail: async (...args) => {
				if (args[1].includes('enrollment has been dropped')) {
					state.dropEmails.push(args);
					assert.equal(sqlite.inTransaction, false);
					return !state.dropEmailFail;
				}
				if (args[1].includes('Your enrollment is confirmed')) {
					state.onEnrollmentEmail?.();
					state.enrollmentEmails.push(args);
					if (state.deferEnrollmentEmail)
						await new Promise((resolve) => (state.finishEnrollmentEmail = resolve));
					return !state.enrollmentEmailFail;
				}
				state.onEmail?.();
				state.meetingEmails.push(args);
				if (state.deferMeetingEmail)
					await new Promise((resolve) => (state.finishMeetingEmail = resolve));
				return !state.meetingEmailFail;
			}
		},
		'#lib/Roles.js': { Role },
		'#lib/schema.js': schema,
		'#lib/person-name.js': load('src/lib/person-name.ts'),
		'#lib/students.js': load('src/lib/students.ts', {
			'./person-name': load('src/lib/person-name.ts'),
			'./student-demographics': load('src/lib/student-demographics.ts')
		}),
		'#lib/server/auth.js': { auth, validateUser },
		'#lib/server/email/account-setup.js': deliveryModule,
		'../server/db': { db },
		'#lib/server/db/index.js': { db },
		'@sveltejs/kit': { error, isHttpError },
		'$app/env/private': { ORIGIN: 'https://example.com' },
		'$app/paths': { resolve: (path) => '/portal' + path },
		'$app/server': {
			getRequestEvent: () => ({
				locals: {
					user: state.role
						? {
								id: state.role === Role.TEACHER ? 'fixture-teacher' : 'caller',
								role: state.role,
								name: 'Test Registrar'
							}
						: null,
					session: state.role ? {} : null
				},
				request: { headers: new Headers() }
			}),
			query: (validation, handler) => (input) => handler(validation.parse(input)),
			command: (validation, handler) => async (input) => handler(validation.parse(input))
		}
	};
	deps['#lib/server/notifications.js'] = load('src/lib/server/notifications.ts', deps);
	deps['#lib/server/documents.js'] = load('src/lib/server/documents.ts', {
		...deps,
		'#lib/documents.js': load('src/lib/documents.ts'),
		'./notifications': deps['#lib/server/notifications.js']
	});
	deps['#lib/server/teacher-assignments.js'] = load('src/lib/server/teacher-assignments.ts', deps);
	deps['#lib/server/enrollment.js'] = load('src/lib/server/enrollment.ts', deps);
	deps['#lib/server/student-enrollment.js'] = load('src/lib/server/student-enrollment.ts', deps);
	const core = load('src/lib/clearance/clearance.ts');
	const workflow = load('src/lib/server/clearance-workflow.ts', {
		...deps,
		'./student-enrollment': deps['#lib/server/student-enrollment.js'],
		'#lib/clearance/report.js': load('src/lib/clearance/report.ts', {
			'./clearance': core,
			'./checkbox': load('src/lib/clearance/checkbox.ts', { './clearance': core })
		})
	});
	deps['#lib/server/clearance-workflow.js'] = workflow;
	const corrections = load('src/lib/server/enrollment-corrections.ts', {
		...deps,
		'./enrollment': deps['#lib/server/enrollment.js'],
		'./student-enrollment': deps['#lib/server/student-enrollment.js'],
		'./email/templates': emailTemplates,
		'./notifications': deps['#lib/server/notifications.js']
	});
	deps['#lib/server/enrollment-editor.js'] = load('src/lib/server/enrollment-editor.ts', {
		...deps,
		'./student-enrollment': deps['#lib/server/student-enrollment.js'],
		'./enrollment-corrections': corrections
	});
	const commands = load('src/lib/actions/user.remote.ts', deps);
	const gradeCommands = load('src/lib/actions/grades.remote.ts', deps);
	const { getEnrollmentSectionCapacity } = load('src/lib/actions/enrollment.remote.ts', {
		...deps,
		'#lib/server/enrollment-corrections.js': corrections
	});
	return {
		sqlite,
		db,
		state,
		// These lifecycle tests reload the displayed revision between actions.
		reference: (userId, enrollmentId) => ({
			userId,
			enrollmentId,
			get revision() {
				return sqlite.prepare('SELECT revision FROM enrollment WHERE id=?').get(enrollmentId)
					.revision;
			}
		}),
		...commands,
		...gradeCommands,
		correctStudentEnrollment: corrections.correctStudentEnrollment,
		getEnrollmentSectionCapacity,
		requestEnrollment: (userId, programCode) =>
			deps['#lib/server/enrollment.js'].submitStudentEnrollmentRequest(db, userId, programCode),
		enrollmentRequests: () => deps['#lib/server/enrollment.js'].listPendingEnrollmentRequests(db),
		pageLoad: load('src/routes/user/students/[userId]/enroll/+page.server.ts', deps).load,
		enrollmentPage: (userId) =>
			load('src/routes/user/students/[userId]/enroll/+page.server.ts', deps).load({
				locals: { user: { id: 'caller', role: state.role }, session: {} },
				params: { userId },
				url: new URL('https://example.com/user/students/u/enroll')
			}),
		getOutstandingSubjects: (studentId) =>
			deps['#lib/server/enrollment.js'].getOutstandingEnrollmentSubjects(db, studentId),
		input: (created, overrides = {}) => ({
			userId: created.userId,
			programCode: 'BSIS',
			curriculumId: 'c',
			currentEnrollmentId: null,
			schoolYearStart: 2026,
			semester: 1,
			yearLevel: 1,
			section: 'A',
			subjects: [
				{ id: 's1', units: 2.5 },
				{ id: 's2', units: 4 }
			],
			...overrides,
			...(overrides.subjects && {
				subjects: overrides.subjects.map((entry) =>
					['s1', 's2'].includes(entry.id) ? entry : { teacherId: 'fixture-teacher', ...entry }
				)
			})
		})
	};
}
const priorEnrollment = {
	studentNumber: 'MA-202408-000014',
	programCode: 'BSIS',
	curriculumName: 'Published Curriculum',
	schoolYearStart: 2024,
	semester: 2,
	yearLevel: 1,
	section: 'A',
	finalizedGrades: true,
	clearanceVerified: true,
	followUpCompleted: false,
	reference: 'Official grade sheet 24-015',
	subjects: [{ code: 'IS101', units: 3, grade: 1.75, teacherEmail: '' }]
};

test('historical enrollment preserves the original number and places the student from the newest term', async (t) => {
	const f = fixture(t);
	const created = await f.saveHistoricalEnrollment({
		record: priorEnrollment,
		account: { mode: 'create', student: personal }
	});
	assert.equal(created.studentId, priorEnrollment.studentNumber);
	assert.equal(
		f.sqlite
			.prepare('SELECT last_number FROM student_sequence WHERE year=2024 AND month=8')
			.pluck()
			.get(),
		14
	);
	const latest = f.sqlite
		.prepare('SELECT enrollment_id FROM student WHERE user_id=?')
		.pluck()
		.get(created.userId);
	const attempt = f.sqlite
		.prepare('SELECT grade, teacher_id FROM enrollment_subject WHERE enrollment_id=?')
		.get(latest);
	assert.deepEqual(attempt, { grade: 1.75, teacher_id: null });
	assert.deepEqual(
		f.sqlite.prepare('SELECT action, actor_id, actor_name, reason FROM enrollment_audit').get(),
		{
			action: 'imported',
			actor_id: 'caller',
			actor_name: 'Test Registrar',
			reason: priorEnrollment.reference
		}
	);
	assert.equal(f.state.enrollmentEmails.length, 0);
	await f.saveHistoricalEnrollment({
		record: { ...priorEnrollment, semester: 1, clearanceVerified: false },
		account: { mode: 'existing', userId: created.userId }
	});
	assert.equal(
		f.sqlite
			.prepare('SELECT enrollment_id FROM student WHERE user_id=?')
			.pluck()
			.get(created.userId),
		latest
	);
	f.sqlite.prepare('UPDATE user SET setup_complete=1 WHERE id=?').run(created.userId);
	f.requestEnrollment(created.userId, 'BSIS');
	assert.deepEqual(
		f.sqlite
			.prepare(
				'SELECT source_enrollment_id, school_year_start, semester, year_level FROM enrollment_request'
			)
			.get(),
		{
			source_enrollment_id: latest,
			school_year_start: 2025,
			semester: 1,
			year_level: 2
		}
	);
	const activeRecord = {
		...priorEnrollment,
		schoolYearStart: 2025,
		semester: 1,
		yearLevel: 2,
		finalizedGrades: false,
		clearanceVerified: false
	};
	const account = { mode: 'existing', userId: created.userId };
	await assert.rejects(
		f.saveHistoricalEnrollment({
			record: {
				...activeRecord,
				subjects: [{ code: 'IS201', grade: null, units: 4, teacherId: 'caller' }]
			},
			account
		}),
		status(400)
	);
	const active = await f.saveHistoricalEnrollment({
		record: {
			...activeRecord,
			subjects: [{ code: 'IS201', grade: null, units: 4, teacherId: 'fixture-teacher' }]
		},
		account
	});
	assert.equal(
		f.sqlite
			.prepare('SELECT teacher_id FROM enrollment_subject WHERE enrollment_id=?')
			.pluck()
			.get(active.enrollmentId),
		'fixture-teacher'
	);
	assert.deepEqual(
		f.sqlite.prepare('SELECT status, result_enrollment_id FROM enrollment_request').get(),
		{
			status: 'enrolled',
			result_enrollment_id: f.sqlite
				.prepare('SELECT enrollment_id FROM student WHERE user_id=?')
				.pluck()
				.get(created.userId)
		}
	);
});

test('failed historical account creation preserves the original number and permits a safe retry', async (t) => {
	const f = fixture(t);
	const account = { mode: 'create', student: personal };
	await assert.rejects(
		f.saveHistoricalEnrollment({
			record: {
				...priorEnrollment,
				subjects: [{ ...priorEnrollment.subjects[0], code: 'MISSING' }]
			},
			account
		}),
		status(400)
	);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM student').pluck().get(), 0);
	assert.equal(
		f.sqlite.prepare('SELECT count(*) FROM user WHERE role=?').pluck().get('student'),
		0
	);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM student_sequence').pluck().get(), 0);
	assert.equal(f.state.emails, 0);
	await f.saveHistoricalEnrollment({ record: priorEnrollment, account });
	assert.equal(f.state.emails, 1);
});

test('student CSV reserves original numbers before generating numbers for the rest of the batch', async (t) => {
	const f = fixture(t);
	const parts = new Intl.DateTimeFormat('en-US', {
		year: 'numeric',
		month: '2-digit',
		timeZone: 'Asia/Manila'
	}).formatToParts(new Date());
	const prefix = `MA-${parts.find(({ type }) => type === 'year').value}${parts.find(({ type }) => type === 'month').value}`;
	const csv = [
		'first_name,last_name,email,birth_date,sex,contact_number,address,student_number',
		'New,Student,new@example.com,2000-01-01,female,09171234567,Bulacan,',
		`Prior,Student,prior@example.com,2000-01-01,female,09171234567,Bulacan,${prefix}-000001`,
		`Duplicate,Student,duplicate@example.com,2000-01-01,female,09171234567,Bulacan,${prefix}-000001`
	].join('\n');
	const result = await f.importStudentCsv({ csv });
	assert.deepEqual(
		result.results.map((row) => row.studentId),
		[`${prefix}-000002`, `${prefix}-000001`]
	);
	assert.equal(result.issues[0].field, 'studentNumber');
	const exact = await f.searchHistoricalStudents(`${prefix}-000001`);
	assert.equal(exact.match.email, 'prior@example.com');
	assert.deepEqual(exact.suggestions, []);
	const partial = await f.searchHistoricalStudents(prefix.toLowerCase());
	assert.equal(partial.match, null);
	assert.deepEqual(
		partial.suggestions.map(({ studentNumber }) => studentNumber),
		[`${prefix}-000001`, `${prefix}-000002`]
	);
	assert.deepEqual(await f.searchHistoricalStudents('new-legacy-number'), {
		match: null,
		suggestions: []
	});
	assert.deepEqual(await f.searchHistoricalStudents('%'), { match: null, suggestions: [] });
});

test('enrollment CSV previews all terms, rejects stale and invalid input, and writes atomically', async (t) => {
	const f = fixture(t);
	const student = await f.createStudent(personal);
	const { HISTORICAL_CSV_COLUMNS } = loadHistoricalModule(
		'#lib/historical-enrollment.js',
		load,
		() => ({ studentCsv, schema })
	);
	const header = HISTORICAL_CSV_COLUMNS.slice(0, HISTORICAL_CSV_COLUMNS.indexOf('result')).join(
		','
	);
	const prefix = `${student.studentId},BSIS,Published Curriculum`;
	const active = `${prefix},2025,1,2,A,no,no,no,Class list,IS201,4,,`;
	const earlier = `${prefix},2024,2,1,A,yes,yes,no,Grade sheet,IS101,3,1.75,fixture-teacher@example.invalid`;
	const csv = [header, active, earlier].join('\n');
	const preview = await f.previewHistoricalEnrollmentCsv({ csv });
	const matches = preview.rows.map((row) => row.match);
	assert.deepEqual(preview.issues, []);
	assert.deepEqual(
		matches.map((match) => match.becomesCurrent),
		[true, false]
	);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM enrollment').pluck().get(), 0);
	for (const invalid of [
		[header, active, earlier.replace('1.75', '')].join('\n'),
		[header, active, earlier.replace('IS101', 'UNKNOWN')].join('\n'),
		[header, active, earlier.replace(student.studentId, 'UNMATCHED')].join('\n'),
		[header, active, earlier, earlier].join('\n')
	]) {
		const result = await f.importHistoricalEnrollmentCsv({ csv: invalid, matches });
		assert.equal(result.imported, 0);
		assert.ok(result.issues.length);
	}
	const stale = await f.importHistoricalEnrollmentCsv({
		csv,
		matches: matches.map((match) => ({ ...match, userId: 'different-account' }))
	});
	assert.equal(stale.imported, 0);
	assert.match(stale.issues[0].message, /changed since preview/);
	f.sqlite.exec(
		"CREATE TRIGGER force_import_failure BEFORE INSERT ON enrollment WHEN new.school_year_start=2025 BEGIN SELECT RAISE(ABORT, 'test failure'); END"
	);
	await assert.rejects(f.importHistoricalEnrollmentCsv({ csv, matches }));
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM enrollment').pluck().get(), 0);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM enrollment_audit').pluck().get(), 0);
	f.sqlite.exec('DROP TRIGGER force_import_failure');
	assert.deepEqual(await f.importHistoricalEnrollmentCsv({ csv, matches }), {
		imported: 2,
		createdStudents: 0,
		issues: []
	});
	assert.equal((await f.importHistoricalEnrollmentCsv({ csv, matches })).imported, 0);
	assert.equal(
		f.sqlite
			.prepare("SELECT teacher_id FROM enrollment_subject WHERE subject_code='IS101'")
			.pluck()
			.get(),
		'fixture-teacher'
	);
	assert.equal(
		f.sqlite
			.prepare(
				'SELECT school_year_start FROM enrollment JOIN student ON student.enrollment_id = enrollment.id'
			)
			.pluck()
			.get(),
		2025
	);
});

test('historical CSV creates each new account once and preserves graded, extra, and withdrawn subjects', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(
		"INSERT INTO subject(id,code,name) VALUES ('extra','EX100','Extra Subject'), ('dropped','DR100','Dropped Subject')"
	);
	const { HISTORICAL_CSV_COLUMNS, HISTORICAL_CSV_TEMPLATE, readHistoricalCsv } =
		loadHistoricalModule('#lib/historical-enrollment.js', load, () => ({ studentCsv, schema }));
	assert.deepEqual(readHistoricalCsv(HISTORICAL_CSV_TEMPLATE).issues, []);
	const number = 'MA-202408-000099';
	const course = [number, 'BSIS', 'Published Curriculum', 2024];
	const term = (semester) => [
		...course,
		semester,
		1,
		'A',
		'yes',
		'yes',
		'no',
		'Official transcript'
	];
	const fields = [
		'Ana',
		'',
		'Santos',
		'legacy@example.com',
		'2000-01-01',
		'female',
		'09171234567',
		'Bulacan'
	];
	const rows = [
		[...term(1), 'IS101', 3, 1.75, '', '', ...fields],
		[...term(1), 'EX100', 2, 'INC', '', '', ...fields.map(() => '')],
		[...term(2), 'IS101', 3, '', '', 'withdrawn', ...fields.map(() => '')],
		[...term(2), 'DR100', 2, '', '', 'dropped', ...fields.map(() => '')]
	];
	const encode = (records) =>
		[HISTORICAL_CSV_COLUMNS, ...records].map((row) => row.join(',')).join('\n');
	const csv = encode(rows);
	const preview = await f.previewHistoricalEnrollmentCsv({ csv });
	assert.deepEqual(preview.issues, []);
	assert.deepEqual(
		preview.rows.map(({ match }) => match.userId),
		[null, null]
	);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM student').pluck().get(), 0);
	const conflicts = await f.previewHistoricalEnrollmentCsv({
		csv: encode([
			...rows,
			[
				...term(2),
				'EX100',
				3,
				1,
				'',
				'',
				...fields.slice(0, 3),
				'other@example.com',
				...fields.slice(4)
			]
		])
	});
	assert.ok(conflicts.issues.some(({ message }) => message.includes('Conflicting email')));
	const withGrade = [...rows[2]];
	withGrade[13] = 2;
	assert.ok(
		(await f.previewHistoricalEnrollmentCsv({ csv: encode([rows[0], withGrade]) })).issues.length
	);
	const existing = await f.createStudent({ ...personal, email: fields[3] });
	assert.ok(
		(await f.previewHistoricalEnrollmentCsv({ csv })).issues.some(({ message }) =>
			message.includes('email is already assigned')
		)
	);
	await f.deleteStudent({ userId: existing.userId });
	const matches = preview.rows.map(({ match }) => match);
	f.sqlite.exec(
		"CREATE TRIGGER reject_history BEFORE INSERT ON enrollment WHEN new.semester=2 BEGIN SELECT RAISE(ABORT, 'test failure'); END"
	);
	await assert.rejects(f.importHistoricalEnrollmentCsv({ csv, matches }));
	assert.equal(
		f.sqlite.prepare('SELECT count(*) FROM user WHERE email=?').pluck().get(fields[3]),
		0
	);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM student WHERE id=?').pluck().get(number), 0);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM enrollment').pluck().get(), 0);
	f.sqlite.exec('DROP TRIGGER reject_history');
	assert.deepEqual(await f.importHistoricalEnrollmentCsv({ csv, matches }), {
		imported: 2,
		createdStudents: 1,
		issues: []
	});
	assert.deepEqual(
		f.sqlite.prepare('SELECT name, setup_complete FROM user WHERE email=?').get(fields[3]),
		{ name: 'Ana Santos', setup_complete: 0 }
	);
	assert.equal(
		f.sqlite
			.prepare('SELECT last_number FROM student_sequence WHERE year=2024 AND month=8')
			.pluck()
			.get(),
		99
	);
	assert.deepEqual(
		f.sqlite
			.prepare(
				'SELECT subject_code, grade, result, source FROM enrollment_subject ORDER BY subject_code, result'
			)
			.all(),
		[
			{ subject_code: 'DR100', grade: null, result: 'dropped', source: 'extra' },
			{ subject_code: 'EX100', grade: null, result: null, source: 'extra' },
			{ subject_code: 'IS101', grade: 1.75, result: null, source: 'curriculum' },
			{ subject_code: 'IS101', grade: null, result: 'withdrawn', source: 'extra' }
		]
	);
	assert.deepEqual(
		f.getOutstandingSubjects(number).map(({ code }) => code),
		['EX100']
	);
	assert.equal((await f.importHistoricalEnrollmentCsv({ csv, matches })).imported, 0);
});

test('historical CSV previews ready students separately from students with broken rows', async (t) => {
	const f = fixture(t);
	const { HISTORICAL_CSV_TEMPLATE, readHistoricalCsvDrafts, writeHistoricalCsv } =
		loadHistoricalModule('#lib/historical-enrollment.js', load, () => ({ studentCsv, schema }));
	const template = readHistoricalCsvDrafts(HISTORICAL_CSV_TEMPLATE).drafts[0].values;
	const first = { ...template, curriculum_name: 'Published Curriculum' };
	const broken = { ...first, subject_code: 'IS201', grade: 'bad grade' };
	const second = { ...first, student_number: 'LEG-2', email: 'second@example.com' };
	const csv = writeHistoricalCsv([first, broken, second]);
	assert.equal(readHistoricalCsvDrafts(csv).drafts[1].values.grade, 'bad grade');
	const preview = await f.previewHistoricalEnrollmentCsv({ csv });
	assert.deepEqual(
		preview.issues.map(({ row, field }) => ({ row, field })),
		[{ row: 3, field: 'grade' }]
	);
	assert.deepEqual(
		preview.rows.map(({ record }) => record.studentNumber),
		['LEG-2']
	);
	const { match } = preview.rows[0];
	assert.equal(match.row, 4);
	assert.deepEqual(
		await f.importHistoricalEnrollmentCsv({
			csv: writeHistoricalCsv([second]),
			matches: [{ ...match, row: 2 }]
		}),
		{ imported: 1, createdStudents: 1, issues: [] }
	);
	const repairedCsv = writeHistoricalCsv([first, { ...broken, grade: '2' }]);
	const repaired = await f.previewHistoricalEnrollmentCsv({ csv: repairedCsv });
	assert.deepEqual(repaired.issues, []);
	assert.equal(
		(
			await f.importHistoricalEnrollmentCsv({
				csv: repairedCsv,
				matches: repaired.rows.map(({ match }) => match)
			})
		).imported,
		1
	);
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM enrollment_subject').pluck().get(), 3);
});

test('transfer credits require staff approval and satisfy only later prerequisites', async (t) => {
	const f = fixture(t);
	const student = await f.createStudent(personal);
	f.sqlite.exec(
		"INSERT INTO curriculum_prerequisite(curriculum_id,subject_id,prerequisite_id) VALUES ('c','s2','s1')"
	);
	const input = {
		userId: student.userId,
		studentNumber: student.studentId,
		subjectCode: 'IS101',
		schoolYearStart: 2025,
		semester: 2,
		source: 'Former College',
		reference: 'Transcript 2025-019'
	};
	f.state.role = Role.STUDENT;
	await assert.rejects(f.approveTransferCredit(input), status(403));
	await assert.rejects(f.searchHistoricalStudents(student.studentId), status(403));
	await assert.rejects(f.previewHistoricalEnrollmentCsv({ csv: '' }), status(403));
	await assert.rejects(f.importHistoricalEnrollmentCsv({ csv: '', matches: [] }), status(403));
	await assert.rejects(
		f.saveHistoricalEnrollment({
			record: priorEnrollment,
			account: { mode: 'create', student: personal }
		}),
		status(403)
	);
	f.state.role = Role.ADMIN;
	await f.approveTransferCredit(input);
	await assert.rejects(f.approveTransferCredit(input), status(409));
	await assert.rejects(f.deleteStudent({ userId: student.userId }), status(409));
	assert.equal(f.sqlite.prepare('SELECT count(*) FROM enrollment_subject').pluck().get(), 0);
	const target = f.input(student, {
		yearLevel: 2,
		semester: 2,
		subjects: [{ id: 's2', units: 4 }]
	});
	await assert.rejects(f.enrollStudent({ ...target, schoolYearStart: 2025 }), status(409));
	const confirmed = await f.enrollStudent(target);
	assert.ok(confirmed.enrollmentId);
});

test('historical migration preserves populated subject attempts and teacher references', (t) => {
	const f = fixture(t, migrationConfigThrough(t, 47));
	f.sqlite.exec(`
		INSERT INTO user(id,name,first_name,last_name,email,role) VALUES ('prior','Prior Student','Prior','Student','prior@example.com','student');
		INSERT INTO student(id,user_id,birth_date,sex) VALUES ('prior-number','prior','2000-01-01','female');
		INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level) VALUES ('prior-term','prior-number','c','B',2024,1,1);
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,teacher_id,source,curriculum_subject_id,grade,subject_code,subject_name,units)
			VALUES ('prior-attempt','prior-term','s1','fixture-teacher','curriculum','cs1',1.75,'IS101','Introduction',3);
	`);
	const before = f.sqlite.prepare('SELECT * FROM enrollment_subject').get();
	migrate(f.db, { migrationsFolder: 'drizzle' });
	assert.deepEqual(f.sqlite.prepare('SELECT * FROM enrollment_subject').get(), {
		...before,
		result: null
	});
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
	assert.equal(f.sqlite.pragma('foreign_keys', { simple: true }), 1);
});

test('a first enrollment request preselects the program and completes through staff enrollment', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	assert.throws(() => f.requestEnrollment(created.userId, 'BSIS'), status(409));
	f.sqlite.prepare('UPDATE user SET setup_complete=1 WHERE id=?').run(created.userId);
	f.requestEnrollment(created.userId, 'BSIS');
	f.requestEnrollment(created.userId, 'BSIS');
	const [queued] = f.enrollmentRequests();
	assert.equal(f.enrollmentRequests().length, 1);
	assert.equal(queued.request.programCode, 'BSIS');
	assert.equal(queued.request.sourceEnrollmentId, null);
	assert.equal(queued.request.yearLevel, 1);
	assert.equal(queued.request.semester, 1);
	const page = f.pageLoad({
		locals: { user: { id: 'caller', role: Role.REGISTRAR }, session: {} },
		params: { userId: created.userId },
		url: new URL(`https://example.com/user/students/u/enroll?requestId=${queued.request.id}`)
	});
	assert.equal(page.request.sourceEnrollmentId, null);
	assert.equal(page.plan.curriculum.id, 'c');
	assert.equal(page.student.section, '');
	assert.equal(page.schoolYearStart, queued.request.schoolYearStart);
	const input = f.input(created, {
		requestId: queued.request.id,
		schoolYearStart: page.schoolYearStart,
		subjects: [{ id: 's1', units: 3 }]
	});
	await assert.rejects(f.enrollStudent({ ...input, requestId: 'different-request' }), status(409));
	const enrolled = await f.enrollStudent(input);
	assert.equal(f.enrollmentRequests().length, 0);
	assert.deepEqual(
		f.sqlite
			.prepare('SELECT status, result_enrollment_id FROM enrollment_request WHERE id=?')
			.get(queued.request.id),
		{ status: 'enrolled', result_enrollment_id: enrolled.enrollmentId }
	);
	assert.throws(() => f.requestEnrollment(created.userId, 'BSIS'), status(409));
	f.sqlite
		.prepare(
			"UPDATE enrollment SET status='completed', finalized_grades=1, submitted_clearance=1 WHERE id=?"
		)
		.run(enrolled.enrollmentId);
	f.sqlite.exec(`
		INSERT INTO curriculum(id,program_code,name,published_at) VALUES ('next','BSIS','Next version',1000);
		UPDATE program SET active_curriculum_id='next' WHERE code='BSIS';
	`);
	f.requestEnrollment(created.userId, 'BSIS');
	const [returning] = f.enrollmentRequests();
	const nextPage = f.pageLoad({
		locals: { user: { id: 'caller', role: Role.REGISTRAR }, session: {} },
		params: { userId: created.userId },
		url: new URL(`https://example.com/user/students/u/enroll?requestId=${returning.request.id}`)
	});
	assert.equal(returning.request.sourceEnrollmentId, enrolled.enrollmentId);
	assert.equal(nextPage.schoolYearStart, page.schoolYearStart);
	assert.equal(nextPage.student.yearLevel, 1);
	assert.equal(nextPage.student.semester, 2);
	assert.equal(nextPage.student.section, input.section);
	assert.equal(nextPage.plan.curriculum.id, 'c');
});

test('enrolling or moving a student respects the 50-seat section cap', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(`
		INSERT INTO curriculum(id,program_code,name,published_at)
		VALUES ('old','BSIS','Earlier curriculum',1000);
		WITH RECURSIVE roster(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM roster WHERE n < 51)
		INSERT INTO user(id,name,first_name,last_name,email,role)
		SELECT 'seat-' || n,'Student','Student','','seat-' || n || '@example.com','student' FROM roster;
		INSERT INTO student(id,user_id,birth_date,sex)
		SELECT id,id,'2000-01-01','female' FROM user WHERE id LIKE 'seat-%';
		INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level,status)
		SELECT id,id,'old',' a ',2026,1,1,
			CASE id WHEN 'seat-49' THEN 'completed' WHEN 'seat-50' THEN 'dropped'
				WHEN 'seat-51' THEN 'voided' ELSE 'enrolled' END
		FROM student WHERE id LIKE 'seat-%';
	`);
	const first = await f.createStudent({ ...personal, email: 'first-seat@example.com' });
	const second = await f.createStudent({ ...personal, email: 'second-seat@example.com' });
	const firstInput = f.input(first);
	const secondInput = f.input(second);
	const assignment = {
		programCode: firstInput.programCode,
		schoolYearStart: firstInput.schoolYearStart,
		semester: firstInput.semester,
		yearLevel: firstInput.yearLevel,
		section: firstInput.section
	};
	const full = (cause) =>
		status(409)(cause) && cause.body.message.includes('The limit is 50 students');

	assert.equal(f.getEnrollmentSectionCapacity(assignment).occupied, 49);
	const fiftieth = await f.enrollStudent(firstInput);
	assert.deepEqual(f.getEnrollmentSectionCapacity(assignment), {
		occupied: 50,
		limit: 50,
		full: true,
		alreadyAssigned: false
	});
	f.state.role = Role.ADMIN;
	assert.equal(
		f.getEnrollmentSectionCapacity({ ...assignment, enrollmentId: fiftieth.enrollmentId })
			.alreadyAssigned,
		true
	);
	f.state.role = Role.STUDENT;
	assert.throws(() => f.getEnrollmentSectionCapacity(assignment), status(403));
	f.state.role = Role.REGISTRAR;
	await assert.rejects(f.enrollStudent(secondInput), full);
	assert.equal(f.state.enrollmentEmails.length, 1);

	const alternate = await f.enrollStudent({ ...secondInput, section: 'B' });
	const correct = (input, enrollmentId, section) =>
		f.correctStudentEnrollment(
			f.db,
			{
				...input,
				...f.reference(input.userId, enrollmentId),
				currentEnrollmentId: enrollmentId,
				reason: 'Correct section assignment',
				section
			},
			{ id: 'caller', name: 'Registrar', role: Role.REGISTRAR },
			'https://example.com/portal/user/enrollment'
		);
	correct(firstInput, fiftieth.enrollmentId, 'a');
	assert.throws(() => correct(secondInput, alternate.enrollmentId, 'A'), full);
	assert.equal(
		f.sqlite.prepare('SELECT section FROM enrollment WHERE id=?').get(alternate.enrollmentId)
			.section,
		'B'
	);

	f.sqlite.exec("UPDATE enrollment SET status='dropped' WHERE id='seat-1'");
	correct(secondInput, alternate.enrollmentId, 'A');
	assert.equal(
		f.sqlite.prepare('SELECT section FROM enrollment WHERE id=?').get(alternate.enrollmentId)
			.section,
		'A'
	);
});

test('staff create a student without enrollment or academic columns, then enroll the same account', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent({ ...personal, birthDate: '2000-02-29', sex: 'female' });
	assert.match(created.studentId, /^MA-\d{6}-\d{6}$/);
	assert.equal(created.invitationSent, true);
	const record = f.db.select().from(schema.studentData).get();
	assert.equal(record.address, personal.address);
	assert.equal(record.contactNumber, personal.contactNumber);
	assert.equal(record.birthDate, '2000-02-29');
	assert.equal(record.sex, 'female');
	assert.equal(record.currentEnrollmentId, null);
	assert.equal(f.db.select().from(schema.enrollment).all().length, 0);
	for (const field of ['programCode', 'section', 'yearLevel', 'semester', 'applicantId'])
		assert.ok(!(field in record));
	const enrolled = await f.enrollStudent(f.input(created));
	assert.equal(enrolled.userId, created.userId);
	assert.equal(enrolled.studentId, created.studentId);
	const notice = f.db.select().from(schema.notification).get();
	assert.equal(notice.type, 'enrollment_confirmed');
	assert.equal(notice.actorId, 'caller');
	assert.equal(notice.recipientId, created.userId);
	assert.equal(notice.enrollmentId, enrolled.enrollmentId);
	assert.equal(f.state.creates, 1);
	assert.equal(f.state.emails, 1);
	assert.equal(
		f.db.select().from(schema.studentData).get().currentEnrollmentId,
		enrolled.enrollmentId
	);
	const subjects = f.db.select().from(schema.enrollmentSubject).all();
	assert.deepEqual(
		subjects.map((s) => [s.source, s.units]),
		[
			['curriculum', 2.5],
			['extra', 4]
		]
	);
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
});

test('corrected student IDs reserve generated numbers without rewinding the monthly sequence', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const prefix = created.studentId.slice(0, -6);
	const reservedId = prefix + '000042';
	await f.updateStudent({
		...personal,
		userId: created.userId,
		studentId: reservedId,
		original: { ...personal, studentId: created.studentId }
	});
	assert.equal(
		f.sqlite.prepare('SELECT id FROM student WHERE user_id=?').get(created.userId).id,
		reservedId
	);
	const next = await f.createStudent({ ...personal, email: 'next-number@example.com' });
	assert.equal(next.studentId, prefix + '000043');
	await f.updateStudent({
		...personal,
		userId: created.userId,
		studentId: prefix + '000002',
		original: { ...personal, studentId: reservedId }
	});
	const after = await f.createStudent({ ...personal, email: 'after-number@example.com' });
	assert.equal(after.studentId, prefix + '000044');
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
});

test('enrollment requires a teacher and stores the curriculum default or a valid override', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(`
		INSERT INTO user(id, name, first_name, last_name, email, role) VALUES
			('default-teacher', 'Default Teacher', 'Default', 'Teacher', 'default@example.com', 'teacher'),
			('override-teacher', 'Override Teacher', 'Override', 'Teacher', 'override@example.com', 'teacher');
		UPDATE curriculum_subject SET teacher_id = 'default-teacher' WHERE id = 'cs1';
		INSERT INTO subject(id,code,name) VALUES('extra','EXTRA','Extra subject');
	`);
	const assignments = [undefined, 'override-teacher'];
	for (const [index, teacherId] of assignments.entries()) {
		const student = await f.createStudent({
			...personal,
			email: `assigned-${index}@example.com`,
			birthDate: '2000-02-29',
			sex: 'female'
		});
		await assert.rejects(
			f.enrollStudent(
				f.input(student, {
					subjects: [{ id: 's1', units: 3, teacherId: 'caller' }]
				})
			),
			status(400)
		);
		await assert.rejects(
			f.enrollStudent({ ...f.input(student), subjects: [{ id: 'extra', units: 3 }] }),
			status(400)
		);
		const result = await f.enrollStudent(
			f.input(student, { subjects: [{ id: 's1', units: 3, teacherId }] })
		);
		assert.equal(
			f.sqlite
				.prepare('SELECT teacher_id FROM enrollment_subject WHERE enrollment_id = ?')
				.get(result.enrollmentId).teacher_id,
			teacherId === undefined ? 'default-teacher' : teacherId
		);
	}
	f.sqlite.exec("UPDATE curriculum_subject SET teacher_id = 'override-teacher' WHERE id = 'cs1'");
	assert.equal(
		f.sqlite
			.prepare(
				"SELECT count(*) AS count FROM enrollment_subject WHERE teacher_id = 'default-teacher'"
			)
			.get().count,
		1
	);
	assert.throws(
		() => f.sqlite.exec("DELETE FROM user WHERE id = 'override-teacher'"),
		/FOREIGN KEY constraint failed/
	);
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
});

test('prerequisites block both staff roles, concurrent selection, failed and incomplete results; passing unlocks enrollment', async (t) => {
	const f = fixture(t);
	f.db
		.insert(schema.curriculumPrerequisite)
		.values({ curriculumId: 'c', subjectId: 's2', prerequisiteId: 's1' })
		.run();
	const created = await f.createStudent(personal);
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		await assert.rejects(
			f.enrollStudent(f.input(created)),
			(cause) => status(409)(cause) && /requires.*Not completed/.test(cause.body.message)
		);
		assert.equal(f.db.select().from(schema.enrollment).all().length, 0);
		assert.equal(
			f.db
				.select()
				.from(schema.notification)
				.all()
				.filter((entry) => entry.type === 'enrollment_confirmed').length,
			0
		);
	}
	const first = await f.enrollStudent(f.input(created, { subjects: [{ id: 's1', units: 3 }] }));
	f.sqlite
		.prepare(
			'UPDATE enrollment SET finalized_grades=1,submitted_clearance=1,follow_up_completed_at=1 WHERE id=?'
		)
		.run(first.enrollmentId);
	const next = f.input(created, {
		currentEnrollmentId: first.enrollmentId,
		semester: 2,
		acknowledgeGradeConcerns: true,
		subjects: [{ id: 's2', units: 3 }]
	});
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		for (const grade of [4, null]) {
			f.sqlite
				.prepare('UPDATE enrollment_subject SET grade=? WHERE enrollment_id=?')
				.run(grade, first.enrollmentId);
			await assert.rejects(
				f.enrollStudent(next),
				(cause) => status(409)(cause) && /Prerequisites not completed/.test(cause.body.message)
			);
			assert.equal(f.db.select().from(schema.enrollment).all().length, 1);
			assert.equal(
				f.db.select().from(schema.studentData).get().currentEnrollmentId,
				first.enrollmentId
			);
		}
	}
	f.sqlite
		.prepare('UPDATE enrollment_subject SET grade=3 WHERE enrollment_id=?')
		.run(first.enrollmentId);
	assert.equal((await f.enrollStudent(next)).success, true);
});
test('continuing students keep assigned curriculum rules while new students use the active revision', async (t) => {
	const f = fixture(t);
	f.db
		.insert(schema.curriculumPrerequisite)
		.values({ curriculumId: 'c', subjectId: 's2', prerequisiteId: 's1' })
		.run();
	const continuing = await f.createStudent(personal);
	const first = await f.enrollStudent(f.input(continuing, { subjects: [{ id: 's1', units: 3 }] }));
	f.sqlite
		.prepare(
			"UPDATE enrollment SET finalized_grades=1,submitted_clearance=1,status='completed' WHERE id=?"
		)
		.run(first.enrollmentId);
	f.sqlite
		.prepare('UPDATE enrollment_subject SET grade=2 WHERE enrollment_id=?')
		.run(first.enrollmentId);
	f.sqlite.exec(`
		INSERT INTO subject(id,code,name) VALUES('s3','LOGIC','Logic');
		INSERT INTO curriculum(id,program_code,name,published_at) VALUES('revision','BSIS','New revision',1000);
		UPDATE program SET active_curriculum_id='revision';
		UPDATE curriculum SET archived_at=1000 WHERE id='c';
		INSERT INTO curriculum_prerequisite VALUES('revision','s2','s3');
	`);
	const editor = f.enrollmentPage(continuing.userId);
	assert.equal(editor.plan.curriculum.id, 'c');
	assert.deepEqual(
		editor.plan.prerequisites.requirements.map((rule) => rule.prerequisiteId),
		['s1']
	);
	const next = await f.enrollStudent(
		f.input(continuing, {
			currentEnrollmentId: first.enrollmentId,
			semester: 2,
			subjects: [{ id: 's2', units: 3 }]
		})
	);
	assert.equal(
		f.sqlite.prepare('SELECT curriculum_id FROM enrollment WHERE id=?').get(next.enrollmentId)
			.curriculum_id,
		'c'
	);
	const newcomer = await f.createStudent({ ...personal, email: 'newcomer@example.com' });
	await assert.rejects(
		f.enrollStudent(
			f.input(newcomer, { curriculumId: 'revision', subjects: [{ id: 's2', units: 3 }] })
		),
		status(409)
	);
});

test('enrollment confirmation sends after commit and email failure preserves enrollment', async (t) => {
	const f = fixture(t);
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		const created = await f.createStudent({ ...personal, email: role + '@example.com' });
		const input = f.input(created);
		f.state.onEnrollmentEmail = () => {
			assert.equal(f.sqlite.inTransaction, false);
			const current = f.sqlite
				.prepare('SELECT enrollment_id FROM student WHERE user_id=?')
				.get(created.userId).enrollment_id;
			assert.ok(current);
			assert.equal(
				f.sqlite
					.prepare('SELECT count(*) n FROM enrollment_subject WHERE enrollment_id=?')
					.get(current).n,
				2
			);
		};
		f.state.deferEnrollmentEmail = true;
		f.state.enrollmentEmailFail = role === Role.REGISTRAR;
		const pending = f.enrollStudent(input);
		await assert.rejects(f.enrollStudent(input), status(409));
		f.state.finishEnrollmentEmail();
		const result = await pending;
		assert.equal(result.success, true);
		assert.equal(result.notificationSent, role === Role.ADMIN);
		assert.equal(f.state.enrollmentEmails.length, role === Role.ADMIN ? 1 : 2);
		const [to, subject, text] = f.state.enrollmentEmails.at(-1);
		assert.equal(to, role + '@example.com');
		assert.match(subject, /enrollment is confirmed/);
		assert.match(text, /BSIS, Year 1, Section A/);
		assert.match(text, /https:\/\/example.com\/portal\/user\/enrollment/);
	}
});

test('admin and registrar can create, student and anonymous cannot create or enroll', async (t) => {
	const f = fixture(t);
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		await f.createStudent({ ...personal, email: role + '@example.com' });
	}
	for (const role of [Role.STUDENT, null]) {
		f.state.role = role;
		await assert.rejects(f.createStudent(personal), status(role ? 403 : 401));
		await assert.rejects(f.enrollStudent(f.input({ userId: 'missing' })), status(role ? 403 : 401));
	}
	assert.equal(f.state.creates, 2);
});
test('duplicate emails identify existing roles and do not create duplicate student records', async (t) => {
	const f = fixture(t);
	await f.createStudent(personal);
	await assert.rejects(
		f.createStudent({ ...personal, email: 'NEW@EXAMPLE.COM' }),
		(e) => status(409)(e) && e.body.message.includes('student account')
	);
	await assert.rejects(
		f.createStudent({ ...personal, email: 'staff@example.com' }),
		(e) => status(409)(e) && e.body.message.includes('registrar account')
	);
	assert.equal(f.state.creates, 1);
});
test('mail failure keeps student saved; enrollment does not send another invitation', async (t) => {
	const f = fixture(t);
	f.state.mailFail = true;
	const created = await f.createStudent(personal);
	assert.equal(created.invitationSent, false);
	await f.enrollStudent(f.input(created));
	assert.equal(f.state.emails, 1);
});
test('failed student insert compensates only its auth account and rolls back the monthly sequence', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(
		"CREATE TRIGGER fail_student BEFORE INSERT ON student BEGIN SELECT RAISE(ABORT,'SECRET database failure');END;"
	);
	await assert.rejects(f.createStudent(personal), status(500));
	assert.equal(
		f.db
			.select()
			.from(schema.user)
			.all()
			.filter((user) => user.id !== 'fixture-teacher').length,
		1
	);
	assert.equal(f.db.select().from(schema.studentSequence).all().length, 0);
});
test('concurrent/stale enrollment requests cannot duplicate terms or replace current enrollment', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const input = f.input(created);
	const first = await f.enrollStudent(input);
	await assert.rejects(f.enrollStudent(input), status(409));
	await assert.rejects(
		f.enrollStudent({ ...input, currentEnrollmentId: first.enrollmentId }),
		status(409)
	);
	f.sqlite.exec('UPDATE enrollment SET finalized_grades=1, submitted_clearance=1');
	const next = await f.enrollStudent({
		...input,
		currentEnrollmentId: first.enrollmentId,
		acknowledgeGradeConcerns: true,
		semester: 2
	});
	assert.notEqual(next.enrollmentId, first.enrollmentId);
	assert.equal(f.state.creates, 1);
	assert.equal(f.db.select().from(schema.enrollment).all().length, 2);
});

test('reenrollment requires both finalized grades and verified clearance for admin and registrar', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const first = await f.enrollStudent(f.input(created));
	const next = f.input(created, { currentEnrollmentId: first.enrollmentId, semester: 2 });
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		for (const [finalized, clearance] of [
			[0, 0],
			[1, 0],
			[0, 1]
		]) {
			f.sqlite
				.prepare('UPDATE enrollment SET finalized_grades=?,submitted_clearance=?')
				.run(finalized, clearance);
			await assert.rejects(
				f.enrollStudent(next),
				(cause) => status(409)(cause) && cause.body.message.includes('verify clearance')
			);
			assert.equal(f.db.select().from(schema.enrollment).all().length, 1);
			assert.equal(
				f.db.select().from(schema.studentData).get().currentEnrollmentId,
				first.enrollmentId
			);
		}
	}
	f.sqlite.exec('UPDATE enrollment SET finalized_grades=1,submitted_clearance=1');
	await assert.rejects(
		f.enrollStudent(next),
		(cause) => status(409)(cause) && cause.body.message.includes('acknowledge')
	);
	const result = await f.enrollStudent({ ...next, acknowledgeGradeConcerns: true });
	const current = f.db
		.select()
		.from(schema.enrollment)
		.all()
		.find((e) => e.id === result.enrollmentId);
	assert.equal(current.finalizedGrades, false);
	assert.equal(current.submittedClearance, false);
});

test('reenrollment with failed grades requires completed Registrar follow-up for both staff roles', async (t) => {
	const f = fixture(t);
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		const created = await f.createStudent({ ...personal, email: `failed-${role}@example.com` });
		const first = await f.enrollStudent(f.input(created));
		const reference = f.reference(created.userId, first.enrollmentId);
		f.sqlite.prepare('UPDATE user SET setup_complete=1 WHERE id=?').run(created.userId);
		f.sqlite
			.prepare(
				"UPDATE enrollment SET finalized_grades=1,submitted_clearance=1,status='completed' WHERE id=?"
			)
			.run(first.enrollmentId);
		f.sqlite
			.prepare('UPDATE enrollment_subject SET grade=4 WHERE enrollment_id=?')
			.run(first.enrollmentId);
		const next = f.input(created, {
			currentEnrollmentId: first.enrollmentId,
			semester: 2,
			acknowledgeGradeConcerns: true
		});
		const blocked = (cause) =>
			status(409)(cause) && /Registrar.*meeting|meeting.*Registrar/i.test(cause.body.message);
		await assert.rejects(f.enrollStudent(next), blocked);
		const page = f.enrollmentPage(created.userId);
		assert.match(page.enrollmentLockReason, /meeting/i);
		assert.equal(page.plan, null);
		await f.sendEnrollmentMeetingRequest(reference);
		await assert.rejects(f.enrollStudent(next), blocked);
		assert.equal(
			f.sqlite
				.prepare('SELECT count(*) n FROM enrollment WHERE student_id=?')
				.get(created.studentId).n,
			1
		);
		assert.equal(
			f.sqlite.prepare('SELECT enrollment_id FROM student WHERE id=?').get(created.studentId)
				.enrollment_id,
			first.enrollmentId
		);
		await f.completeEnrollmentFollowUp(reference);
		assert.equal(f.enrollmentPage(created.userId).enrollmentLockReason, null);
		const reenrolled = await f.enrollStudent(next);
		assert.notEqual(reenrolled.enrollmentId, first.enrollmentId);

		const passing = await f.createStudent({ ...personal, email: `passing-${role}@example.com` });
		const passingFirst = await f.enrollStudent(f.input(passing));
		f.sqlite
			.prepare(
				"UPDATE enrollment SET finalized_grades=1,submitted_clearance=1,status='completed' WHERE id=?"
			)
			.run(passingFirst.enrollmentId);
		f.sqlite
			.prepare('UPDATE enrollment_subject SET grade=3 WHERE enrollment_id=?')
			.run(passingFirst.enrollmentId);
		await f.enrollStudent(
			f.input(passing, { currentEnrollmentId: passingFirst.enrollmentId, semester: 2 })
		);
	}
});

test('staff can drop and reenroll in the same term without losing the dropped record or subject history', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(
		"INSERT INTO curriculum(id,program_code,name,published_at)VALUES('next-c','BSIS','Next curriculum',1000)"
	);
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		f.sqlite.exec(
			"UPDATE program SET active_curriculum_id='c';UPDATE curriculum SET archived_at=NULL,is_active=1 WHERE id='c'"
		);
		const created = await f.createStudent({ ...personal, email: role + '@example.com' });
		const first = await f.enrollStudent(f.input(created, { section: 'C' }));
		const reference = f.reference(created.userId, first.enrollmentId);
		f.sqlite.prepare('UPDATE enrollment SET finalized_grades=1 WHERE id=?').run(first.enrollmentId);
		f.sqlite
			.prepare('UPDATE enrollment_subject SET grade=5 WHERE enrollment_id=?')
			.run(first.enrollmentId);
		const original = f.sqlite
			.prepare('SELECT * FROM enrollment_subject WHERE enrollment_id=? ORDER BY id')
			.all(first.enrollmentId);
		const notes =
			role === Role.ADMIN ? 'Requested withdrawal at the registrar counter.' : undefined;
		const dropInput = { ...reference, reason: 'financial', notes };
		await assert.rejects(f.dropEnrollment(reference));
		await assert.rejects(f.dropEnrollment({ ...dropInput, reason: 'invalid' }));
		await assert.rejects(f.dropEnrollment({ ...dropInput, notes: 'x'.repeat(1001) }));
		assert.equal(
			f.sqlite.prepare('SELECT status FROM enrollment WHERE id=?').get(first.enrollmentId).status,
			'enrolled'
		);
		for (const deniedRole of [Role.STUDENT, null]) {
			f.state.role = deniedRole;
			await assert.rejects(f.dropEnrollment(dropInput), status(deniedRole ? 403 : 401));
		}
		f.state.role = role;
		await assert.rejects(f.dropEnrollment({ ...dropInput, userId: 'caller' }), status(404));
		f.state.dropEmailFail = role === Role.REGISTRAR;
		const dropped = await f.dropEnrollment({
			...dropInput,
			notes: notes ? `  ${notes}  ` : undefined
		});
		assert.deepEqual(
			f.sqlite
				.prepare('SELECT reason, notes FROM enrollment_drop_details WHERE enrollment_id=?')
				.get(first.enrollmentId),
			{ reason: 'financial', notes: notes ?? null }
		);
		assert.equal(
			f.sqlite
				.prepare(
					"SELECT count(*) n FROM notification WHERE type='enrollment_dropped' AND enrollment_id=? AND actor_id='caller'"
				)
				.get(first.enrollmentId).n,
			1
		);
		assert.equal(dropped.notificationSent, role === Role.ADMIN);
		assert.equal(f.state.dropEmails.at(-1)[0], role + '@example.com');
		assert.doesNotMatch(JSON.stringify(f.state.dropEmails.at(-1)), /financial|registrar counter/i);
		const notice = f.sqlite
			.prepare(
				"SELECT message FROM notification WHERE type='enrollment_dropped' AND enrollment_id=?"
			)
			.get(first.enrollmentId);
		assert.doesNotMatch(notice.message, /financial|registrar counter/i);
		const saved = f.sqlite.prepare('SELECT * FROM enrollment WHERE id=?').get(first.enrollmentId);
		assert.equal(saved.status, 'dropped');
		assert.ok(saved.dropped_at);
		await assert.rejects(f.dropEnrollment({ ...reference, reason: 'financial' }), status(409));
		await assert.rejects(f.verifyEnrollmentClearance(reference), status(409));
		await assert.rejects(
			f.updateEnrollmentGrades({
				...reference,
				grades: [{ id: original[0].id, grade: 3, originalGrade: 5 }]
			}),
			status(403)
		);
		assert.deepEqual(f.getOutstandingSubjects(created.studentId), []);
		// Reenrollment restores the recorded curriculum even after a new one is selected.
		f.sqlite.exec(
			"UPDATE program SET active_curriculum_id='next-c';UPDATE curriculum SET archived_at=1000,is_active=0 WHERE id='c'"
		);
		const page = f.enrollmentPage(created.userId);
		assert.equal(page.restoringDropped, true);
		assert.equal(page.enrollmentLockReason, null);
		assert.equal(page.programCode, 'BSIS');
		assert.equal(page.plan.curriculum.id, 'c');
		assert.equal(page.schoolYearStart, 2026);
		assert.equal(page.student.yearLevel, 1);
		assert.equal(page.student.semester, 1);
		assert.equal(page.student.section, 'C');
		assert.deepEqual(page.gradeConcerns, { failedCount: 0, incompleteCount: 0 });
		assert.deepEqual(page.plan.restoredSubjects.map((entry) => entry.units).sort(), [2.5, 4]);
		const input = f.input(created, {
			currentEnrollmentId: first.enrollmentId,
			section: 'C',
			subjects: page.plan.restoredSubjects
		});
		const reenrolled = await f.enrollStudent(input);
		assert.notEqual(reenrolled.enrollmentId, first.enrollmentId);
		assert.equal(
			f.sqlite.prepare('SELECT status FROM enrollment WHERE id=?').get(first.enrollmentId).status,
			'dropped'
		);
		assert.equal(
			f.sqlite.prepare('SELECT enrollment_id FROM student WHERE user_id=?').get(created.userId)
				.enrollment_id,
			reenrolled.enrollmentId
		);
		assert.deepEqual(
			f.sqlite
				.prepare('SELECT * FROM enrollment_subject WHERE enrollment_id=? ORDER BY id')
				.all(first.enrollmentId),
			original
		);
		assert.equal(
			f.sqlite.prepare('SELECT status FROM enrollment WHERE id=?').get(reenrolled.enrollmentId)
				.status,
			'enrolled'
		);
		assert.equal(
			f.sqlite
				.prepare(
					'SELECT count(*) n FROM enrollment_subject WHERE enrollment_id=? AND grade IS NOT NULL'
				)
				.get(reenrolled.enrollmentId).n,
			0
		);
		await assert.rejects(f.enrollStudent(input), status(409));
		assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
	}
});

test('staff complete an existing follow-up once without changing grades, clearance or enrollment status', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const first = await f.enrollStudent(f.input(created));
	const reference = f.reference(created.userId, first.enrollmentId);
	await assert.rejects(f.completeEnrollmentFollowUp(reference), status(409));
	for (const role of [Role.STUDENT, null]) {
		f.state.role = role;
		await assert.rejects(f.completeEnrollmentFollowUp(reference), status(role ? 403 : 401));
	}
	f.state.role = Role.ADMIN;
	await assert.rejects(
		f.completeEnrollmentFollowUp({ ...reference, userId: 'caller' }),
		status(404)
	);
	f.sqlite.exec('UPDATE enrollment SET finalized_grades=1,meeting_request_sent_at=1000');
	const grades = f.sqlite.prepare('SELECT id,grade FROM enrollment_subject ORDER BY id').all();
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		f.sqlite.exec('UPDATE enrollment SET follow_up_completed_at=NULL');
		const result = await f.completeEnrollmentFollowUp(reference);
		assert.ok(result.followUpCompletedAt instanceof Date);
		const saved = f.db.select().from(schema.enrollment).get();
		assert.ok(saved.followUpCompletedAt instanceof Date);
		assert.equal(saved.submittedClearance, false);
		assert.equal(saved.finalizedGrades, true);
		assert.equal(saved.status, 'enrolled');
		await assert.rejects(f.completeEnrollmentFollowUp(reference), status(409));
	}
	f.sqlite.exec("UPDATE enrollment SET status='dropped',follow_up_completed_at=NULL");
	await assert.rejects(f.completeEnrollmentFollowUp(reference), status(409));
	assert.equal(f.db.select().from(schema.enrollment).get().followUpCompletedAt, null);
	assert.deepEqual(
		f.sqlite.prepare('SELECT id,grade FROM enrollment_subject ORDER BY id').all(),
		grades
	);
});

test('clearance verification enforces staff access, ownership and grade finalization', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const first = await f.enrollStudent(f.input(created));
	const reference = f.reference(created.userId, first.enrollmentId);
	await assert.rejects(f.verifyEnrollmentClearance(reference), status(409));
	assert.equal(f.db.select().from(schema.enrollment).get().submittedClearance, false);
	await assert.rejects(
		f.verifyEnrollmentClearance({ ...reference, userId: 'caller' }),
		status(404)
	);
	f.sqlite.exec("UPDATE user SET setup_complete=1 WHERE role='student'");
	await f.finalizeEnrollmentGrades({
		...reference,
		grades: f.db
			.select()
			.from(schema.enrollmentSubject)
			.all()
			.map(({ id, grade }) => ({ id, grade }))
	});
	for (const role of [Role.STUDENT, null]) {
		f.state.role = role;
		await assert.rejects(f.verifyEnrollmentClearance(reference), status(role ? 403 : 401));
	}
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		f.sqlite.exec('UPDATE enrollment SET submitted_clearance=0');
		const submissionId = crypto.randomUUID();
		f.db
			.insert(schema.clearanceSubmission)
			.values({
				id: submissionId,
				enrollmentId: first.enrollmentId,
				objectKey: `clearance/${submissionId}`,
				filename: 'clearance.jpg',
				contentType: 'image/jpeg',
				size: 100,
				templateRevision: crypto.randomUUID(),
				definition: {},
				corners: [
					{ x: 0, y: 0 },
					{ x: 1, y: 0 },
					{ x: 1, y: 1 },
					{ x: 0, y: 1 }
				],
				report: {
					template: [{ label: 'Template', verdict: 'pass', detail: 'Matched' }],
					offices: [{ label: 'Office marks', verdict: 'pass', detail: 'Present' }],
					identity: load('src/lib/clearance/identity.ts').matchIdentity(
						{ name: 'Student', studentNumber: 'MA-001' },
						{ name: 'Student', studentNumber: 'MA-001' }
					),
					identityCheckVersion: 1,
					identityPresence: {
						name: { label: 'Name writing', verdict: 'pass', detail: 'Present' },
						studentNumber: { label: 'Number writing', verdict: 'pass', detail: 'Present' }
					},
					officeCheckVersion: 2
				},
				status: 'requested',
				uploadedAt: new Date(),
				requestedAt: new Date()
			})
			.onConflictDoUpdate({
				target: schema.clearanceSubmission.enrollmentId,
				set: { id: submissionId, status: 'requested' }
			})
			.run();
		reference.submissionId = submissionId;
		assert.equal((await f.verifyEnrollmentClearance(reference)).submittedClearance, true);
		assert.equal(f.db.select().from(schema.enrollment).get().submittedClearance, true);
		assert.equal(f.db.select().from(schema.enrollment).get().status, 'completed');
		await assert.rejects(f.dropEnrollment({ ...reference, reason: 'financial' }), status(409));
		await assert.rejects(f.verifyEnrollmentClearance(reference), status(409));
	}
});

test('teacher edits only assigned draft grades and staff finalize the reviewed values', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const enrolled = await f.enrollStudent(f.input(created));
	const reference = f.reference(created.userId, enrolled.enrollmentId);
	f.sqlite.exec(`INSERT INTO user(id,name,first_name,last_name,email,role)
		VALUES('other-teacher','Other Teacher','Other','Teacher','other@example.invalid','teacher')`);
	f.sqlite
		.prepare(
			"UPDATE enrollment_subject SET teacher_id = 'other-teacher' WHERE enrollment_id = ? AND subject_id = 's2'"
		)
		.run(enrolled.enrollmentId);
	const readGrades = () =>
		f.sqlite
			.prepare('SELECT id,grade FROM enrollment_subject WHERE enrollment_id=? ORDER BY subject_id')
			.all(enrolled.enrollmentId);
	const [owned, other] = readGrades();
	const edit = (id, grade, originalGrade = null) => ({ id, grade, originalGrade });
	for (const role of [Role.REGISTRAR, Role.ADMIN, Role.STUDENT]) {
		f.state.role = role;
		await assert.rejects(
			f.updateEnrollmentGrades({ ...reference, grades: [edit(owned.id, 2)] }),
			status(403)
		);
	}
	f.state.role = Role.TEACHER;
	await assert.rejects(
		f.updateEnrollmentGrades({ ...reference, grades: [edit(owned.id, 2), edit(other.id, 2)] }),
		status(403)
	);
	assert.deepEqual(readGrades(), [owned, other]);
	const beforeSave = { ...reference };
	await f.updateEnrollmentGrades({ ...reference, grades: [edit(owned.id, 2)] });
	await assert.rejects(
		f.updateEnrollmentGrades({ ...beforeSave, grades: [edit(owned.id, 3, 2)] }),
		status(409)
	);
	await f.updateEnrollmentGrades({ ...reference, grades: [edit(owned.id, 1.75, 2)] });
	assert.deepEqual(readGrades(), [{ ...owned, grade: 1.75 }, other]);
	await assert.rejects(
		f.finalizeEnrollmentGrades({ ...reference, grades: readGrades() }),
		status(403)
	);
	f.sqlite.prepare('UPDATE user SET setup_complete=1 WHERE id=?').run(created.userId);
	f.state.role = Role.REGISTRAR;
	await f.finalizeEnrollmentGrades({ ...reference, grades: readGrades() });
	f.state.role = Role.TEACHER;
	await assert.rejects(
		f.updateEnrollmentGrades({ ...reference, grades: [edit(owned.id, 3, 1.75)] }),
		status(409)
	);
	assert.deepEqual(readGrades(), [{ ...owned, grade: 1.75 }, other]);
});

test('grade finalization sends email after commit, avoids duplicate sends, and survives delivery failure', async (t) => {
	const f = fixture(t);
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		f.state.role = role;
		const created = await f.createStudent({ ...personal, email: role + '@example.com' });
		const first = await f.enrollStudent(f.input(created));
		const reference = {
			...f.reference(created.userId, first.enrollmentId),
			grades: f.sqlite
				.prepare('SELECT id,grade FROM enrollment_subject WHERE enrollment_id=?')
				.all(first.enrollmentId)
		};
		await assert.rejects(f.finalizeEnrollmentGrades(reference), status(409));
		assert.equal(f.state.meetingEmails.length, role === Role.ADMIN ? 0 : 1);
		f.sqlite.prepare('UPDATE user SET setup_complete=1 WHERE id=?').run(created.userId);
		await assert.rejects(
			f.finalizeEnrollmentGrades({
				...reference,
				grades: reference.grades.map((row) => ({ ...row, grade: 2 }))
			}),
			status(409)
		);
		f.state.onEmail = () => {
			assert.equal(f.sqlite.inTransaction, false);
			assert.equal(
				f.sqlite
					.prepare('SELECT finalized_grades FROM enrollment WHERE id=?')
					.get(first.enrollmentId).finalized_grades,
				1
			);
		};
		f.state.deferMeetingEmail = true;
		f.state.meetingEmailFail = role === Role.REGISTRAR;
		if (role === Role.REGISTRAR)
			f.sqlite
				.prepare('UPDATE enrollment SET submitted_clearance=1 WHERE id=?')
				.run(first.enrollmentId);
		const pending = f.finalizeEnrollmentGrades(reference);
		await assert.rejects(f.finalizeEnrollmentGrades(reference), status(409));
		f.state.finishMeetingEmail();
		const result = await pending;
		assert.equal(result.finalizedGrades, true);
		assert.equal(
			f.sqlite
				.prepare(
					"SELECT count(*) n FROM notification WHERE type='grades_finalized' AND enrollment_id=? AND actor_id='caller'"
				)
				.get(first.enrollmentId).n,
			1
		);
		assert.equal(result.notificationSent, role === Role.ADMIN);
		assert.equal(
			f.sqlite.prepare('SELECT status FROM enrollment WHERE id=?').get(first.enrollmentId).status,
			role === Role.REGISTRAR ? 'completed' : 'enrolled'
		);
		assert.equal(f.state.meetingEmails.at(-1)[0], role + '@example.com');
		assert.match(f.state.meetingEmails.at(-1)[1], /grades have been finalized/);
		assert.match(f.state.meetingEmails.at(-1)[2], /Program: Information Systems \(BSIS\)/);
		assert.match(
			f.state.meetingEmails.at(-1)[2],
			/https:\/\/example.com\/portal\/user\/enrollment/
		);
		assert.equal(f.state.meetingEmails.length, role === Role.ADMIN ? 1 : 2);
	}
});

test('meeting requests validate concerns and ownership, retry failed email, and prevent duplicate delivery', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const first = await f.enrollStudent(f.input(created));
	const reference = f.reference(created.userId, first.enrollmentId);
	await assert.rejects(f.sendEnrollmentMeetingRequest(reference), status(409));
	for (const role of [Role.STUDENT, null]) {
		f.state.role = role;
		await assert.rejects(f.sendEnrollmentMeetingRequest(reference), status(role ? 403 : 401));
	}
	f.state.role = Role.ADMIN;
	await assert.rejects(
		f.sendEnrollmentMeetingRequest({ ...reference, userId: 'caller' }),
		status(404)
	);
	f.sqlite.exec('UPDATE enrollment SET finalized_grades=1; UPDATE enrollment_subject SET grade=3');
	await assert.rejects(f.sendEnrollmentMeetingRequest(reference), status(409));
	assert.equal(f.state.meetingEmails.length, 0);
	f.sqlite.exec(
		"UPDATE enrollment_subject SET grade=3.01 WHERE source='curriculum'; UPDATE enrollment_subject SET grade=NULL WHERE source='extra'"
	);
	f.state.meetingEmailFail = true;
	await assert.rejects(f.sendEnrollmentMeetingRequest(reference), status(502));
	let saved = f.db.select().from(schema.enrollment).get();
	assert.equal(saved.meetingRequestSentAt, null);
	assert.equal(saved.meetingRequestStartedAt, null);
	f.state.meetingEmailFail = false;
	f.state.deferMeetingEmail = true;
	const sending = f.sendEnrollmentMeetingRequest(reference);
	assert.equal(f.db.select().from(schema.enrollment).get().meetingRequestSentAt, null);
	await assert.rejects(f.sendEnrollmentMeetingRequest(reference), status(409));
	f.state.finishMeetingEmail();
	const result = await sending;
	assert.ok(result.meetingRequestSentAt instanceof Date);
	assert.equal(
		f.sqlite
			.prepare(
				"SELECT count(*) n FROM notification WHERE type='meeting_request' AND enrollment_id=? AND actor_id='caller'"
			)
			.get(first.enrollmentId).n,
		1
	);
	saved = f.db.select().from(schema.enrollment).get();
	assert.ok(saved.meetingRequestSentAt instanceof Date);
	assert.equal(saved.meetingRequestStartedAt, null);
	assert.equal(f.state.meetingEmails.length, 2);
	assert.equal(f.state.meetingEmails[1][0], personal.email);
	assert.match(f.state.meetingEmails[1][2], /Registrar's Office/);
	await assert.rejects(f.sendEnrollmentMeetingRequest(reference), status(409));
	assert.equal(f.state.meetingEmails.length, 2);
	f.state.role = Role.REGISTRAR;
	f.state.deferMeetingEmail = false;
	f.sqlite.exec('UPDATE enrollment SET meeting_request_sent_at=NULL,meeting_request_started_at=1');
	await f.sendEnrollmentMeetingRequest(reference);
	assert.equal(f.state.meetingEmails.length, 3);
	// Newer migrations must prevent an out-of-order rollback from discarding dependent data.
	const grades = f.sqlite.prepare('SELECT id,grade FROM enrollment_subject ORDER BY id').all();
	assert.throws(
		() => f.sqlite.exec(readFileSync('drizzle/rollback/0031_student_demographics.sql', 'utf8')),
		/CHECK constraint failed/
	);
	f.sqlite.exec('ROLLBACK');
	assert.equal(f.sqlite.prepare('SELECT count(*) n FROM enrollment').get().n, 1);
	assert.deepEqual(
		f.sqlite.prepare('SELECT id,grade FROM enrollment_subject ORDER BY id').all(),
		grades
	);
	migrate(f.db, { migrationsFolder: 'drizzle' });
	assert.ok(f.db.select().from(schema.enrollment).get().meetingRequestSentAt instanceof Date);
});
test('enrollment rejects invalid curricula, units, duplicate subjects, and wrong student accounts without writes', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	for (const patch of [
		{ curriculumId: 'stale' },
		{ yearLevel: 5 },
		{ semester: 3 },
		{ subjects: [{ id: 'missing', units: 3 }] },
		{
			subjects: [
				{ id: 's1', units: 3 },
				{ id: 's1', units: 4 }
			]
		},
		{ userId: 'caller' }
	])
		await assert.rejects(f.enrollStudent(f.input(created, patch)));
	await assert.rejects(f.enrollStudent(f.input(created, { subjects: [{ id: 's1', units: 0 }] })));
	assert.equal(f.db.select().from(schema.enrollment).all().length, 0);
});

test('failed enrollment preserves the student account and rolls back subjects and current link', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	f.sqlite.exec(
		"CREATE TRIGGER fail_enrollment_subject BEFORE INSERT ON enrollment_subject BEGIN SELECT RAISE(ABORT,'SECRET subject database failure');END;"
	);
	await assert.rejects(f.enrollStudent(f.input(created)), status(500));
	assert.equal(f.db.select().from(schema.studentData).get().currentEnrollmentId, null);
	assert.equal(f.db.select().from(schema.enrollment).all().length, 0);
	assert.equal(
		f.db
			.select()
			.from(schema.user)
			.all()
			.filter((user) => user.id !== 'fixture-teacher').length,
		2
	);
	assert.equal(f.state.emails, 1);
	assert.equal(f.state.enrollmentEmails.length, 0);
});

function legacy(t) {
	const sqlite = new Database(':memory:');
	t.after(() => sqlite.close());
	// This fixture exercises 0023 specifically, independent of later migrations.
	const migrations = readMigrationFiles({ migrationsFolder: 'drizzle' }).slice(0, 24);
	for (const migration of migrations.slice(0, -1))
		sqlite.transaction(() => {
			for (const sql of migration.sql) sqlite.exec(sql);
		})();
	sqlite.pragma('foreign_keys = ON');
	sqlite.exec(`INSERT INTO user(id,name,email,role)VALUES('old','Old Student','old@example.com','student'),('staff','Staff','staff@example.com','registrar');
 INSERT INTO program(id,code,name)VALUES('p','BSIS','Information Systems');INSERT INTO curriculum(id,program_code,name,published_at)VALUES('c','BSIS','Published',1000);
 INSERT INTO applicant(id,user_id,application_id,name,program_code,year_level,date_applied,email,contact_number,address,created_at,updated_at)VALUES
 ('a1','old','MA-202610-000012','Old Student','BSIS',1,1000,'old@example.com','0917','Old Address',1000,2000),('a2',null,'MA-202610-000013','Waiting Student','BSIS',1,1000,'waiting@example.com','0918','Waiting Address',1000,2000);
 INSERT INTO student(id,user_id,applicant_id)VALUES('MA-202610-000012','old','a1');INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level,finalized_grades)VALUES('e','MA-202610-000012','c','A',2026,1,1,1);UPDATE student SET enrollment_id='e';
 INSERT INTO subject(id,code,name)VALUES('s','IS101','Introduction');INSERT INTO enrollment_subject(id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade,added_by)VALUES('es','e','s','extra','IS101','Introduction',3,2.5,'staff');`);
	return {
		sqlite,
		apply: () =>
			sqlite.transaction(() => {
				for (const sql of migrations.at(-1).sql) sqlite.exec(sql);
			})()
	};
}
test('migration preserves profiles, numbers, current enrollment and grades; waiting applicants become unenrolled students', (t) => {
	const f = legacy(t);
	f.apply();
	assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM student').get().n, 2);
	assert.deepEqual(
		f.sqlite
			.prepare("SELECT address,contact_number,enrollment_id FROM student WHERE user_id='old'")
			.get(),
		{ address: 'Old Address', contact_number: '0917', enrollment_id: 'e' }
	);
	assert.equal(f.sqlite.prepare('SELECT grade FROM enrollment_subject').get().grade, 2.5);
	assert.equal(
		f.sqlite.prepare('SELECT finalized_grades FROM enrollment').get().finalized_grades,
		1
	);
	assert.equal(
		f.sqlite.prepare('SELECT last_number FROM student_sequence WHERE year=2026 AND month=10').get()
			.last_number,
		13
	);
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
	assert.equal(
		f.sqlite.prepare("SELECT name FROM sqlite_master WHERE name='applicant'").get(),
		undefined
	);
});
test('migration aborts ambiguous existing emails without partially deleting applicant data', (t) => {
	const f = legacy(t);
	f.sqlite.exec("UPDATE applicant SET email='staff@example.com' WHERE id='a2'");
	assert.throws(f.apply);
	assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM applicant').get().n, 2);
	assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM student').get().n, 1);
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
});

test('monthly sequence increments and an exhausted month creates no orphan auth account', async (t) => {
	const f = fixture(t);
	const first = await f.createStudent(personal);
	const second = await f.createStudent({ ...personal, email: 'second@example.com' });
	assert.equal(Number(second.studentId.slice(-6)), Number(first.studentId.slice(-6)) + 1);
	f.sqlite.exec('UPDATE student_sequence SET last_number=999999');
	await assert.rejects(f.createStudent({ ...personal, email: 'third@example.com' }), status(409));
	assert.equal(f.db.select().from(schema.studentData).all().length, 2);
	assert.equal(
		f.db
			.select()
			.from(schema.user)
			.all()
			.filter((user) => user.id !== 'fixture-teacher').length,
		3
	);
	migrate(f.db, { migrationsFolder: 'drizzle' });
	assert.equal(f.db.select().from(schema.studentData).all().length, 2);
});

test('rollback refuses to invent academic details, then preserves profiles and history when enrollment exists', (t) => {
	const f = legacy(t);
	f.apply();
	const rollback = readFileSync('drizzle/rollback/0023_student_first.sql', 'utf8');
	assert.throws(() => f.sqlite.exec(rollback));
	f.sqlite.exec('ROLLBACK');
	assert.equal(f.sqlite.prepare('SELECT count(*) n FROM student').get().n, 2);
	f.sqlite.exec(
		"INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level)VALUES('e2','MA-202610-000013','c','B',2026,1,1);UPDATE student SET enrollment_id='e2' WHERE id='MA-202610-000013';CREATE TABLE __drizzle_migrations(id integer,hash text,created_at integer);"
	);
	f.sqlite.exec(rollback);
	assert.equal(f.sqlite.prepare('SELECT count(*) n FROM applicant').get().n, 2);
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
	f.apply();
	assert.equal(
		f.sqlite.prepare("SELECT address FROM student WHERE id='MA-202610-000013'").get().address,
		'Waiting Address'
	);
	assert.equal(f.sqlite.prepare('SELECT grade FROM enrollment_subject').get().grade, 2.5);
});

test('outstanding-subject suggestions use latest finalized results, deduplicate attempts and stay scoped to the student', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	await f.enrollStudent(f.input(created));
	f.sqlite.exec('UPDATE enrollment SET finalized_grades=1; UPDATE enrollment_subject SET grade=5');
	assert.equal(f.getOutstandingSubjects(created.studentId).length, 2);
	const other = await f.createStudent({ ...personal, email: 'other@example.com' });
	const otherEnrollment = await f.enrollStudent(f.input(other));
	f.sqlite
		.prepare('UPDATE enrollment SET finalized_grades=1 WHERE id=?')
		.run(otherEnrollment.enrollmentId);
	f.sqlite
		.prepare('UPDATE enrollment_subject SET grade=1 WHERE enrollment_id=?')
		.run(otherEnrollment.enrollmentId);
	f.sqlite
		.prepare(
			"INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level,finalized_grades) VALUES('retake',?,'c','A',2026,2,1,1),('provisional',?,'c','A',2027,1,2,0)"
		)
		.run(created.studentId, created.studentId);
	f.sqlite
		.exec(`INSERT INTO enrollment_subject(id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade,added_by, teacher_id) VALUES
		('passed-retake','retake','s1','extra','IS101','Introduction',3,3,'caller', 'fixture-teacher'),
		('failed-retake','retake','s2','extra','IS201','Programming',4.5,4,'caller', 'fixture-teacher'),
		('pending-retake','provisional','s2','extra','IS201','Programming',3,1,'caller', 'fixture-teacher')`);
	const failed = f.getOutstandingSubjects(created.studentId);
	assert.equal(failed.length, 1);
	assert.equal(failed[0].id, 's2');
	assert.equal(failed[0].grade, 4);
	assert.equal(failed[0].units, 4.5);
	assert.equal(failed[0].semester, 2);
	assert.deepEqual(f.getOutstandingSubjects(other.studentId), []);
	f.sqlite.exec("UPDATE enrollment_subject SET grade=NULL WHERE id='failed-retake'");
	assert.equal(f.getOutstandingSubjects(created.studentId).length, 1);
	assert.equal(f.getOutstandingSubjects(created.studentId)[0].grade, null);
	f.sqlite.exec("UPDATE enrollment_subject SET grade=3 WHERE id='failed-retake'");
	assert.deepEqual(f.getOutstandingSubjects(created.studentId), []);
});

test('enrollment page resolves existing student, program selection, and active curriculum', async (t) => {
	const f = fixture(t);
	const created = await f.createStudent(personal);
	const page = f.pageLoad;
	const event = {
		locals: { user: { id: 'caller', role: Role.REGISTRAR }, session: {} },
		params: { userId: created.userId },
		url: new URL('https://example.com/user/students/u/enroll')
	};
	assert.equal(page(event).plan, null);
	const selected = page({ ...event, url: new URL(event.url + '?programCode=BSIS') });
	assert.equal(selected.student.name, personal.name);
	assert.equal(selected.plan.curriculum.id, 'c');
	assert.equal(selected.plan.entries.length, 2);
	assert.deepEqual(selected.plan.outstandingSubjects, []);
	assert.equal(selected.student.section, '');
	const first = await f.enrollStudent(f.input(created, { section: 'D' }));
	f.sqlite
		.prepare('UPDATE enrollment SET finalized_grades=1,submitted_clearance=1 WHERE id=?')
		.run(first.enrollmentId);
	const next = page(event);
	assert.equal(next.programCode, 'BSIS');
	assert.equal(next.plan.curriculum.id, 'c');
	assert.equal(next.student.section, 'D');
	assert.equal(next.student.semester, 2);
	assert.equal(next.student.yearLevel, 1);
	assert.equal(next.schoolYearStart, 2026);
	f.sqlite.prepare('UPDATE enrollment SET semester=2 WHERE id=?').run(first.enrollmentId);
	const nextYear = page(event);
	assert.equal(nextYear.student.semester, 1);
	assert.equal(nextYear.student.yearLevel, 2);
	assert.equal(nextYear.schoolYearStart, 2027);
	assert.equal(nextYear.student.section, 'D');
	// Custom three-semester curricula advance to semester three before rolling over.
	f.sqlite.exec('UPDATE curriculum SET semesters=3');
	assert.equal(page(event).student.semester, 3);
	assert.equal(page(event).schoolYearStart, 2026);
	f.sqlite.exec("UPDATE program SET is_active=0 WHERE code='BSIS'");
	assert.equal(page(event).programCode, '');
	assert.equal(page(event).plan, null);
	assert.throws(() => page({ ...event, params: { userId: 'caller' } }), status(404));
	assert.throws(
		() => page({ ...event, locals: { user: { id: 'caller', role: Role.STUDENT }, session: {} } }),
		status(403)
	);
});

test('migration creates student records for older student accounts without applicants', (t) => {
	const f = legacy(t);
	f.sqlite.exec(
		"INSERT INTO user(id,name,email,role)VALUES('orphan','Older Student','orphan@example.com','student')"
	);
	f.apply();
	const record = f.sqlite.prepare("SELECT * FROM student WHERE user_id='orphan'").get();
	assert.match(record.id, /^MA-\d{6}-\d{6}$/);
	assert.equal(record.enrollment_id, null);
	assert.deepEqual(f.sqlite.pragma('foreign_key_check'), []);
});
test('student numbering starts at one in a new month even when the preceding month is full', async (t) => {
	const f = fixture(t);
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: 'Asia/Manila',
		year: 'numeric',
		month: '2-digit'
	}).formatToParts(new Date());
	const year = Number(parts.find((p) => p.type === 'year').value),
		month = Number(parts.find((p) => p.type === 'month').value);
	f.db
		.insert(schema.studentSequence)
		.values({
			year: month === 1 ? year - 1 : year,
			month: month === 1 ? 12 : month - 1,
			lastNumber: 999999
		})
		.run();
	const created = await f.createStudent(personal);
	assert.equal(created.studentId.slice(-6), '000001');
});

test('student filters combine current enrollment fields without matching enrollment history', async (t) => {
	const f = fixture(t);
	const alice = await f.createStudent(personal);
	const bob = await f.createStudent({ ...personal, firstName: 'Bob', email: 'bob@example.com' });
	const waiting = await f.createStudent({
		...personal,
		firstName: 'Waiting',
		email: 'waiting@example.com'
	});
	f.sqlite.exec(
		"INSERT INTO program(id,code,name)VALUES('act','ACT','Computer Technology');INSERT INTO curriculum(id,program_code,name,published_at)VALUES('c2','ACT','ACT Curriculum',1000);UPDATE program SET active_curriculum_id='c2' WHERE code='ACT';"
	);
	await f.enrollStudent(f.input(alice));
	await f.enrollStudent(
		f.input(bob, {
			programCode: 'ACT',
			curriculumId: 'c2',
			yearLevel: 2,
			semester: 2,
			section: 'B',
			subjects: [
				{ id: 's1', units: 2.5, teacherId: 'fixture-teacher' },
				{ id: 's2', units: 4, teacherId: 'fixture-teacher' }
			]
		})
	);
	f.sqlite
		.prepare(
			"INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level)VALUES('historic',?,'c2','B',2025,2,2)"
		)
		.run(alice.studentId);
	const fields = load('src/lib/components/Filter/fields.ts');
	const academicFields = fields.filterFields(schema.studentEnrollmentFilterSchema);
	for (const field of academicFields) {
		assert.deepEqual(fields.filterKeys(field), [field.key]);
		assert.equal(field.group, 'Current enrollment');
	}
	assert.deepEqual(academicFields.find((field) => field.key === 'section').options, [
		'A',
		'B',
		'C',
		'D'
	]);
	const filters = load('src/lib/server/filters.ts', {
		'#lib/components/Filter/fields.js': fields,
		'@sveltejs/kit': { error }
	});
	const { load: page } = load('src/routes/user/students/+page.server.ts', {
		'#lib/server/enrollment-worklist.js': load('src/lib/server/enrollment-worklist.ts', {
			'#lib/Roles.js': { Role },
			'#lib/schema.js': schema
		}),
		'#lib/Roles.js': { Role },
		'#lib/students.js': load('src/lib/students.ts', {
			'./person-name': load('src/lib/person-name.ts'),
			'./student-demographics': load('src/lib/student-demographics.ts')
		}),
		'#lib/schema.js': schema,
		'#lib/server/auth.js': { validateUser },
		'#lib/server/db/index.js': { db: f.db },
		'#lib/server/filters.js': filters,
		'#lib/components/Table/TableValues.js': { MAX_ITEMS_PER_PAGE: 20 },
		'@sveltejs/kit': { error, redirect }
	});
	const request = (query) =>
		page({
			locals: { user: { id: 'caller', role: Role.REGISTRAR }, session: {} },
			url: new URL('https://example.com/user/students?' + query)
		});
	for (const [query, expected] of [
		['filter.programCode=ACT', [bob.userId]],
		['filter.programCode=AC', []],
		['filter.yearLevel=1', [alice.userId]],
		['filter.yearLevel=2', [bob.userId]],
		['filter.section=B', [bob.userId]],
		['filter.semester=2', [bob.userId]],
		['filter.hasCurrentEnrollment=No', [waiting.userId]],
		['filter.hasCurrentEnrollment=Yes', [bob.userId, alice.userId]],
		[
			'filter.programCode=BSIS&filter.yearLevel=1&filter.section=A&filter.semester=1&filter.hasCurrentEnrollment=Yes',
			[alice.userId]
		],
		['filter.programCode=BSIS&filter.hasCurrentEnrollment=No', []],
		['q=Waiting&filter.hasCurrentEnrollment=No', [waiting.userId]]
	]) {
		const result = await request(query);
		assert.deepEqual(
			result.users.map((u) => u.id),
			expected,
			query
		);
		assert.equal(result.total, expected.length, query);
	}
	f.sqlite.exec(
		"INSERT INTO program(id,code,name,is_active)VALUES('unused','UNUSED','Unused program',0)"
	);
	assert.deepEqual((await request('')).filterOptions, {
		programCode: ['ACT', 'BSIS', 'UNUSED'],
		yearLevel: ['1', '2'],
		semester: ['1', '2']
	});
	await assert.rejects(request('filter.semester=invalid'), status(400));
	await assert.rejects(request('filter.section=E'), status(400));
});

test('invalid student age or phone fails before account creation, numbering, or invitations', async (t) => {
	const f = fixture(t);
	for (const invalid of [
		{ birthDate: load('src/lib/student-demographics.ts').todayInManila() },
		{ contactNumber: '0917' },
		{ contactNumber: '091234567890' }
	])
		await assert.rejects(f.createStudent({ ...personal, ...invalid }), (cause) =>
			cause.issues?.some((issue) => issue.path[0] === Object.keys(invalid)[0])
		);
	assert.equal(f.state.creates, 0);
	assert.equal(f.state.emails, 0);
	assert.equal(f.db.select().from(schema.studentData).all().length, 0);
	assert.equal(f.db.select().from(schema.studentSequence).all().length, 0);
});

const csvRows = (...rows) =>
	'first_name,last_name,email,birth_date,sex,contact_number,address\n' +
	rows
		.map(
			(email, index) =>
				'Student' + index + ',Test,' + email + ',2000-01-01,female,09171234567,"Malolos, Bulacan"'
		)
		.join('\n');
test('staff CSV import validates every required field before creating accounts and generates student numbers', async (t) => {
	for (const role of [Role.ADMIN, Role.REGISTRAR]) {
		const f = fixture(t);
		f.state.role = role;
		const csv = csvRows('one@example.com', 'two@example.com');
		const preview = await f.previewStudentCsv({ csv });
		assert.equal(preview.rows.length, 2);
		assert.deepEqual(preview.issues, []);
		assert.equal(f.state.creates, 0);
		const result = await f.importStudentCsv({ csv });
		assert.equal(result.results.length, 2);
		assert(result.results.every((row) => row.status === 'created' && row.invitationSent));
		assert.equal(f.state.creates, 2);
		assert.equal(f.state.emails, 2);
		assert.equal(new Set(result.results.map((row) => row.studentId)).size, 2);
		assert(
			f.db
				.select()
				.from(schema.studentData)
				.all()
				.every((row) => row.currentEnrollmentId === null)
		);
		assert.equal(f.db.select().from(schema.enrollment).all().length, 0);
		const repeated = await f.importStudentCsv({ csv });
		assert.equal(repeated.issues.length, 2);
		assert.equal(repeated.results.length, 0);
		assert.equal(f.state.creates, 2);
	}
});
test('CSV imports valid students and returns incorrect fields for repair', async (t) => {
	const f = fixture(t);
	const mixed = await f.importStudentCsv({
		csv: csvRows('valid@example.com', 'repair@example.com').replace(
			'repair@example.com,2000-01-01',
			'repair@example.com,2020-01-01'
		)
	});
	assert.deepEqual(
		mixed.results.map(({ email }) => email),
		['valid@example.com']
	);
	assert.equal(mixed.repairs[0].values.birthDate, '2020-01-01');
	assert.equal(mixed.repairs[0].issues[0].field, 'birthDate');
	assert.equal(f.db.select().from(schema.enrollment).all().length, 0);
	const duplicate = await f.importStudentCsv({
		csv: csvRows('same@example.com', 'SAME@example.com')
	});
	assert.equal(duplicate.results.length, 1);
	assert.equal(duplicate.repairs[0].issues[0].field, 'email');
	const beforeInvalid = f.state.creates;
	for (const csv of [
		csvRows('ok@example.com').replace('2000-01-01', '2020-01-01'),
		csvRows('ok@example.com').replace('09171234567', '0917')
	]) {
		const result = await f.importStudentCsv({ csv });
		assert(result.issues.length);
		assert.equal(result.results.length, 0);
		assert.equal(f.state.creates, beforeInvalid);
	}
	const csv = csvRows('one@example.com');
	await f.previewStudentCsv({ csv });
	await f.createStudent({ ...personal, email: 'one@example.com' });
	assert((await f.importStudentCsv({ csv })).issues.length);
	assert.equal(f.state.creates, beforeInvalid + 1);
	for (const role of [Role.STUDENT, null]) {
		f.state.role = role;
		await assert.rejects(f.previewStudentCsv({ csv }), status(role ? 403 : 401));
		await assert.rejects(f.importStudentCsv({ csv }), status(role ? 403 : 401));
	}
});
test('CSV import preserves created accounts on mail failure and stops after an uncertain creation failure', async (t) => {
	const f = fixture(t);
	f.state.mailFail = true;
	const result = await f.importStudentCsv({ csv: csvRows('mail@example.com') });
	assert.equal(result.results[0].status, 'created');
	assert.equal(result.results[0].invitationSent, false);
	assert.equal(f.db.select().from(schema.studentData).all().length, 1);
	f.state.authFail = true;
	const failed = await f.importStudentCsv({
		csv: csvRows('failed@example.com', 'unattempted@example.com')
	});
	assert.equal(failed.results.length, 2);
	assert(failed.results.every((row) => row.status === 'failed'));
	assert.match(failed.results[1].message, /Not attempted/);
	assert(!JSON.stringify(failed).includes('SECRET'));
	assert.equal(f.db.select().from(schema.studentData).all().length, 1);
});
