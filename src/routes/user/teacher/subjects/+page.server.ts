import { MAX_ITEMS_PER_PAGE } from '#lib/components/Table/TableValues.js';
import { Role } from '#lib/Roles.js';
import { curriculum, enrollment, subject } from '#lib/schema.js';
import { validateUser } from '#lib/server/auth.js';
import { db } from '#lib/server/db/index.js';
import { schemaFilters } from '#lib/server/filters.js';
import { currentTeacherAssignments } from '#lib/server/teacher-assignments.js';
import { redirect } from '@sveltejs/kit';
import { and, asc, count, eq, like, or, sql } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { readTeacherGradeStatus, teacherSubjectFilters } from '../filters.js';

export const load: PageServerLoad = ({ locals, url }) => {
	validateUser(locals, [Role.TEACHER]);
	const search = url.searchParams.get('q')?.trim() ?? '';
	const status = readTeacherGradeStatus(url.searchParams);
	const assignments = currentTeacherAssignments(db, locals.user.id);
	const { filters, where: filterWhere } = schemaFilters(
		teacherSubjectFilters,
		enrollment,
		url.searchParams,
		{
			curriculumId: assignments.curriculumId
		}
	);
	const matchingSubjects = db
		.select({
			id: subject.id,
			code: subject.code,
			name: subject.name,
			studentCount: sql<number>`count(distinct ${assignments.studentId})`
				.mapWith(Number)
				.as('student_count')
		})
		.from(assignments)
		.innerJoin(subject, eq(subject.id, assignments.subjectId))
		.where(
			and(
				search
					? or(like(subject.name, `%${search}%`), like(subject.code, `%${search}%`))
					: undefined,
				status === 'all' ? undefined : eq(assignments.finalizedGrades, status === 'finalized'),
				filterWhere
			)
		)
		.groupBy(subject.id, subject.code, subject.name)
		.as('matching_teacher_subjects');
	const total = db.select({ count: count() }).from(matchingSubjects).get()!.count;
	const requested = Number(url.searchParams.get('page'));
	const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
	const lastPage = Math.max(1, Math.ceil(total / MAX_ITEMS_PER_PAGE));
	if (page > lastPage) {
		const destination = new URL(url);
		destination.searchParams.set('page', String(lastPage));
		redirect(302, destination.pathname + destination.search);
	}

	const curricula = db
		.selectDistinct({
			id: curriculum.id,
			name: curriculum.name,
			programCode: curriculum.programCode
		})
		.from(assignments)
		.innerJoin(curriculum, eq(curriculum.id, assignments.curriculumId))
		.orderBy(asc(curriculum.programCode), asc(curriculum.name), asc(curriculum.id))
		.all();
	return {
		search,
		status,
		filters,
		filterOptions: {
			curriculumId: curricula.map((entry) => ({
				value: entry.id,
				label: `${entry.programCode} · ${entry.name}`
			}))
		},
		total,
		subjects: db
			.select()
			.from(matchingSubjects)
			.orderBy(asc(matchingSubjects.code), asc(matchingSubjects.id))
			.limit(MAX_ITEMS_PER_PAGE)
			.offset((page - 1) * MAX_ITEMS_PER_PAGE)
			.all()
	};
};
