import { Role } from '#lib/Roles.js';
import { user } from '#lib/schema.js';
import { currentTeacherAssignments } from '#lib/server/teacher-assignments.js';
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import type { db } from './db/index';

export function getTeacherDashboard(database: typeof db, teacherId: string) {
	return database.transaction((tx) => {
		const assignments = currentTeacherAssignments(tx, teacherId);
		const roster = tx
			.select({
				studentId: assignments.studentId,
				name: user.name,
				subjectId: assignments.subjectId,
				finalizedGrades: assignments.finalizedGrades,
				grade: assignments.grade,
				section: assignments.section
			})
			.from(assignments)
			.innerJoin(user, and(eq(user.id, assignments.studentUserId), eq(user.role, Role.STUDENT)))
			.as('teacher_dashboard_roster');
		const unfinalized = eq(roster.finalizedGrades, false);
		const missingGrade = and(unfinalized, isNull(roster.grade));
		const counts = tx
			.select({
				students: sql<number>`count(distinct ${roster.studentId})`.mapWith(Number),
				subjects: sql<number>`count(distinct ${roster.subjectId})`.mapWith(Number),
				missingGrades: sql<number>`count(case when ${missingGrade} then 1 end)`.mapWith(Number),
				studentsMissingGrades:
					sql<number>`count(distinct case when ${missingGrade} then ${roster.studentId} end)`.mapWith(
						Number
					),
				studentsUnfinalized:
					sql<number>`count(distinct case when ${unfinalized} then ${roster.studentId} end)`.mapWith(
						Number
					)
			})
			.from(roster)
			.get()!;
		const studentsNeedingGrades = tx
			.select({
				studentId: roster.studentId,
				name: roster.name,
				section: roster.section,
				missingGrades: count()
			})
			.from(roster)
			.where(missingGrade)
			.groupBy(roster.studentId, roster.name, roster.section)
			.orderBy(desc(count()), asc(roster.name), asc(roster.studentId))
			.limit(6)
			.all();
		return {
			students: counts.students,
			subjects: counts.subjects,
			missingGrades: counts.missingGrades,
			studentsMissingGrades: counts.studentsMissingGrades,
			awaitingFinalization: counts.studentsUnfinalized - counts.studentsMissingGrades,
			studentsNeedingGrades
		};
	});
}

export type TeacherDashboardData = ReturnType<typeof getTeacherDashboard>;
