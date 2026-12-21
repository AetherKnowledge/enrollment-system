import { Role } from '#lib/Roles.js';
import {
	getEnrollmentLockReason,
	getGradeConcerns,
	getGradeStatus
} from '#lib/enrollment-grades.js';
import {
	user,
	clearanceSubmission,
	enrollment,
	curriculum,
	curriculumSubject,
	enrollmentSubject,
	program,
	studentData,
	subject,
	curriculumPrerequisite,
	SubjectSource
} from '#lib/schema.js';
import type { db, Transaction } from '#lib/server/db/index.js';
import { error } from '@sveltejs/kit';
import { and, count, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { documentEnrollmentBlock } from '#lib/server/documents.js';
import { getClearancePolicy } from '#lib/server/clearance-settings.js';
import { getMissingPrerequisites } from '#lib/subject-prerequisites.js';
import { validateTeacherAssignments } from '#lib/server/teacher-assignments.js';

export function getEnrollmentPrerequisites(
	database: typeof db | Transaction,
	studentId: string,
	curriculumId: string,
	excludedEnrollmentId?: string
) {
	return {
		requirements: database
			.select({
				subjectId: curriculumPrerequisite.subjectId,
				prerequisiteId: curriculumPrerequisite.prerequisiteId,
				code: subject.code,
				name: subject.name
			})
			.from(curriculumPrerequisite)
			.innerJoin(subject, eq(subject.id, curriculumPrerequisite.prerequisiteId))
			.where(eq(curriculumPrerequisite.curriculumId, curriculumId))
			.all(),
		attempts: database
			.select({
				subjectId: enrollmentSubject.subjectId,
				grade: enrollmentSubject.grade,
				finalizedGrades: enrollment.finalizedGrades,
				schoolYearStart: enrollment.schoolYearStart,
				semester: enrollment.semester
			})
			.from(enrollmentSubject)
			.innerJoin(enrollment, eq(enrollment.id, enrollmentSubject.enrollmentId))
			.where(
				and(
					eq(enrollment.studentId, studentId),
					notInArray(enrollment.status, ['dropped', 'voided']),
					excludedEnrollmentId ? ne(enrollment.id, excludedEnrollmentId) : undefined
				)
			)
			.all()
	};
}

export const enrollStudentSchema = z.object({
	userId: z.string().trim().min(1, 'Student account is required'),
	programCode: z.string().trim().min(1, 'Program is required'),
	curriculumId: z.string().trim().min(1, 'Curriculum is required'),
	currentEnrollmentId: z.string().nullable(),
	acknowledgeGradeConcerns: z.boolean().default(false),
	section: z.string().trim().min(1, 'Section is required'),
	schoolYearStart: z.number().int().positive('School year start must be a positive integer'),
	semester: z.number().int().positive('Semester must be a positive integer'),
	yearLevel: z.number().int().positive('Year level must be a positive integer'),

	subjects: z
		.array(
			z.object({
				id: z.string().trim().min(1, 'Subject ID is required'),
				teacherId: z.string().trim().min(1).optional(),
				units: z.number().positive('Units must be positive')
			})
		)
		.min(1, 'At least one subject must be selected')
});

export type EnrollStudentInput = z.infer<typeof enrollStudentSchema>;
const SECTION_CAPACITY = 50;
export const sectionAssignmentSchema = enrollStudentSchema.pick({
	programCode: true,
	schoolYearStart: true,
	semester: true,
	yearLevel: true,
	section: true
});
type SectionAssignment = z.infer<typeof sectionAssignmentSchema>;

export function getSectionCapacity(
	tx: typeof db | Transaction,
	assignment: SectionAssignment,
	existingEnrollmentId?: string
) {
	const occupancy = tx
		.select({
			total: count(),
			alreadyAssigned: count(
				sql`case when ${enrollment.id} = ${existingEnrollmentId ?? null} then 1 end`
			)
		})
		.from(enrollment)
		.innerJoin(curriculum, eq(curriculum.id, enrollment.curriculumId))
		.where(
			and(
				eq(curriculum.programCode, assignment.programCode),
				eq(enrollment.schoolYearStart, assignment.schoolYearStart),
				eq(enrollment.semester, assignment.semester),
				eq(enrollment.yearLevel, assignment.yearLevel),
				sql`lower(trim(${enrollment.section})) = lower(trim(${assignment.section}))`,
				inArray(enrollment.status, ['enrolled', 'completed'])
			)
		)
		.get()!;
	return {
		occupied: occupancy.total,
		limit: SECTION_CAPACITY,
		full: occupancy.total >= SECTION_CAPACITY,
		alreadyAssigned: occupancy.alreadyAssigned > 0
	};
}

export function requireSectionCapacity(
	tx: typeof db | Transaction,
	assignment: SectionAssignment,
	existingEnrollmentId?: string
) {
	const capacity = getSectionCapacity(tx, assignment, existingEnrollmentId);
	// Corrections within the same section do not add a seat, including legacy over-capacity sections.
	if (capacity.full && !capacity.alreadyAssigned)
		error(
			409,
			`Section ${assignment.section} is full. The limit is ${capacity.limit} students. Choose another section.`
		);
}

type EnrollmentSubjectValues = Omit<
	typeof enrollmentSubject.$inferInsert,
	'enrollmentId' | 'addedBy'
>;

export { getEnrollmentLockReason } from '#lib/enrollment-grades.js';

export function getOutstandingEnrollmentSubjects(
	database: typeof db | Transaction,
	studentId: string
) {
	const attempts = database
		.select({
			id: enrollmentSubject.subjectId,
			code: enrollmentSubject.subjectCode,
			name: enrollmentSubject.subjectName,
			units: enrollmentSubject.units,
			grade: enrollmentSubject.grade,
			schoolYearStart: enrollment.schoolYearStart,
			semester: enrollment.semester
		})
		.from(enrollmentSubject)
		.innerJoin(enrollment, eq(enrollment.id, enrollmentSubject.enrollmentId))
		.where(
			and(
				eq(enrollment.studentId, studentId),
				eq(enrollment.finalizedGrades, true),
				notInArray(enrollment.status, ['dropped', 'voided'])
			)
		)
		.orderBy(
			desc(enrollment.schoolYearStart),
			desc(enrollment.semester),
			desc(enrollment.enrolledAt),
			desc(enrollment.id)
		)
		.all();
	// A later finalized result replaces an earlier failure or INC for the same subject.
	const latest = new Map<string, (typeof attempts)[number]>();
	for (const attempt of attempts) if (!latest.has(attempt.id)) latest.set(attempt.id, attempt);
	return [...latest.values()].filter(
		(attempt) => attempt.grade === null || getGradeStatus(attempt.grade, true) === 'Failed'
	);
}

// Share eligibility and curriculum checks between enrollment pages and the command.
export function getEnrollmentContext(
	database: typeof db | Transaction,
	userId: string,
	programCode: string,
	existingCurriculumId?: string
) {
	const record = database
		.select({ student: studentData, user: { id: user.id, name: user.name, email: user.email } })
		.from(studentData)
		.innerJoin(user, eq(user.id, studentData.userId))
		.where(and(eq(user.id, userId), eq(user.role, Role.STUDENT)))
		.get();
	if (!record) error(404, 'Student not found.');

	// Continuing students retain their assigned version; new students/program transfers use the active one.
	const owner = database.select().from(program).where(eq(program.code, programCode)).get();
	if (!owner) error(404, 'Program not found.');
	const existing = existingCurriculumId
		? database
				.select()
				.from(curriculum)
				.where(and(eq(curriculum.id, existingCurriculumId), eq(curriculum.programCode, owner.code)))
				.get()
		: undefined;
	if (!owner.isActive && !existing)
		error(400, 'The program must be active before enrolling students.');
	const assigned =
		!existingCurriculumId && record.student.currentEnrollmentId
			? database
					.select({ curriculumId: enrollment.curriculumId })
					.from(enrollment)
					.innerJoin(curriculum, eq(curriculum.id, enrollment.curriculumId))
					.where(
						and(
							eq(enrollment.id, record.student.currentEnrollmentId),
							eq(enrollment.studentId, record.student.studentId),
							ne(enrollment.status, 'voided'),
							eq(curriculum.programCode, owner.code)
						)
					)
					.get()
			: undefined;
	if (!existing && !assigned && !owner.activeCurriculumId)
		error(404, 'Select an active curriculum for this program before enrolling students.');

	const selectedCurriculum = database
		.select()
		.from(curriculum)
		.where(eq(curriculum.id, existing?.id ?? assigned?.curriculumId ?? owner.activeCurriculumId!))
		.get();
	if (
		!selectedCurriculum ||
		selectedCurriculum.programCode !== owner.code ||
		selectedCurriculum.publishedAt === null ||
		(!existing &&
			!assigned &&
			(selectedCurriculum.archivedAt !== null || !selectedCurriculum.isActive))
	) {
		error(409, 'The selected curriculum is unavailable. Refresh and try again.');
	}

	return { ...record, curriculum: selectedCurriculum, program: owner };
}

// Validate enrollment ownership, term, curriculum, and subject selection inside the transaction.
export function getEnrollmentPlan(database: typeof db | Transaction, data: EnrollStudentInput) {
	const { automatedClearanceVerificationEnabled } = getClearancePolicy(database);
	const context = getEnrollmentContext(database, data.userId, data.programCode);
	const selectedCurriculum = context.curriculum;
	if (selectedCurriculum.id !== data.curriculumId)
		error(409, 'Selected curriculum changed. Refresh and try again.');
	if (context.student.currentEnrollmentId !== data.currentEnrollmentId)
		error(409, 'Current enrollment changed. Refresh and try again.');
	const documentBlock = documentEnrollmentBlock(database, data.userId, data, selectedCurriculum);
	if (documentBlock) error(409, documentBlock);
	const duplicate = database
		.select({ id: enrollment.id })
		.from(enrollment)
		.where(
			and(
				eq(enrollment.studentId, context.student.studentId),
				eq(enrollment.schoolYearStart, data.schoolYearStart),
				eq(enrollment.semester, data.semester),
				notInArray(enrollment.status, ['dropped', 'voided'])
			)
		)
		.get();
	if (duplicate)
		error(409, 'This student already has an enrollment for that school year and semester.');
	if (context.student.currentEnrollmentId) {
		const current = database
			.select()
			.from(enrollment)
			.where(
				and(
					eq(enrollment.id, context.student.currentEnrollmentId),
					eq(enrollment.studentId, context.student.studentId)
				)
			)
			.get();
		if (!current) error(409, 'Current enrollment is unavailable. Refresh and try again.');
		const clearance = database
			.select()
			.from(clearanceSubmission)
			.where(eq(clearanceSubmission.enrollmentId, current.id))
			.get();
		if (
			current.status !== 'dropped' &&
			!current.manualClearanceVerifiedAt &&
			automatedClearanceVerificationEnabled &&
			clearance &&
			(clearance.status !== 'verified' || !clearance.requestedAt)
		)
			error(409, 'The student must send clearance for review and staff must verify it first.');
		const concerns = getGradeConcerns(
			database
				.select({ grade: enrollmentSubject.grade })
				.from(enrollmentSubject)
				.where(eq(enrollmentSubject.enrollmentId, current.id))
				.all(),
			current.finalizedGrades && current.status !== 'dropped'
		);
		const lockReason = getEnrollmentLockReason(current, concerns.failedCount);
		if (lockReason) error(409, lockReason);
		if ((concerns.failedCount || concerns.incompleteCount) && !data.acknowledgeGradeConcerns)
			error(
				409,
				'This student has failing or incomplete grades. Review the current enrollment and acknowledge the warning before enrolling.'
			);
		if (
			data.schoolYearStart < current.schoolYearStart ||
			(data.schoolYearStart === current.schoolYearStart &&
				(current.status === 'dropped'
					? data.semester < current.semester
					: data.semester <= current.semester))
		)
			error(400, 'Select a term after the current enrollment.');
	}
	requireSectionCapacity(database, data);
	return {
		...context,
		subjects: getEnrollmentSubjects(database, data, selectedCurriculum, context.student.studentId)
	};
}

// Corrections and new enrollments share catalog validation and subject classification.
export function getEnrollmentSubjects(
	database: typeof db | Transaction,
	data: EnrollStudentInput,
	selectedCurriculum: typeof curriculum.$inferSelect,
	studentId: string,
	excludedEnrollmentId?: string,
	existingTeachers?: ReadonlyMap<string, string>
) {
	if (
		data.yearLevel > selectedCurriculum.yearLevels ||
		data.semester > selectedCurriculum.semesters
	) {
		error(400, 'Year level and semester must be within the selected curriculum limits.');
	}

	// Validate the complete subject selection before writing enrollment records.
	const ids = data.subjects.map((entry) => entry.id);
	if (new Set(ids).size !== ids.length)
		error(400, 'A subject can only appear once in an enrollment.');

	const catalog = new Map(
		database
			.select()
			.from(subject)
			.where(inArray(subject.id, ids))
			.all()
			.map((entry) => [entry.id, entry])
	);
	if (catalog.size !== ids.length) error(400, 'One or more subjects do not exist in the database.');
	const prerequisites = getEnrollmentPrerequisites(
		database,
		studentId,
		selectedCurriculum.id,
		excludedEnrollmentId
	);
	const missing = getMissingPrerequisites(
		prerequisites.requirements,
		prerequisites.attempts,
		data
	).filter((entry) => catalog.has(entry.subjectId));
	if (missing.length)
		error(
			409,
			`Prerequisites not completed: ${missing.map((entry) => `${catalog.get(entry.subjectId)!.code} requires ${entry.code} (${entry.status})`).join('; ')}. Pass and finalize these prerequisite subjects in an earlier term before enrolling.`
		);

	const curriculumSubjects = new Map(
		database
			.select()
			.from(curriculumSubject)
			.where(
				and(
					eq(curriculumSubject.curriculumId, selectedCurriculum.id),
					inArray(curriculumSubject.subjectId, ids)
				)
			)
			.all()
			.map((entry) => [entry.subjectId, entry])
	);

	// Preserve published names and codes for curriculum subjects; all subjects allow custom units.
	const subjects: EnrollmentSubjectValues[] = data.subjects.map((entry) => {
		const curriculumEntry = curriculumSubjects.get(entry.id);
		const match =
			curriculumEntry?.yearLevel === data.yearLevel && curriculumEntry.semester === data.semester
				? curriculumEntry
				: undefined;
		const catalogSubject = catalog.get(entry.id)!;
		const teacherId =
			entry.teacherId ?? existingTeachers?.get(entry.id) ?? curriculumEntry?.teacherId;
		if (!teacherId) error(400, `Select a teacher for ${catalogSubject.code}.`);

		return {
			subjectId: entry.id,
			teacherId,
			curriculumSubjectId: match?.id ?? null,
			source: match ? SubjectSource.CURRICULUM : SubjectSource.EXTRA,
			subjectCode: match?.subjectCode ?? catalogSubject.code,
			subjectName: match?.subjectName ?? catalogSubject.name,
			units: entry.units
		};
	});
	validateTeacherAssignments(database, subjects);

	return subjects;
}
