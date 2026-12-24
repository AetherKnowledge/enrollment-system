import { Role } from '#lib/Roles.js';
import { curriculum, studentData, subject } from '#lib/schema.js';
import { validateUser } from '#lib/server/auth.js';
import { db } from '#lib/server/db/index.js';
import { findHistoricalStudent } from '#lib/server/historical-enrollment.js';
import { getTeacherOptions } from '#lib/server/teacher-assignments.js';
import { asc, eq, isNotNull } from 'drizzle-orm';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	const userId = url.searchParams.get('userId');
	const profile = userId
		? db
				.select({ studentId: studentData.studentId })
				.from(studentData)
				.where(eq(studentData.userId, userId))
				.get()
		: undefined;
	return {
		student: profile ? (findHistoricalStudent(db, profile.studentId) ?? null) : null,
		mode: url.searchParams.get('mode') === 'credit' ? ('credit' as const) : ('single' as const),
		curricula: await db.query.curriculum.findMany({
			columns: { id: true, name: true, programCode: true, yearLevels: true, semesters: true },
			where: isNotNull(curriculum.publishedAt),
			orderBy: [asc(curriculum.programCode), asc(curriculum.name)],
			with: {
				program: { columns: { name: true } },
				subjects: {
					columns: { yearLevel: true, semester: true, units: true, teacherId: true },
					orderBy: (entry, { asc }) => [asc(entry.subjectCode)],
					with: { subject: { columns: { code: true } } }
				}
			}
		}),
		teachers: getTeacherOptions(db),
		subjects: db
			.select({ code: subject.code, name: subject.name })
			.from(subject)
			.orderBy(asc(subject.code))
			.all()
	};
};
