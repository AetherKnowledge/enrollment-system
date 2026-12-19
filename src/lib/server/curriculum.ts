import {
	curriculum,
	curriculumSubject,
	curriculumPrerequisite,
	enrollment,
	program,
	studentData,
	subject,
	user
} from '#lib/schema.js';
import { db, type Transaction } from '#lib/server/db/index.js';
import { error } from '@sveltejs/kit';
import { and, asc, eq, getTableColumns, isNotNull, sql } from 'drizzle-orm';
import { getCurriculumPrerequisiteError } from '#lib/subject-prerequisites.js';
import { getTeacherOptions } from '#lib/server/teacher-assignments.js';

export function getCurrentStudentCurriculumId(userId: string): string | null {
	// Follow the student's enrollment, not the program's latest curriculum revision.
	return (
		db
			.select({ id: curriculum.id })
			.from(studentData)
			.innerJoin(
				enrollment,
				and(
					eq(enrollment.id, studentData.currentEnrollmentId),
					eq(enrollment.studentId, studentData.studentId)
				)
			)
			.innerJoin(
				curriculum,
				and(eq(curriculum.id, enrollment.curriculumId), isNotNull(curriculum.publishedAt))
			)
			.where(eq(studentData.userId, userId))
			.get()?.id ?? null
	);
}

// Publication freezes the curriculum; the program pointer selects its current version.
export const curriculumStatus = sql<'draft' | 'inactive' | 'active' | 'archived'>`case
	when ${curriculum.archivedAt} is not null then 'archived'
	when ${curriculum.publishedAt} is null then 'draft'
	when ${program.activeCurriculumId} = ${curriculum.id} then 'active'
	else 'inactive' end`;

export function validateSubjectLimits(
	subjects: { yearLevel: number; semester: number }[],
	yearLevels: number,
	semesters: number
) {
	for (const entry of subjects) {
		if (entry.yearLevel > yearLevels)
			error(400, `Subject year level must be between 1 and ${yearLevels}.`);
		if (entry.semester > semesters)
			error(400, `Subject semester must be between 1 and ${semesters}.`);
	}
}

export function getCurriculumPrerequisites(
	database: typeof db | Transaction,
	curriculumId: string
) {
	return database
		.select()
		.from(curriculumPrerequisite)
		.where(eq(curriculumPrerequisite.curriculumId, curriculumId))
		.all();
}

// Call inside the caller's transaction so metadata edits and selection changes commit together.
export function setProgramCurriculum(
	tx: Transaction,
	programCode: string,
	curriculumId: string | null
) {
	const owner = tx.select().from(program).where(eq(program.code, programCode)).get();
	if (!owner) error(404, 'Program not found.');
	if (curriculumId === null) {
		tx.update(program).set({ activeCurriculumId: null }).where(eq(program.id, owner.id)).run();
		return;
	}
	const selected = tx.select().from(curriculum).where(eq(curriculum.id, curriculumId)).get();
	if (!selected) error(404, 'Curriculum not found.');
	if (selected.programCode !== owner.code)
		error(400, 'Select a curriculum belonging to this program.');
	if (!owner.isActive) error(400, 'The program must be active before activating a curriculum.');
	const entries = tx
		.select()
		.from(curriculumSubject)
		.where(eq(curriculumSubject.curriculumId, selected.id))
		.all();
	if (!entries.length) error(400, 'Add subjects before activating this curriculum.');
	validateSubjectLimits(entries, selected.yearLevels, selected.semesters);
	const prerequisites = getCurriculumPrerequisites(tx, selected.id);
	if (prerequisites.some((rule) => !entries.some((entry) => entry.subjectId === rule.subjectId)))
		error(400, 'Every prerequisite rule must belong to a subject in this curriculum.');
	const prerequisiteError = getCurriculumPrerequisiteError(
		entries.map((entry) => ({
			...entry,
			prerequisiteIds: prerequisites
				.filter((rule) => rule.subjectId === entry.subjectId)
				.map((rule) => rule.prerequisiteId)
		}))
	);
	if (prerequisiteError) error(400, prerequisiteError);
	if (owner.activeCurriculumId === selected.id && selected.archivedAt === null) return;
	for (const entry of entries) {
		if (
			![entry.yearLevel, entry.semester, entry.units].every(
				(value) => Number.isSafeInteger(value) && value > 0
			)
		)
			error(400, 'Subject year, semester, and units must be positive whole numbers.');
		if (selected.publishedAt === null) {
			const catalog = tx.select().from(subject).where(eq(subject.id, entry.subjectId)).get();
			if (!catalog) error(400, 'Subject not found.');
			tx.update(curriculumSubject)
				.set({ subjectCode: catalog.code, subjectName: catalog.name })
				.where(eq(curriculumSubject.id, entry.id))
				.run();
		}
	}
	if (selected.publishedAt === null)
		tx.update(curriculum)
			.set({ publishedAt: new Date() })
			.where(eq(curriculum.id, selected.id))
			.run();
	if (owner.activeCurriculumId && owner.activeCurriculumId !== selected.id) {
		tx.update(curriculum)
			.set({ archivedAt: new Date() })
			.where(eq(curriculum.id, owner.activeCurriculumId))
			.run();
	}
	tx.update(curriculum).set({ archivedAt: null }).where(eq(curriculum.id, selected.id)).run();
	// Existing enrollments keep their own curriculum IDs.
	tx.update(program).set({ activeCurriculumId: selected.id }).where(eq(program.id, owner.id)).run();
}

export function getCurriculum(id: string) {
	const record = db
		.select({
			id: curriculum.id,
			name: curriculum.name,
			yearLevels: curriculum.yearLevels,
			semesters: curriculum.semesters,
			programCode: curriculum.programCode,
			publishedAt: curriculum.publishedAt,
			archivedAt: curriculum.archivedAt,
			isActive: curriculum.isActive,
			status: curriculumStatus,
			activeCurriculumId: program.activeCurriculumId,
			programName: program.name
		})
		.from(curriculum)
		.innerJoin(program, eq(curriculum.programCode, program.code))
		.where(eq(curriculum.id, id))
		.get();
	if (!record) error(404, 'Curriculum not found.');
	const entries = db
		.select({ ...getTableColumns(curriculumSubject), teacherName: user.name })
		.from(curriculumSubject)
		.leftJoin(user, eq(user.id, curriculumSubject.teacherId))
		.where(eq(curriculumSubject.curriculumId, id))
		.orderBy(
			asc(curriculumSubject.yearLevel),
			asc(curriculumSubject.semester),
			asc(curriculumSubject.subjectCode)
		)
		.all();
	const prerequisites = getCurriculumPrerequisites(db, id);
	return {
		curriculum: record,
		entries: entries.map((entry) => ({
			...entry,
			prerequisiteIds: prerequisites
				.filter((rule) => rule.subjectId === entry.subjectId)
				.map((rule) => rule.prerequisiteId)
		}))
	};
}

export function getCurriculumCatalogs() {
	return {
		teachers: getTeacherOptions(db),
		programs: db
			.select({
				id: program.id,
				code: program.code,
				name: program.name,
				isActive: program.isActive
			})
			.from(program)
			.orderBy(asc(program.name), asc(program.id))
			.all(),
		subjects: db
			.select({
				id: subject.id,
				code: subject.code,
				name: subject.name,
				isActive: subject.isActive
			})
			.from(subject)
			.orderBy(asc(subject.code), asc(subject.id))
			.all()
	};
}
