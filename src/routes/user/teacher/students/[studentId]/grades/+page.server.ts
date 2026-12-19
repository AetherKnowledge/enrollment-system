import { Role } from '#lib/Roles.js';
import { enrollmentSubject, user } from '#lib/schema.js';
import { validateUser } from '#lib/server/auth.js';
import { db } from '#lib/server/db/index.js';
import { currentTeacherAssignments } from '#lib/server/teacher-assignments.js';
import { resolve } from '$app/paths';
import { error } from '@sveltejs/kit';
import { and, asc, eq } from 'drizzle-orm';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, params }) => {
	validateUser(locals, [Role.TEACHER]);
	const assignments = currentTeacherAssignments(db, locals.user.id);
	const rows = db
		.select({
			name: user.name,
			userId: user.id,
			studentId: assignments.studentId,
			enrollmentId: assignments.enrollmentId,
			revision: assignments.revision,
			finalizedGrades: assignments.finalizedGrades,
			id: enrollmentSubject.id,
			code: enrollmentSubject.subjectCode,
			subjectName: enrollmentSubject.subjectName,
			grade: enrollmentSubject.grade
		})
		.from(assignments)
		.innerJoin(user, and(eq(user.id, assignments.studentUserId), eq(user.role, Role.STUDENT)))
		.innerJoin(enrollmentSubject, eq(enrollmentSubject.id, assignments.enrollmentSubjectId))
		.where(eq(assignments.studentId, params.studentId))
		.orderBy(asc(enrollmentSubject.subjectCode), asc(enrollmentSubject.id))
		.all();
	const [student] = rows;
	if (!student) error(404, 'Student grades not found.');

	return {
		pageTitle: 'Student grades',
		backHref: resolve('/user/teacher/students'),
		student: { name: student.name, id: student.studentId },
		reference: {
			userId: student.userId,
			enrollmentId: student.enrollmentId,
			revision: student.revision
		},
		finalizedGrades: student.finalizedGrades,
		subjects: rows.map(({ id, code, subjectName, grade }) => ({
			id,
			code,
			name: subjectName,
			grade
		}))
	};
};
