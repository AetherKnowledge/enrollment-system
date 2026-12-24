import { Role } from '#lib/Roles.js';
import {
	curriculumSubject,
	curriculum,
	enrollment,
	enrollmentSubject,
	program,
	studentData,
	subject,
	user
} from '#lib/schema.js';
import { getGradeConcerns } from '#lib/enrollment-grades.js';
import { validateUser } from '#lib/server/auth.js';
import { db } from '#lib/server/db/index.js';
import {
	getEnrollmentContext,
	getEnrollmentLockReason,
	getEnrollmentPrerequisites,
	getNextEnrollmentPlacement,
	getOutstandingEnrollmentSubjects,
	requirePendingEnrollmentRequest
} from '#lib/server/enrollment.js';
import { error, isHttpError } from '@sveltejs/kit';
import { getTeacherOptions } from '#lib/server/teacher-assignments.js';
import { and, asc, eq, getTableColumns, isNull, or } from 'drizzle-orm';
import { getStudentEnrollment } from './student-enrollment';
import { canCorrectEnrollment } from './enrollment-corrections';

export function loadEnrollmentEditor({
	locals,
	url,
	userId,
	enrollmentId
}: {
	locals: App.Locals;
	url: URL;
	userId: string;
	enrollmentId?: string;
}) {
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	const record = db
		.select({ student: studentData, name: user.name, email: user.email })
		.from(studentData)
		.innerJoin(user, eq(user.id, studentData.userId))
		.where(and(eq(user.id, userId), eq(user.role, Role.STUDENT)))
		.get();
	if (!record) error(404, 'Student not found.');
	const correction = enrollmentId ? getStudentEnrollment(db, userId, enrollmentId) : null;
	if (correction && !canCorrectEnrollment(locals.user?.role, correction))
		error(
			409,
			'Only unfinalized enrollments can be corrected. Registrars can correct only the current enrollment.'
		);
	const target = correction
		? db
				.select({
					...getTableColumns(enrollment),
					programCode: curriculum.programCode,
					curriculumSemesters: curriculum.semesters
				})
				.from(enrollment)
				.innerJoin(curriculum, eq(curriculum.id, enrollment.curriculumId))
				.where(eq(enrollment.id, correction.enrollment.id))
				.get()!
		: null;
	const originalSubjects = target
		? db
				.select()
				.from(enrollmentSubject)
				.where(eq(enrollmentSubject.enrollmentId, target.id))
				.orderBy(asc(enrollmentSubject.subjectCode))
				.all()
		: [];
	const current = record.student.currentEnrollmentId
		? (db
				.select({
					...getTableColumns(enrollment),
					programCode: curriculum.programCode,
					curriculumSemesters: curriculum.semesters
				})
				.from(enrollment)
				.innerJoin(curriculum, eq(curriculum.id, enrollment.curriculumId))
				.where(
					and(
						eq(enrollment.id, record.student.currentEnrollmentId),
						eq(enrollment.studentId, record.student.studentId)
					)
				)
				.get() ?? null)
		: null;
	if (record.student.currentEnrollmentId && !current)
		error(409, 'Current enrollment is unavailable. Refresh and try again.');
	const requestId = correction ? null : url.searchParams.get('requestId');
	const request = requestId
		? requirePendingEnrollmentRequest(db, requestId, userId, record.student.currentEnrollmentId)
		: null;
	const gradeConcerns = getGradeConcerns(
		current && !correction
			? db
					.select({ grade: enrollmentSubject.grade, result: enrollmentSubject.result })
					.from(enrollmentSubject)
					.where(eq(enrollmentSubject.enrollmentId, current.id))
					.all()
			: [],
		!correction && !!current?.finalizedGrades && current.status !== 'dropped'
	);
	const enrollmentLockReason = correction
		? null
		: getEnrollmentLockReason(current, gradeConcerns.failedCount);
	const programs = db
		.select({ code: program.code, name: program.name })
		.from(program)
		.where(
			or(eq(program.isActive, true), target ? eq(program.code, target.programCode) : undefined)
		)
		.orderBy(asc(program.code))
		.all();
	const editRequest = url.searchParams.get('edit') === '1';
	const programCode =
		(!request || editRequest ? url.searchParams.get('programCode')?.trim() : '') ||
		request?.programCode ||
		programs.find((entry) => entry.code === (target ?? current)?.programCode)?.code ||
		'';
	let context: ReturnType<typeof getEnrollmentContext> | null = null;
	if (programCode && !enrollmentLockReason) {
		try {
			context = getEnrollmentContext(db, userId, programCode, target?.curriculumId);
		} catch (cause) {
			if (!request || !isHttpError(cause) || cause.status >= 500) throw cause;
			// A program can lose its active curriculum while a request is pending.
		}
	}
	const restoring = !correction && current?.status === 'dropped';
	const placement = target ?? request ?? getNextEnrollmentPlacement(current);
	return {
		request: request
			? {
					...request,
					transfer:
						!!current && !!request.programCode && request.programCode !== current.programCode
				}
			: null,
		editRequest,
		editing: target
			? { enrollmentId: target.id, revision: target.revision, originalSubjects }
			: null,
		restoringDropped: restoring,
		enrollmentLockReason,
		gradeConcerns,
		student: {
			...record.student,
			name: record.name,
			email: record.email,
			yearLevel: placement.yearLevel,
			semester: placement.semester,
			section: (target ?? current)?.section ?? ''
		},
		programs,
		programCode: programCode ?? '',
		schoolYearStart: placement.schoolYearStart,
		plan: context
			? {
					teachers: getTeacherOptions(db),
					prerequisites: getEnrollmentPrerequisites(
						db,
						record.student.studentId,
						context.curriculum.id,
						target?.id
					),
					restoredSubjects: target
						? programCode === target.programCode
							? originalSubjects.map((entry) => ({ id: entry.subjectId, units: entry.units }))
							: null
						: restoring && programCode === current.programCode
							? db
									.select({ id: enrollmentSubject.subjectId, units: enrollmentSubject.units })
									.from(enrollmentSubject)
									.where(
										and(
											eq(enrollmentSubject.enrollmentId, current.id),
											isNull(enrollmentSubject.result)
										)
									)
									.orderBy(asc(enrollmentSubject.subjectCode))
									.all()
							: null,
					outstandingSubjects: getOutstandingEnrollmentSubjects(db, record.student.studentId),
					curriculum: context.curriculum,
					program: context.program,
					entries: db
						.select()
						.from(curriculumSubject)
						.where(eq(curriculumSubject.curriculumId, context.curriculum.id))
						.orderBy(
							asc(curriculumSubject.yearLevel),
							asc(curriculumSubject.semester),
							asc(curriculumSubject.subjectCode)
						)
						.all(),
					subjects: db
						.select({
							id: subject.id,
							code: subject.code,
							name: subject.name,
							isActive: subject.isActive
						})
						.from(subject)
						.orderBy(asc(subject.code))
						.all()
				}
			: null
	};
}
