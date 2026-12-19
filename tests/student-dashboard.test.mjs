import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { redirect } from '@sveltejs/kit';

const require = createRequire(import.meta.url);
function loadModule(filename, dependencies = {}, sourceOverride) {
	const source = sourceOverride ?? readFileSync(new URL('../' + filename, import.meta.url), 'utf8');
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	});
	const exports = {};
	new Function('require', 'exports', outputText)((id) => dependencies[id] ?? require(id), exports);
	return exports;
}
const roles = loadModule('src/lib/Roles.ts');
const { Role } = roles;
const teacherFilters = loadModule('src/routes/user/teacher/filters.ts');
const schema = loadModule('src/lib/schema.ts', {
	'#lib/Roles.js': { Role },
	'./email': loadModule('src/lib/email.ts')
});
const authSource = readFileSync('src/lib/server/auth.ts', 'utf8');
const guard = ts
	.createSourceFile('auth.ts', authSource, ts.ScriptTarget.Latest, true)
	.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'validateUser')
	.getText();
const error = (status, message) => {
	throw Object.assign(new Error(message), { status });
};
const { validateUser } = loadModule(
	'',
	{ '@sveltejs/kit': { error } },
	"import {error} from '@sveltejs/kit';\n" + guard
);

function fixture(t, finalized = true) {
	const sqlite = new Database(':memory:');
	t.after(() => sqlite.close());
	const db = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder: 'drizzle' });
	sqlite.exec(
		"INSERT INTO user(id,name,first_name,last_name,email,role) VALUES ('fixture-teacher','Fixture Teacher','Fixture','Teacher','fixture-teacher@example.invalid','teacher');"
	);
	sqlite.pragma('foreign_keys = ON');
	sqlite.exec(`
		INSERT INTO user(id,name,email,role,first_name,last_name) VALUES ('u','Maria Cruz','maria@example.com','student','Maria','Cruz'),
		('other','Other Student','other@example.com','student','Other','Student'),
		('empty','New Student','new@example.com','student','New','Student');
		INSERT INTO student(id,user_id,birth_date,sex) VALUES ('MA-001','u','2000-01-01','female'), ('MA-002','other','2000-01-01','female');
		INSERT INTO program (id, code, name) VALUES ('p', 'BSIS', 'Information Systems');
		INSERT INTO curriculum (id, program_code, name) VALUES ('c', 'BSIS', 'Curriculum');
		INSERT INTO enrollment (id, student_id, curriculum_id, section, school_year_start, semester, year_level, status, finalized_grades) VALUES
		('current', 'MA-001', 'c', 'B', 2026, 1, 2, 'enrolled', ${Number(finalized)}),
		('newer', 'MA-001', 'c', 'C', 2027, 1, 3, 'enrolled', 0),
		('private', 'MA-002', 'c', 'Z', 2026, 1, 1, 'enrolled', 1);
		UPDATE student SET enrollment_id = 'current' WHERE user_id = 'u';
		UPDATE student SET enrollment_id = 'private' WHERE user_id = 'other';
	`);
	for (const [index, grade] of [1, 2.99, 3, 3.01, 5, null].entries()) {
		sqlite
			.prepare('INSERT INTO subject (id, code, name) VALUES (?, ?, ?)')
			.run(`s${index}`, `S${index}`, `Subject ${index}`);
		sqlite
			.prepare(
				`INSERT INTO enrollment_subject (id, enrollment_id, subject_id, source, subject_code, subject_name, units, grade, added_by, teacher_id)
			VALUES (?, 'current', ?, 'extra', ?, ?, 3, ?, 'u', 'fixture-teacher')`
			)
			.run(`es${index}`, `s${index}`, `S${index}`, `Published subject ${index}`, grade);
	}
	sqlite
		.prepare(
			`INSERT INTO enrollment_subject (id, enrollment_id, subject_id, source, subject_code, subject_name, units, grade, added_by, teacher_id)
		VALUES ('private-subject', 'private', 's0', 'extra', 'SECRET', 'Private subject', 3, 5, 'other', 'fixture-teacher')`
		)
		.run();
	const dependencies = {
		'#lib/components/Table/TableValues.js': { MAX_ITEMS_PER_PAGE: 10 },
		'#lib/students.js': loadModule('src/lib/students.ts', {
			'./person-name': loadModule('src/lib/person-name.ts'),
			'./student-demographics': loadModule('src/lib/student-demographics.ts')
		}),
		'#lib/server/filters.js': loadModule('src/lib/server/filters.ts', {
			'#lib/components/Filter/fields.js': loadModule('src/lib/components/Filter/fields.ts'),
			'@sveltejs/kit': { error }
		}),
		'#lib/enrollment-grades.js': loadModule('src/lib/enrollment-grades.ts'),
		'#lib/Roles.js': roles,
		'#lib/schema.js': schema,
		'#lib/server/db/index.js': { db },
		'#lib/server/auth.js': { validateUser },
		'@sveltejs/kit': { error }
	};
	dependencies['#lib/server/enrollment-worklist.js'] = loadModule(
		'src/lib/server/enrollment-worklist.ts',
		dependencies
	);
	dependencies['#lib/server/student-enrollment.js'] = loadModule(
		'src/lib/server/student-enrollment.ts',
		dependencies
	);
	dependencies['#lib/server/student-dashboard.js'] = loadModule(
		'src/lib/server/student-dashboard.ts',
		dependencies
	);
	dependencies['#lib/server/staff-dashboard.js'] = loadModule(
		'src/lib/server/staff-dashboard.ts',
		dependencies
	);
	dependencies['#lib/server/notifications.js'] = loadModule(
		'src/lib/server/notifications.ts',
		dependencies
	);
	dependencies['#lib/server/clearance-settings.js'] = loadModule(
		'src/lib/server/clearance-settings.ts',
		dependencies
	);
	dependencies['#lib/server/teacher-assignments.js'] = loadModule(
		'src/lib/server/teacher-assignments.ts',
		dependencies
	);
	dependencies['#lib/server/teacher-dashboard.js'] = loadModule(
		'src/lib/server/teacher-dashboard.ts',
		dependencies
	);
	const { load } = loadModule('src/routes/user/dashboard/+page.server.ts', dependencies);
	const teacherDependencies = {
		...dependencies,
		'../filters.js': teacherFilters,
		'@sveltejs/kit': { redirect }
	};
	const teacherSubjectsLoad = loadModule(
		'src/routes/user/teacher/subjects/+page.server.ts',
		teacherDependencies
	).load;
	const teacherStudentsLoad = loadModule(
		'src/routes/user/teacher/students/+page.server.ts',
		teacherDependencies
	).load;
	const teacherGradesLoad = loadModule(
		'src/routes/user/teacher/students/[studentId]/grades/+page.server.ts',
		{
			...teacherDependencies,
			'$app/paths': { resolve: (path) => path },
			'@sveltejs/kit': { error }
		}
	).load;
	const historyLoad = loadModule('src/routes/user/enrollment/+page.server.ts', dependencies).load;
	const studentsLoad = loadModule('src/routes/user/students/+page.server.ts', {
		...dependencies,
		'@sveltejs/kit': { error, redirect }
	}).load;
	const event = (id = 'u', role = Role.STUDENT) => ({
		locals: {
			user: role ? { id, role, name: id === 'u' ? 'Maria Cruz' : 'Other Student' } : null,
			session: role ? {} : null
		},
		params: { userId: 'other' },
		url: new URL('https://example.com/user/dashboard?userId=other')
	});
	return {
		sqlite,
		staff: (role, now) =>
			dependencies['#lib/server/staff-dashboard.js'].getStaffDashboard(role, now),
		load: (id, role) => load(event(id, role)),
		teacherSubjects: (id, role, query = '') =>
			teacherSubjectsLoad({
				...event(id, role),
				url: new URL(`https://example.com/user/teacher/subjects${query}`)
			}),
		teacherStudents: (id, role, query = '') =>
			teacherStudentsLoad({
				...event(id, role),
				url: new URL(`https://example.com/user/teacher/students${query}`)
			}),
		teacherGrades: (id, role, studentId) =>
			teacherGradesLoad({ ...event(id, role), params: { studentId } }),
		students: (query = '', role = Role.ADMIN) =>
			studentsLoad({
				...event('staff', role),
				url: new URL('https://example.com/user/students' + query)
			}),
		history: (id) => historyLoad(event(id))
	};
}

