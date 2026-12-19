import 'dotenv/config';

import { Role } from '#lib/Roles.js';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { admin } from 'better-auth/plugins/admin';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { ac, adminRole, teacherRole } from '../../auth-permissions.ts';
import * as schema from '../../schema.ts';
import { nameFields, nameHooks } from '../auth-names.ts';
import { seedAcademicData } from './seed-data.ts';

function createSeedAuth(db: ReturnType<typeof drizzle<typeof schema>>) {
	return betterAuth({
		baseURL: process.env.ORIGIN!,
		secret: process.env.BETTER_AUTH_SECRET!,
		database: drizzleAdapter(db, { provider: 'sqlite' }),
		user: {
			additionalFields: { ...nameFields, setupComplete: { type: 'boolean', defaultValue: false } }
		},
		databaseHooks: { user: nameHooks },
		emailAndPassword: { enabled: true, disableSignUp: false },
		plugins: [
			admin({
				defaultRole: Role.ADMIN,
				ac,
				roles: { [Role.ADMIN]: adminRole, [Role.TEACHER]: teacherRole }
			})
		]
	});
}

async function main() {
	if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
	const adminEmail = (process.env.INITIAL_ADMIN_EMAIL || 'admin@admin.com').trim().toLowerCase();
	const teacherEmail = process.env.INITIAL_TEACHER_EMAIL?.trim().toLowerCase();
	const teacherPassword = process.env.INITIAL_TEACHER_PASSWORD;
	if (Boolean(teacherEmail) !== Boolean(teacherPassword))
		throw new Error(
			'Set both INITIAL_TEACHER_EMAIL and INITIAL_TEACHER_PASSWORD to seed a teacher.'
		);
	if (teacherEmail === adminEmail)
		throw new Error('INITIAL_TEACHER_EMAIL must differ from INITIAL_ADMIN_EMAIL.');

	const sqlite = new Database(process.env.DATABASE_URL);
	const db = drizzle(sqlite, { schema });
	let auth: ReturnType<typeof createSeedAuth> | undefined;
	const getAuth = () => (auth ??= createSeedAuth(db));
	let teacherId: string | undefined;
	try {
		const settings = db
			.select({ seeded: schema.systemSettings.seeded })
			.from(schema.systemSettings)
			.where(eq(schema.systemSettings.id, 1))
			.get();
		if (teacherEmail && teacherPassword) {
			const existing = db
				.select({ id: schema.user.id, role: schema.user.role })
				.from(schema.user)
				.where(eq(schema.user.email, teacherEmail))
				.get();
			if (existing && existing.role !== Role.TEACHER)
				throw new Error('INITIAL_TEACHER_EMAIL already belongs to a non-teacher account.');
			teacherId = existing?.id;
			if (!teacherId) {
				const createdTeacher = await getAuth().api.createUser({
					body: {
						email: teacherEmail,
						password: teacherPassword,
						role: Role.TEACHER,
						name: 'Seed Teacher',
						data: { firstName: 'Seed', middleName: '', lastName: 'Teacher', setupComplete: true }
					}
				});
				teacherId = createdTeacher.user.id;
				console.log('Created teacher user successfully');
			}
		}
		if (settings?.seeded) {
			console.log('Database already seeded; skipping.');
			return;
		}

		db.insert(schema.systemSettings).values({ id: 1 }).onConflictDoNothing().run();
		const created = seedAcademicData(db, teacherId);
		console.log(
			`Added ${created.programs} programs, ${created.subjects} subjects, ${created.curricula} curricula, and ${created.students} students. No enrollments created.`
		);
		if (
			!db
				.select({ id: schema.user.id })
				.from(schema.user)
				.where(eq(schema.user.email, adminEmail))
				.get()
		) {
			const adminResult = await getAuth().api.createUser({
				body: {
					email: adminEmail,
					password: process.env.INITIAL_ADMIN_PASSWORD || 'admin123',
					name: 'System Administrator',
					data: { firstName: 'System', middleName: '', lastName: 'Administrator' }
				}
			});

			if (adminResult) {
				console.log('Created admin user successfully');
			}
		}

		await db
			.update(schema.user)
			.set({ role: Role.ADMIN, setupComplete: true })
			.where(eq(schema.user.email, adminEmail))
			.execute();

		db.update(schema.systemSettings)
			.set({ seeded: true })
			.where(eq(schema.systemSettings.id, 1))
			.run();

		console.log('Seeding complete!');
	} finally {
		sqlite.close();
	}
}

main().catch((cause) => {
	console.error('Seeding failed:', cause instanceof Error ? cause.message : cause);
	process.exitCode = 1;
});
