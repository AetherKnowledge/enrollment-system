import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { eq } from 'drizzle-orm';
import { betterAuth } from 'better-auth/minimal';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { admin } from 'better-auth/plugins/admin';
import { isAPIError } from 'better-auth/api';
import { error, isHttpError } from '@sveltejs/kit';
import { z } from 'zod';
import ts from 'typescript';
import { loadHistoricalModule } from './historical-enrollment-modules.mjs';

const require = createRequire(import.meta.url);
function load(file, dependencies = {}) {
	const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	});
	const exports = {};
	new Function('require', 'exports', outputText)(
		(id) =>
			dependencies[id] ??
			(id === '#lib/student-csv.js' ? studentCsv : undefined) ??
			loadHistoricalModule(id, load, () => ({ studentCsv, schema })) ??
			require(id),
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

const roles = load('src/lib/Roles.ts');
const schema = load('src/lib/schema.ts', {
	'#lib/Roles.js': roles,
	'./email': load('src/lib/email.ts')
});
const permissions = load('src/lib/auth-permissions.ts');
const personNames = load('src/lib/person-name.ts');
const { nameFields, nameHooks } = load('src/lib/server/auth-names.ts', {
	'../person-name': personNames
});

test('account actions enforce role boundaries, revoke sessions, ban/unban, and preserve records on deletion', async (t) => {
	const sqlite = new Database(':memory:');
	t.after(() => sqlite.close());
	const db = drizzle(sqlite, { schema });
	migrate(db, { migrationsFolder: 'drizzle' });
	sqlite.exec(
		"INSERT INTO user(id,name,first_name,last_name,email,role) VALUES ('fixture-teacher','Fixture Teacher','Fixture','Teacher','fixture-teacher@example.invalid','teacher');"
	);
	const baseURL = 'http://localhost:3000';
	const auth = betterAuth({
		baseURL,
		secret: 'test-secret-with-at-least-thirty-two-characters',
		database: drizzleAdapter(db, { provider: 'sqlite' }),
		emailAndPassword: { enabled: true },
		user: { additionalFields: nameFields },
		databaseHooks: { user: nameHooks },
		plugins: [
			admin({
				ac: permissions.ac,
				roles: {
					admin: permissions.adminRole,
					registrar: permissions.registrarRole,
					student: permissions.studentRole
				},
				defaultRole: 'student'
			})
		]
	});
	const password = 'TestPassword123!';
	const owner = await auth.api.createUser({
		body: {
			name: 'Test Admin',
			email: 'admin@example.com',
			password,
			data: { firstName: 'Test', lastName: 'Admin' }
		}
	});
	const target = await auth.api.createUser({
		body: {
			name: 'Test Registrar',
			email: 'registrar@example.com',
			password,
			data: { firstName: 'Test', lastName: 'Registrar' }
		}
	});
	const student = await auth.api.createUser({
		body: {
			name: 'Test Student',
			email: 'student@example.com',
			password,
			data: { firstName: 'Test', lastName: 'Student' }
		}
	});
	db.update(schema.user).set({ role: 'admin' }).where(eq(schema.user.id, owner.user.id)).run();
	db.update(schema.user).set({ role: 'registrar' }).where(eq(schema.user.id, target.user.id)).run();
	async function signIn(email) {
		const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
		assert.equal(response.status, 200);
		const cookie = response.headers
			.getSetCookie()
			.map((value) => value.split(';')[0])
			.join('; ');
		return new Headers({ origin: baseURL, cookie });
	}
	const adminHeaders = await signIn('admin@example.com');
	let headers = adminHeaders;
	let registrarHeaders = await signIn('registrar@example.com');
	const studentHeaders = await signIn('student@example.com');
	// Generic auth endpoints must not bypass student-specific validation and email safeguards.
	for (const data of [{ name: 'Unauthorized name' }, { email: 'unauthorized@example.com' }]) {
		await assert.rejects(
			auth.api.adminUpdateUser({
				headers: registrarHeaders,
				body: { userId: student.user.id, data }
			}),
			(cause) => isAPIError(cause) && cause.statusCode === 403
		);
	}
	assert.equal(
		db.select().from(schema.user).where(eq(schema.user.id, student.user.id)).get().name,
		'Test Student'
	);
	assert.equal(
		db.select().from(schema.user).where(eq(schema.user.id, student.user.id)).get().email,
		'student@example.com'
	);
	let locals = { user: { id: owner.user.id, role: 'admin' }, session: {} };
	const guard = (value, allowed) => {
		if (!value.user || !value.session) error(401, 'Unauthorized');
		if (!allowed.includes(value.user.role)) error(403, 'Forbidden');
	};
	const dependencies = {
		'#lib/Roles.js': roles,
		'#lib/schema.js': schema,
		'#lib/person-name.js': personNames,
		'#lib/students.js': load('src/lib/students.ts', {
			'./person-name': personNames,
			'./student-demographics': load('src/lib/student-demographics.ts')
		}),
		'#lib/server/auth.js': { auth, validateUser: guard },
		'#lib/server/email/account-setup.js': load('src/lib/server/email/account-setup.ts'),
		'../server/db': { db },
		'#lib/server/enrollment.js': { enrollStudentSchema: z.any() },
		'#lib/server/email/index.js': {},
		'#lib/server/email/templates.js': {},
		'#lib/server/notifications.js': {},
		'@sveltejs/kit': { error, isHttpError },
		'$app/env/private': { ORIGIN: baseURL },
		'$app/paths': { resolve: (path) => path },
		'$app/server': {
			getRequestEvent: () => ({ locals, request: { headers } }),
			command: (validation, fn) => (data) => fn(validation.parse(data))
		}
	};
	const { deleteRegistrar, setRegistrarDisabled, revokeAccountSessions } = load(
		'src/lib/actions/user.remote.ts',
		dependencies
	);
	for (const role of [null, 'student']) {
		locals = role ? { user: { id: student.user.id, role }, session: {} } : {};
		await assert.rejects(
			revokeAccountSessions({ userId: student.user.id }),
			(cause) => isHttpError(cause) && cause.status === (role ? 403 : 401)
		);
	}
	headers = registrarHeaders;
	locals = { user: { id: target.user.id, role: 'registrar' }, session: {} };
	await assert.rejects(
		revokeAccountSessions({ userId: target.user.id }),
		(cause) => isHttpError(cause) && cause.status === 403
	);
	await assert.rejects(
		revokeAccountSessions({ userId: owner.user.id }),
		(cause) => isHttpError(cause) && cause.status === 403
	);
	await revokeAccountSessions({ userId: student.user.id });
	assert.equal(await auth.api.getSession({ headers: studentHeaders }), null);
	assert.equal(
		db.select().from(schema.session).where(eq(schema.session.userId, student.user.id)).all().length,
		0
	);
	assert.equal(
		db.select().from(schema.user).where(eq(schema.user.id, student.user.id)).get().banned,
		false
	);
	await signIn('student@example.com');
	headers = adminHeaders;
	locals = { user: { id: owner.user.id, role: 'admin' }, session: {} };
	await revokeAccountSessions({ userId: target.user.id });
	assert.equal(await auth.api.getSession({ headers: registrarHeaders }), null);
	registrarHeaders = await signIn('registrar@example.com');
	await revokeAccountSessions({ userId: student.user.id });
	assert.equal(
		db.select().from(schema.session).where(eq(schema.session.userId, student.user.id)).all().length,
		0
	);
	for (const userId of ['missing'])
		await assert.rejects(
			revokeAccountSessions({ userId }),
			(cause) => isHttpError(cause) && cause.status === 404
		);
	for (const role of [null, 'student', 'registrar']) {
		locals = role ? { user: { id: target.user.id, role }, session: {} } : {};
		await assert.rejects(
			setRegistrarDisabled({ userId: target.user.id, disabled: true }),
			(cause) => isHttpError(cause) && cause.status === (role ? 403 : 401)
		);
	}
	locals = { user: { id: owner.user.id, role: 'admin' }, session: {} };
	for (const userId of [owner.user.id, 'missing'])
		await assert.rejects(
			setRegistrarDisabled({ userId, disabled: true }),
			(cause) => isHttpError(cause) && cause.status === 404
		);
	await setRegistrarDisabled({ userId: target.user.id, disabled: true });
	const saved = db.select().from(schema.user).where(eq(schema.user.id, target.user.id)).get();
	assert.equal(saved.banned, true);
	assert.equal(saved.banExpires, null);
	assert.equal(
		db.select().from(schema.session).where(eq(schema.session.userId, target.user.id)).all().length,
		0
	);
	assert.equal(await auth.api.getSession({ headers: registrarHeaders }), null);
	await assert.rejects(
		auth.api.signInEmail({ body: { email: 'registrar@example.com', password } }),
		(cause) => isAPIError(cause) && cause.body.code === 'BANNED_USER'
	);
	await setRegistrarDisabled({ userId: target.user.id, disabled: false });
	assert.equal(
		db.select().from(schema.user).where(eq(schema.user.id, target.user.id)).get().banned,
		false
	);
	await signIn('registrar@example.com');
	assert.equal(await auth.api.getSession({ headers: registrarHeaders }), null);
	const { getAuthErrorMessage } = load('src/lib/errors.ts', { '@sveltejs/kit': { isHttpError } });
	assert.equal(
		getAuthErrorMessage({ code: 'BANNED_USER', message: 'PRIVATE ban reason' }, 'Failed'),
		'This account is disabled. Contact an administrator.'
	);

	// Registrar deletion must preserve student records, including grades and notifications.
	db.update(schema.user)
		.set({ setupComplete: true })
		.where(eq(schema.user.id, target.user.id))
		.run();
	sqlite.exec(`
		INSERT INTO student(id,user_id,birth_date,sex) VALUES('MA','${student.user.id}','2000-01-01','female');
		INSERT INTO program(id,code,name) VALUES('p','BSIS','Information Systems');
		INSERT INTO curriculum(id,program_code,name) VALUES('c','BSIS','Curriculum');
		INSERT INTO subject(id,code,name) VALUES('s','IS101','Introduction');
		INSERT INTO enrollment(id,student_id,curriculum_id,section,school_year_start,semester,year_level)
		VALUES('e','MA','c','A',2026,1,1);
		UPDATE student SET enrollment_id='e';
		INSERT INTO enrollment_subject(id,enrollment_id,subject_id,source,subject_code,subject_name,units,grade,added_by, teacher_id)
		VALUES('es','e','s','extra','IS101','Introduction',3,2.5,'${target.user.id}', 'fixture-teacher');
	`);
	db.insert(schema.notification)
		.values({
			id: 'student-event',
			recipientId: student.user.id,
			actorId: target.user.id,
			enrollmentId: 'e',
			type: 'enrollment_confirmed',
			title: 'Enrollment confirmed',
			message: 'Keep this'
		})
		.run();
	db.insert(schema.twoFactor)
		.values({
			id: 'registrar-2fa',
			userId: target.user.id,
			secret: 'secret',
			backupCodes: 'codes'
		})
		.run();
	db.insert(schema.verification)
		.values([
			{
				id: 'reset',
				identifier: 'reset-password:registrar',
				value: target.user.id,
				expiresAt: new Date(Date.now() + 60000)
			},
			{
				id: 'other-reset',
				identifier: 'reset-password:student',
				value: student.user.id,
				expiresAt: new Date(Date.now() + 60000)
			}
		])
		.run();
	for (const role of [null, 'student', 'registrar']) {
		locals = role ? { user: { id: target.user.id, role }, session: {} } : {};
		assert.throws(
			() => deleteRegistrar({ userId: target.user.id }),
			(cause) => isHttpError(cause) && cause.status === (role ? 403 : 401)
		);
	}
	locals = { user: { id: owner.user.id, role: 'admin' }, session: {} };
	for (const userId of [owner.user.id, student.user.id, 'missing'])
		assert.throws(
			() => deleteRegistrar({ userId }),
			(cause) => isHttpError(cause) && cause.status === 404
		);

	// Failure after token cleanup must roll the entire deletion back without leaking diagnostics.
	sqlite.exec(`CREATE TRIGGER fail_registrar_delete BEFORE DELETE ON user
		WHEN OLD.id='${target.user.id}' BEGIN SELECT RAISE(ABORT,'SECRET database failure'); END;`);
	assert.throws(
		() => deleteRegistrar({ userId: target.user.id }),
		(cause) => isHttpError(cause) && cause.status === 500 && !cause.body.message.includes('SECRET')
	);
	assert.ok(db.select().from(schema.verification).where(eq(schema.verification.id, 'reset')).get());
	assert.equal(db.select().from(schema.enrollmentSubject).get().addedBy, target.user.id);
	sqlite.exec('DROP TRIGGER fail_registrar_delete');
	const activeRegistrarHeaders = await signIn('registrar@example.com');
	const before = db.select().from(schema.enrollmentSubject).get();
	assert.deepEqual(deleteRegistrar({ userId: target.user.id }), { success: true });
	assert.equal(
		db.select().from(schema.user).where(eq(schema.user.id, target.user.id)).get(),
		undefined
	);
	for (const table of [schema.session, schema.account, schema.twoFactor])
		assert.equal(db.select().from(table).where(eq(table.userId, target.user.id)).all().length, 0);
	assert.equal(await auth.api.getSession({ headers: activeRegistrarHeaders }), null);
	await assert.rejects(
		auth.api.signInEmail({ body: { email: 'registrar@example.com', password } })
	);
	assert.equal(
		db.select().from(schema.verification).where(eq(schema.verification.id, 'reset')).get(),
		undefined
	);
	assert.ok(
		db.select().from(schema.verification).where(eq(schema.verification.id, 'other-reset')).get()
	);
	assert.deepEqual(db.select().from(schema.enrollmentSubject).get(), { ...before, addedBy: null });
	assert.equal(db.select().from(schema.studentData).get().currentEnrollmentId, 'e');
	assert.equal(db.select().from(schema.enrollment).get().id, 'e');
	const event = db
		.select()
		.from(schema.notification)
		.where(eq(schema.notification.id, 'student-event'))
		.get();
	assert.equal(event.actorId, null);
	assert.equal(event.message, 'Keep this');
	assert.equal(event.recipientId, student.user.id);
	assert.deepEqual(sqlite.pragma('foreign_key_check'), []);

	// Unfinished and disabled registrars are eligible too.
	db.insert(schema.user)
		.values({
			id: 'unfinished',
			name: 'Pending',
			firstName: 'Pending',
			lastName: 'Registrar',
			email: 'pending@example.com',
			role: 'registrar',
			banned: true
		})
		.run();
	assert.deepEqual(deleteRegistrar({ userId: 'unfinished' }), { success: true });
});