test('teacher subjects count only current enrolled students assigned to the signed-in teacher', (t) => {
	const f = fixture(t);
	f.sqlite.exec(`
		INSERT INTO user(id,name,first_name,last_name,email,role)
		VALUES ('other-teacher','Other Teacher','Other','Teacher','other-teacher@example.invalid','teacher');
		UPDATE program SET active_curriculum_id = 'c' WHERE id = 'p';
		UPDATE curriculum SET published_at = 1000 WHERE id = 'c';
		INSERT INTO curriculum_subject(id,curriculum_id,subject_id,teacher_id,year_level,semester,units,subject_code,subject_name)
		VALUES ('default-s1','c','s1','fixture-teacher',2,1,3,'S1','Subject 1');
		UPDATE enrollment_subject SET teacher_id = 'other-teacher' WHERE id = 'es1';
		INSERT INTO curriculum(id, program_code, name) VALUES ('c2', 'BSIS', 'Second curriculum');
		UPDATE enrollment SET curriculum_id = 'c2', finalized_grades = 0 WHERE id = 'private';
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,teacher_id,source,subject_code,subject_name,units)
		VALUES ('historical-s0','newer','s0','fixture-teacher','extra','S0','Subject 0',3);
	`);
	const counts = (id, query) =>
		Object.fromEntries(
			f
				.teacherSubjects(id, Role.TEACHER, query)
				.subjects.map((entry) => [entry.code, entry.studentCount])
		);
	assert.deepEqual(counts('fixture-teacher'), { S0: 2, S2: 1, S3: 1, S4: 1, S5: 1 });
	assert.deepEqual(counts('other-teacher'), { S1: 1 });
	assert.deepEqual(counts('fixture-teacher', '?q=subject%200&status=finalized'), { S0: 1 });
	assert.deepEqual(counts('fixture-teacher', '?q=s0&status=not-finalized&filter.curriculumId=c2'), {
		S0: 1
	});
	assert.deepEqual(counts('fixture-teacher', '?status=finalized&filter.curriculumId=c2'), {});
	assert.deepEqual(counts('fixture-teacher', '?filter.curriculumId=missing'), {});
	const filtered = f.teacherSubjects(
		'fixture-teacher',
		Role.TEACHER,
		'?q=s0&status=not-finalized&filter.curriculumId=c2&page=1'
	);
	const [subject] = filtered.subjects;
	const query = teacherFilters.teacherSubjectRosterQuery(
		subject.id,
		filtered.status,
		filtered.filters.curriculumId
	);
	const roster = f.teacherStudents('fixture-teacher', Role.TEACHER, `?${query}`);
	assert.equal(roster.total, subject.studentCount);
	assert.equal(roster.search, '');
	assert.equal(roster.status, 'not-finalized');
	assert.deepEqual(roster.filters, { curriculumId: 'c2', subjectId: 's0' });
	assert.deepEqual(
		roster.students.map((entry) => entry.name),
		['Other Student']
	);
	assert.equal(f.teacherStudents('fixture-teacher', Role.TEACHER, '?filter.subjectId=s1').total, 0);
	assert.deepEqual(f.teacherStudents('other-teacher', Role.TEACHER).filterOptions.subjectId, [
		{ value: 's1', label: 'S1 · Subject 1' }
	]);
	assert.deepEqual(f.teacherSubjects('other-teacher', Role.TEACHER).filterOptions.curriculumId, [
		{ value: 'c', label: 'BSIS · Curriculum' }
	]);
	f.sqlite.exec("UPDATE enrollment SET status = 'dropped' WHERE id = 'private'");
	assert.equal(counts('fixture-teacher').S0, 1);
	assert.throws(() => f.teacherSubjects('u', Role.STUDENT), { status: 403 });
	assert.throws(() => f.teacherSubjects('u', null), { status: 401 });
});

