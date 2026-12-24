import { Role } from '#lib/Roles.js';
import { enrollment, enrollmentSubject, studentData, user } from '#lib/schema.js';
import { error } from '@sveltejs/kit';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { db, Transaction } from './db/index';

export function currentTeacherAssignments(database: typeof db | Transaction, teacherId: string) {
	return database
		.select({
			enrollmentSubjectId: enrollmentSubject.id,
			enrollmentId: enrollment.id,
			revision: enrollment.revision,
			grade: enrollmentSubject.grade,
			subjectId: enrollmentSubject.subjectId,
			studentId: enrollment.studentId,
			studentUserId: studentData.userId,
			curriculumId: enrollment.curriculumId,
			finalizedGrades: enrollment.finalizedGrades,
			yearLevel: enrollment.yearLevel,
			schoolYearStart: enrollment.schoolYearStart,
			semester: enrollment.semester,
			section: enrollment.section
		})
		.from(enrollmentSubject)
		.innerJoin(enrollment, eq(enrollment.id, enrollmentSubject.enrollmentId))
		.innerJoin(
			studentData,
			and(
				eq(studentData.studentId, enrollment.studentId),
				eq(studentData.currentEnrollmentId, enrollment.id)
			)
		)
		.where(
			and(
				eq(enrollmentSubject.teacherId, teacherId),
				eq(enrollment.status, 'enrolled'),
				isNull(enrollmentSubject.result)
			)
		)
		.as('current_teacher_assignments');
}

export function getTeacherOptions(database: typeof db | Transaction) {
	return database
		.select({ id: user.id, name: user.name, email: user.email })
		.from(user)
		.where(eq(user.role, Role.TEACHER))
		.orderBy(asc(user.name), asc(user.email))
		.all();
}

export function validateTeacherAssignments(
	database: typeof db | Transaction,
	subjects: { teacherId: string }[]
) {
	const ids = [...new Set(subjects.map(({ teacherId }) => teacherId))];
	if (!ids.length) return;
	const teachers = database
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.role, Role.TEACHER), inArray(user.id, ids)))
		.all();
	if (teachers.length !== ids.length) error(400, 'Select a valid teacher account.');
}
