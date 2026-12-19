import { MAX_ITEMS_PER_PAGE } from '#lib/components/Table/TableValues.js';
import { Role } from '#lib/Roles.js';
import { curriculum, enrollment, subject, user } from '#lib/schema.js';
import { validateUser } from '#lib/server/auth.js';
import { db } from '#lib/server/db/index.js';
import { schemaFilters } from '#lib/server/filters.js';
import { currentTeacherAssignments } from '#lib/server/teacher-assignments.js';
import { redirect } from '@sveltejs/kit';
import { and, asc, count, eq, inArray, like, or, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { readTeacherGradeStatus, teacherEnrollmentFilters } from '../filters.js';

export const load: PageServerLoad = ({ locals, url }) => {
	validateUser(locals, [Role.TEACHER]);
	const search = url.searchParams.get('q')?.trim() ?? '';
	const status = readTeacherGradeStatus(url.searchParams);
	const subjectId = url.searchParams.get('filter.subjectId')?.trim();
	const assignments = currentTeacherAssignments(db, locals.user.id);
	const roster = db
		.selectDistinct({
			studentId: assignments.studentId,
			name: user.name,
			email: user.email,
			curriculumId: assignments.curriculumId,
			curriculumName: sql<string>`${curriculum.name}`.as('curriculum_name'),
			programCode: curriculum.programCode,
			yearLevel: assignments.yearLevel,
			schoolYearStart: assignments.schoolYearStart,
			semester: assignments.semester,
			section: assignments.section,
			finalizedGrades: assignments.finalizedGrades
		})
		.from(assignments)
		.innerJoin(user, and(eq(user.id, assignments.studentUserId), eq(user.role, Role.STUDENT)))
		.innerJoin(curriculum, eq(curriculum.id, assignments.curriculumId))
		.as('current_teacher_students');
	const { filters, where: filterWhere } = schemaFilters(
		teacherEnrollmentFilters,
		enrollment,
		url.searchParams,
		{
			curriculumId: roster.curriculumId,
			programCode: roster.programCode,
			yearLevel: roster.yearLevel,
			schoolYearStart: roster.schoolYearStart,
			semester: roster.semester,
			section: roster.section
		}
	);
	const where = and(
		search ? or(like(roster.name, `%${search}%`), like(roster.email, `%${search}%`)) : undefined,
		status === 'all' ? undefined : eq(roster.finalizedGrades, status === 'finalized'),
		subjectId
			? inArray(
					roster.studentId,
					db
						.select({ id: assignments.studentId })
						.from(assignments)
						.where(eq(assignments.subjectId, subjectId))
				)
			: undefined,
		filterWhere
	);
	const total = db.select({ count: count() }).from(roster).where(where).get()!.count;
	const requested = Number(url.searchParams.get('page'));
	const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
	const lastPage = Math.max(1, Math.ceil(total / MAX_ITEMS_PER_PAGE));
	if (page > lastPage) {
		const destination = new URL(url);
		destination.searchParams.set('page', String(lastPage));
		redirect(302, destination.pathname + destination.search);
	}

	const options = db
		.selectDistinct({
			curriculumId: roster.curriculumId,
			curriculumName: roster.curriculumName,
			programCode: roster.programCode,
			yearLevel: roster.yearLevel,
			schoolYearStart: roster.schoolYearStart,
			semester: roster.semester,
			section: roster.section
		})
		.from(roster)
		.orderBy(asc(roster.programCode), asc(roster.curriculumName), asc(roster.curriculumId))
		.all();
	const orderedNumbers = (key: 'yearLevel' | 'schoolYearStart' | 'semester') =>
		[...new Set(options.map((entry) => entry[key]))].sort((a, b) => a - b);
	const curricula = new Map(
		options.map((entry) => [entry.curriculumId, `${entry.programCode} · ${entry.curriculumName}`])
	);
	const subjects = db
		.selectDistinct({ id: subject.id, code: subject.code, name: subject.name })
		.from(assignments)
		.innerJoin(subject, eq(subject.id, assignments.subjectId))
		.orderBy(asc(subject.code), asc(subject.id))
		.all();

	return {
		search,
		status,
		filters: { ...filters, ...(subjectId ? { subjectId } : {}) },
		filterOptions: {
			subjectId: subjects.map((entry) => ({
				value: entry.id,
				label: `${entry.code} · ${entry.name}`
			})),
			curriculumId: [...curricula].map(([value, label]) => ({ value, label })),
			programCode: [...new Set(options.map((entry) => entry.programCode))],
			yearLevel: orderedNumbers('yearLevel').map(String),
			schoolYearStart: orderedNumbers('schoolYearStart').map((year) => ({
				value: String(year),
				label: `${year}–${year + 1}`
			})),
			semester: orderedNumbers('semester').map(String),
			section: [...new Set(options.map((entry) => entry.section))].sort()
		},
		total,
		students: db
			.select()
			.from(roster)
			.where(where)
			.orderBy(asc(roster.name), asc(roster.studentId))
			.limit(MAX_ITEMS_PER_PAGE)
			.offset((page - 1) * MAX_ITEMS_PER_PAGE)
			.all()
	};
};