test('teacher students search and filter the deduplicated current roster only', (t) => {
	const f = fixture(t);
	f.sqlite.exec(`
		INSERT INTO user(id,name,first_name,last_name,email,role)
		VALUES ('other-teacher','Other Teacher','Other','Teacher','other-teacher@example.invalid','teacher');
		INSERT INTO program(id,code,name) VALUES ('p2','BSIT','Information Technology');
		INSERT INTO curriculum(id,program_code,name) VALUES ('c2','BSIT','Second curriculum');
		UPDATE enrollment SET curriculum_id = 'c2', finalized_grades = 0, semester = 2, school_year_start = 2027 WHERE id = 'private';
		INSERT INTO student(id,user_id,birth_date,sex) VALUES ('MA-003','empty','2000-01-01','female');
		INSERT INTO enrollment (id,student_id,curriculum_id,section,school_year_start,semester,year_level,status)
		VALUES ('outside','MA-003','c2','X',2027,1,1,'enrolled');
		UPDATE student SET enrollment_id = 'outside' WHERE user_id = 'empty';
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,teacher_id,source,subject_code,subject_name,units)
		VALUES ('outside-subject','outside','s2','other-teacher','extra','S2','Subject 2',3),
			('historical-subject','newer','s2','other-teacher','extra','S2','Subject 2',3);
	`);
	const list = (query = '', id = 'fixture-teacher') => f.teacherStudents(id, Role.TEACHER, query);
	const names = (query, id) => list(query, id).students.map(({ name }) => name);
	assert.equal(list().total, 2);
	assert.deepEqual(names(), ['Maria Cruz', 'Other Student']);
	assert.deepEqual(names('?q=maria'), ['Maria Cruz']);
	assert.deepEqual(names('?q=other@example.com'), ['Other Student']);
	assert.deepEqual(names('?q=new@example.com'), []);
	for (const query of [
		'?status=finalized',
		'?filter.curriculumId=c',
		'?filter.programCode=BSIS',
		'?filter.yearLevel=2',
		'?filter.schoolYearStart=2026',
		'?filter.semester=1',
		'?filter.section=B'
	])
		assert.deepEqual(names(query), ['Maria Cruz']);
	assert.deepEqual(names('?status=not-finalized&filter.curriculumId=c2&filter.section=Z'), [
		'Other Student'
	]);
	assert.deepEqual(names('?status=finalized&filter.programCode=BSIT'), []);
	assert.deepEqual(names('', 'other-teacher'), ['New Student']);
	assert.deepEqual(list().filterOptions.section, ['B', 'Z']);
	assert.throws(() => f.teacherStudents('u', Role.STUDENT), { status: 403 });
	assert.throws(() => f.teacherStudents('u', null), { status: 401 });
	f.sqlite.exec("UPDATE enrollment SET status = 'dropped' WHERE id = 'private'");
	assert.deepEqual(names(), ['Maria Cruz']);
});

test('teacher grades expose only assigned subject grades from the selected student’s current enrollment', (t) => {
	const f = fixture(t, false);
	f.sqlite.exec(`
		INSERT INTO user(id,name,first_name,last_name,email,role)
		VALUES ('other-teacher','Other Teacher','Other','Teacher','other-teacher@example.invalid','teacher');
		UPDATE enrollment_subject SET teacher_id = 'other-teacher' WHERE id = 'es1';
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,teacher_id,source,subject_code,subject_name,units,grade)
		VALUES ('historical-grade','newer','s1','fixture-teacher','extra','HIST','Historical subject',3,5);
	`);
	const grades = f.teacherGrades('fixture-teacher', Role.TEACHER, 'MA-001');
	assert.deepEqual(grades.student, { name: 'Maria Cruz', id: 'MA-001' });
	assert.equal(grades.finalizedGrades, false);
	assert.deepEqual(
		grades.subjects.map(({ code, grade }) => [code, grade]),
		[
			['S0', 1],
			['S2', 3],
			['S3', 3.01],
			['S4', 5],
			['S5', null]
		]
	);
	assert.deepEqual(f.teacherGrades('other-teacher', Role.TEACHER, 'MA-001').subjects, [
		{ id: 'es1', code: 'S1', name: 'Published subject 1', grade: 2.99 }
	]);
	assert.throws(() => f.teacherGrades('other-teacher', Role.TEACHER, 'MA-002'), { status: 404 });
	assert.throws(() => f.teacherGrades('fixture-teacher', Role.TEACHER, 'missing'), { status: 404 });
	assert.throws(() => f.teacherGrades('u', Role.STUDENT, 'MA-001'), { status: 403 });
	assert.throws(() => f.teacherGrades('u', null, 'MA-001'), { status: 401 });
	f.sqlite.exec("UPDATE enrollment SET status = 'dropped' WHERE id = 'current'");
	assert.throws(() => f.teacherGrades('fixture-teacher', Role.TEACHER, 'MA-001'), { status: 404 });
});

test('dashboard loads only the signed-in current enrollment and applies passing boundaries', async (t) => {
	const f = fixture(t);
	const { studentDashboard: data } = await f.load();
	assert.equal(data.studentName, 'Maria');
	assert.equal(data.studentNumber, 'MA-001');
	assert.equal(data.enrollment.schoolYear, '2026–2027');
	assert.equal(data.enrollment.section, 'B');
	assert.equal(data.enrollment.status, 'enrolled');
	assert.equal(data.enrollment.programCode, 'BSIS');
	assert.equal(data.enrollment.finalizedGrades, true);
	assert.deepEqual(
		data.subjects.map((subject) => subject.status),
		['Passed', 'Passed', 'Passed', 'Failed', 'Failed', 'Incomplete']
	);
	assert.deepEqual(
		data.subjects.map((subject) => subject.grade),
		['1.00', '2.99', '3.00', '3.01', '5.00', 'INC']
	);
	assert.equal(data.passedCount, 3);
	assert.equal(data.failedCount, 2);
	assert.equal(data.incompleteCount, 1);
	assert.equal(data.attentionCount, 3);
	assert.equal(data.totalUnits, 18);
	assert.match(data.nextSteps.find((step) => step.id === 'failed').detail, /S3, S4/);
	assert.match(data.nextSteps.find((step) => step.id === 'incomplete').detail, /S5/);
	assert.equal(JSON.stringify(data).includes('SECRET'), false);
	assert.equal('notifications' in data, false);
	assert.equal((await f.load('other')).studentDashboard.subjects[0].code, 'SECRET');
});

test('dashboard shows only the signed-in student meeting requests and keeps historical requests visible', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(
		"UPDATE enrollment SET meeting_request_sent_at=1000 WHERE id IN ('current','private')"
	);
	let data = (await f.load()).studentDashboard;
	assert.equal(data.meetingRequests.length, 1);
	assert.equal(data.meetingRequests[0].id, 'current');
	assert.equal(data.meetingRequests[0].failedCount, 2);
	assert.equal(data.meetingRequests[0].incompleteCount, 1);
	assert.ok(data.nextSteps.some((step) => step.id === 'meeting'));
	f.sqlite.exec("UPDATE enrollment SET follow_up_completed_at=2000 WHERE id='current'");
	data = (await f.load()).studentDashboard;
	assert.deepEqual(data.meetingRequests, []);
	assert.equal(
		data.nextSteps.some((step) => step.id === 'meeting'),
		false
	);
	assert.equal(data.failedCount, 2);
	assert.equal(data.incompleteCount, 1);
	f.sqlite.exec("UPDATE enrollment SET follow_up_completed_at=NULL WHERE id='current'");
	f.sqlite.exec("UPDATE student SET enrollment_id='newer' WHERE user_id='u'");
	data = (await f.load()).studentDashboard;
	assert.equal(data.meetingRequests[0].id, 'current');
	f.sqlite.exec("UPDATE enrollment_subject SET grade=3 WHERE enrollment_id='current'");
	assert.deepEqual((await f.load()).studentDashboard.meetingRequests, []);
});

test('unfinalized grades are hidden from dashboard and history responses and produce no failure or INC alerts', async (t) => {
	const f = fixture(t, false);
	const { studentDashboard: data } = await f.load();
	assert.equal(data.enrollment.finalizedGrades, false);
	assert.ok(
		data.subjects.every((subject) => subject.grade === 'Pending' && subject.status === 'Pending')
	);
	assert.equal(data.passedCount, null);
	assert.equal(data.failedCount, 0);
	assert.equal(data.incompleteCount, 0);
	assert.equal(data.attentionCount, 0);
	assert.deepEqual(
		data.nextSteps.map((step) => step.id),
		['grades']
	);
	const { record } = await f.history();
	assert.ok(
		record.enrollments
			.find((entry) => entry.id === 'current')
			.subjects.every((subject) => subject.grade === null)
	);
	assert.equal(
		record.enrollments.some((entry) => entry.id === 'private'),
		false
	);
});

test('missing student records and current links render empty data without selecting another enrollment', async (t) => {
	const f = fixture(t);
	for (const id of ['empty', 'u']) {
		if (id === 'u') f.sqlite.exec("UPDATE student SET enrollment_id = NULL WHERE user_id = 'u'");
		const { studentDashboard: data } = await f.load(id);
		assert.equal(data.enrollment, null);
		assert.deepEqual(data.subjects, []);
		assert.equal(data.totalUnits, 0);
		assert.equal(data.attentionCount, 0);
		assert.deepEqual(
			data.nextSteps.map((step) => step.id),
			['enrollment']
		);
	}
});

test('drop notifications stay scoped to the student and remain historical after reenrollment', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(
		"UPDATE enrollment SET status='dropped',dropped_at=1000 WHERE id IN ('current','private')"
	);
	let data = (await f.load()).studentDashboard;
	assert.equal(data.droppedEnrollments.length, 1);
	assert.equal(data.droppedEnrollments[0].id, 'current');
	assert.equal(data.droppedEnrollments[0].isCurrent, true);
	assert.equal(data.enrollment.status, 'dropped');
	assert.ok(data.nextSteps.some((step) => step.id === 'dropped'));
	f.sqlite.exec("UPDATE student SET enrollment_id='newer' WHERE user_id='u'");
	data = (await f.load()).studentDashboard;
	assert.equal(data.droppedEnrollments[0].isCurrent, false);
	assert.equal(data.enrollment.schoolYear, '2027–2028');
	assert.deepEqual(data.subjects, []);
});

test('all-passing grades and completed enrollment status do not produce false concern alerts', async (t) => {
	const f = fixture(t);
	f.sqlite.exec(
		"UPDATE enrollment_subject SET grade = 3 WHERE enrollment_id = 'current'; UPDATE enrollment SET status = 'completed' WHERE id = 'current'"
	);
	const { studentDashboard: data } = await f.load();
	assert.equal(data.enrollment.status, 'completed');
	assert.equal(data.passedCount, 6);
	assert.equal(data.attentionCount, 0);
	assert.deepEqual(
		data.nextSteps.map((step) => step.id),
		['clearance']
	);
	f.sqlite.exec("UPDATE enrollment SET submitted_clearance=1 WHERE id='current'");
	assert.deepEqual(
		(await f.load()).studentDashboard.nextSteps.map((step) => step.id),
		['history']
	);
});

for (const role of [Role.ADMIN, Role.REGISTRAR]) {
	test(`${role} dashboard receives staff data instead of a student dashboard`, async (t) => {
		const f = fixture(t);
		const result = await f.load('u', role);
		assert.equal(result.studentDashboard, null);
		assert.equal(result.staffDashboard.overview.totalStudents, 3);
		assert.equal(result.staffDashboard.admin !== null, role === Role.ADMIN);
		assert.equal(JSON.stringify(result.staffDashboard).includes('SECRET'), false);
	});
}

test('staff totals follow current links and separate setup, completion, dropped records and historical follow-ups', (t) => {
	const f = fixture(t);
	const initial = f.staff(Role.REGISTRAR);
	assert.equal(initial.overview.activeStudents, 2);
	assert.equal(initial.programs[0].students, 2);
	f.sqlite.exec(`
		UPDATE user SET setup_complete=1 WHERE id IN ('u','other');
		UPDATE enrollment SET status='completed', submitted_clearance=1, meeting_request_sent_at=1000 WHERE id='current';
		UPDATE enrollment SET status='dropped' WHERE id='private';
		UPDATE enrollment SET finalized_grades=1 WHERE id='newer';
		INSERT INTO enrollment_subject (id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade,added_by, teacher_id)
		VALUES ('historical-concern','newer','s0','extra','S0','Subject',3,5,'u', 'fixture-teacher');
	`);
	let data = f.staff(Role.ADMIN);
	assert.deepEqual(data.overview, {
		totalStudents: 3,
		activeStudents: 0,
		completedStudents: 1,
		droppedStudents: 1,
		withoutEnrollment: 1,
		awaitingGrades: 0,
		awaitingClearance: 0,
		readyForNextTerm: 0,
		setupPending: 1
	});
	assert.deepEqual(data.gradeResults, { passed: 3, failed: 2, incomplete: 1 });
	assert.deepEqual(data.followUpCount, { total: 2, sent: 1 });
	assert.deepEqual(data.queues.ready, []);
	assert.equal(data.admin.programs.missingCurriculum, 1);
	f.sqlite.exec("UPDATE enrollment SET follow_up_completed_at=2000 WHERE id='current'");
	data = f.staff(Role.REGISTRAR);
	assert.equal(data.admin, null);
	assert.equal(data.followUpCount.total, 1);
	assert.equal(data.queues.followUp[0].enrollmentId, 'newer');
	assert.equal(data.overview.readyForNextTerm, 1);
	assert.equal(data.queues.ready[0].enrollmentId, 'current');
	f.sqlite.exec("UPDATE enrollment_subject SET grade=3 WHERE enrollment_id='newer'");
	assert.equal(f.staff(Role.REGISTRAR).followUpCount.total, 0);
	f.sqlite.exec(
		"UPDATE enrollment SET status='enrolled',finalized_grades=0,submitted_clearance=0 WHERE id='current'"
	);
	data = f.staff(Role.REGISTRAR);
	assert.equal(data.overview.awaitingGrades, 1);
	assert.equal(data.queues.grades[0].enrollmentId, 'current');
	f.sqlite.exec("UPDATE user SET setup_complete=0 WHERE id='u'");
	assert.equal(f.staff(Role.REGISTRAR).overview.awaitingGrades, 0);
});

test('student worklist filters match dashboard steps and retain historical follow-ups', async (t) => {
	const f = fixture(t);
	f.sqlite.exec("UPDATE user SET setup_complete=1 WHERE id IN ('u','other')");
	async function compare() {
		const dashboard = f.staff(Role.REGISTRAR);
		for (const [step, key] of [
			['Grades', 'grades'],
			['Clearance', 'clearance'],
			['Follow-ups', 'followUp'],
			['Account setup', 'setup'],
			['Next term', 'ready']
		]) {
			const result = await f.students(
				'?' + new URLSearchParams({ 'filter.worklistStep': step }),
				Role.REGISTRAR
			);
			assert.equal(result.filters.worklistStep, step);
			assert.deepEqual(
				new Set(result.users.map((user) => user.id)),
				new Set(dashboard.queues[key].map((row) => row.userId)),
				step
			);
		}
	}
	await compare();
	f.sqlite.exec("UPDATE enrollment SET finalized_grades=0 WHERE id='current'");
	await compare();
	assert.equal((await f.students('?filter.worklistStep=Grades')).total, 1);
	f.sqlite.exec("UPDATE user SET setup_complete=0 WHERE id='u'");
	await compare();
	assert.equal((await f.students('?filter.worklistStep=Grades')).total, 0);
	f.sqlite.exec(
		"UPDATE user SET setup_complete=1 WHERE id='u'; UPDATE enrollment SET status='completed',finalized_grades=1,submitted_clearance=1,follow_up_completed_at=1000 WHERE id='current'; UPDATE enrollment SET status='dropped' WHERE id='private'"
	);
	await compare();
	assert.equal((await f.students('?filter.worklistStep=Next%20term')).users[0].id, 'u');
	f.sqlite.exec(
		"UPDATE enrollment SET status='completed',finalized_grades=1 WHERE id='newer'; INSERT INTO enrollment_subject(id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade, teacher_id) VALUES ('historical','newer','s0','extra','HIST','Historical concern',3,NULL, 'fixture-teacher')"
	);
	await compare();
	assert.equal((await f.students('?filter.worklistStep=Follow-ups')).users[0].id, 'u');
	for (const excluded of ['dropped', 'voided']) {
		f.sqlite.prepare("UPDATE enrollment SET status=? WHERE id='newer'").run(excluded);
		await compare();
		assert.equal((await f.students('?filter.worklistStep=Follow-ups')).total, 0);
	}
	f.sqlite.exec(
		"UPDATE enrollment SET status='completed' WHERE id='newer'; UPDATE student SET enrollment_id=NULL WHERE user_id='u'"
	);
	await compare();
	assert.equal((await f.students('?filter.worklistStep=Follow-ups&q=Maria')).total, 1);
	assert.equal((await f.students('?filter.worklistStep=Follow-ups&q=Other')).total, 0);
	assert.equal(
		(await f.students('?filter.worklistStep=Follow-ups&filter.hasCurrentEnrollment=No')).total,
		1
	);
	assert.equal(
		(await f.students('?filter.worklistStep=Follow-ups&filter.programCode=BSIS')).total,
		0
	);
	await assert.rejects(f.students('?filter.worklistStep=invalid'), { status: 400 });
	await assert.rejects(f.students('?filter.worklistStep=Grades', Role.STUDENT), { status: 403 });
	await assert.rejects(f.students('?filter.worklistStep=Grades', null), { status: 401 });
});

test('worklist filtering applies before pagination and preserves filters on page correction', async (t) => {
	const f = fixture(t);
	f.sqlite.exec('UPDATE user SET setup_complete=1');
	for (let i = 0; i < 12; i++)
		f.sqlite
			.prepare(
				"INSERT INTO user(id,name,first_name,last_name,email,role,setup_complete) VALUES(?,?, 'Pending','Student',?,'student',0)"
			)
			.run(`pending-${i}`, `Pending ${i}`, `pending-${i}@example.com`);
	const query = '?filter.worklistStep=Account%20setup&q=Pending';
	const first = await f.students(query);
	const second = await f.students(query + '&page=2');
	assert.equal(first.total, 12);
	assert.equal(first.users.length, 10);
	assert.equal(second.users.length, 2);
	assert.equal(new Set([...first.users, ...second.users].map((user) => user.id)).size, 12);
	await assert.rejects(
		f.students(query + '&page=99'),
		(cause) =>
			cause.status === 302 &&
			new URL(cause.location, 'https://example.com').searchParams.get('filter.worklistStep') ===
				'Account setup'
	);
});

test('staff activity groups six Manila calendar months, including dropped events, and handles empty data', (t) => {
	const f = fixture(t);
	for (const [id, timestamp] of [
		['current', '2026-04-30T16:00:00Z'],
		['newer', '2026-05-31T16:00:00Z'],
		['private', '2026-09-30T16:00:00Z']
	])
		f.sqlite
			.prepare('UPDATE enrollment SET enrolled_at=? WHERE id=?')
			.run(Date.parse(timestamp), id);
	f.sqlite.exec("UPDATE enrollment SET status='dropped' WHERE id='private'");
	const now = new Date('2026-10-15T17:00:00Z');
	let data = f.staff(Role.ADMIN, now);
	assert.deepEqual(
		data.trend.map(({ key, total }) => [key, total]),
		[
			['2026-05', 1],
			['2026-06', 1],
			['2026-07', 0],
			['2026-08', 0],
			['2026-09', 0],
			['2026-10', 1]
		]
	);
	f.sqlite.exec(
		'UPDATE student SET enrollment_id=NULL; DELETE FROM enrollment_subject; DELETE FROM enrollment; DELETE FROM student; DELETE FROM user;'
	);
	data = f.staff(Role.ADMIN, now);
	assert.equal(data.overview.totalStudents, 0);
	assert.equal(data.overview.awaitingGrades, 0);
	assert.deepEqual(data.gradeResults, { passed: 0, failed: 0, incomplete: 0 });
	assert.ok(data.trend.every((entry) => entry.total === 0));
	assert.deepEqual(data.queues.setup, []);
	assert.deepEqual(data.recentEnrollments, []);
});

test('teacher dashboard summarizes only current assignments and prioritizes missing grades', async (t) => {
	const f = fixture(t, false);
	f.sqlite.exec(`
		INSERT INTO user(id,name,first_name,last_name,email,role)
		VALUES ('other-teacher','Other Teacher','Other','Teacher','other-teacher@example.invalid','teacher');
		UPDATE enrollment SET finalized_grades = 0 WHERE id = 'private';
		UPDATE enrollment_subject SET teacher_id = 'other-teacher', grade = NULL WHERE id = 'es4';
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,teacher_id,source,subject_code,subject_name,units)
		VALUES ('historical-s0','newer','s0','fixture-teacher','extra','S0','Subject 0',3);
	`);
	const { teacherDashboard } = await f.load('fixture-teacher', Role.TEACHER);
	assert.deepEqual(teacherDashboard, {
		students: 2,
		subjects: 5,
		missingGrades: 1,
		studentsMissingGrades: 1,
		awaitingFinalization: 1,
		studentsNeedingGrades: [
			{ studentId: 'MA-001', name: 'Maria Cruz', section: 'B', missingGrades: 1 }
		]
	});
	f.sqlite.exec("UPDATE enrollment SET finalized_grades = 1 WHERE id = 'current'");
	assert.equal((await f.load('fixture-teacher', Role.TEACHER)).teacherDashboard.missingGrades, 0);
});

test('teacher dashboard shows an empty roster without student or staff data', async (t) => {
	const f = fixture(t);
	assert.deepEqual(await f.load('u', Role.TEACHER), {
		teacherName: 'Maria Cruz',
		teacherDashboard: {
			students: 0,
			subjects: 0,
			missingGrades: 0,
			studentsMissingGrades: 0,
			awaitingFinalization: 0,
			studentsNeedingGrades: []
		},
		studentDashboard: null,
		staffDashboard: null
	});
	await assert.rejects(f.students('', Role.TEACHER), { status: 403 });
});

for (const role of [null, 'unknown']) {
	test(`dashboard rejects ${role ?? 'anonymous'} access`, async (t) => {
		const f = fixture(t);
		await assert.rejects(f.load('u', role), { status: role ? 403 : 401 });
	});
}

test('student enrollment page returns only the explicit current enrollment, never newer or private history', async (t) => {
	const f = fixture(t);
	assert.deepEqual(
		(await f.history()).record.enrollments.map((entry) => entry.id),
		['current']
	);
	assert.equal((await f.history('empty')).record, null);
	f.sqlite.exec("UPDATE student SET enrollment_id=NULL WHERE user_id='u'");
	assert.deepEqual((await f.history()).record.enrollments, []);
	f.sqlite.exec(
		"UPDATE student SET enrollment_id=NULL WHERE user_id='other'; UPDATE student SET enrollment_id='private' WHERE user_id='u'"
	);
	assert.deepEqual((await f.history()).record.enrollments, []);
});
