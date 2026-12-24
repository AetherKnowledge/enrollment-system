import { Role } from '#lib/Roles.js';
import {
	HISTORICAL_CSV_PROFILE_COLUMNS,
	historicalCsvField,
	readHistoricalCsv,
	transferCreditSchema,
	type HistoricalEnrollment,
	type HistoricalImportMatch,
	type HistoricalIssue
} from '#lib/historical-enrollment.js';
import {
	curriculum,
	curriculumSubject,
	enrollment,
	enrollmentAudit,
	enrollmentRequest,
	enrollmentSubject,
	studentData,
	subject,
	SubjectSource,
	transferCredit,
	user
} from '#lib/schema.js';
import { compareTerm } from '#lib/subject-prerequisites.js';
import { createStudentSchema } from '#lib/students.js';
import { formatPersonName } from '#lib/person-name.js';
import { error, isHttpError } from '@sveltejs/kit';
import { and, asc, desc, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { db, Transaction } from './db/index';

type Database = typeof db | Transaction;
type Actor = { id: string; name: string };
type StudentDetails = z.infer<typeof createStudentSchema>;
type ImportStudent = { name: string; email: string } & (
	{ userId: string } | { userId: null; details: StudentDetails }
);

function historicalStudents(database: Database) {
	return database
		.select({
			id: user.id,
			name: user.name,
			email: user.email,
			studentNumber: studentData.studentId,
			currentEnrollmentId: studentData.currentEnrollmentId
		})
		.from(studentData)
		.innerJoin(user, eq(user.id, studentData.userId));
}

export function findHistoricalStudent(database: Database, studentNumber: string) {
	return historicalStudents(database)
		.where(and(eq(studentData.studentId, studentNumber), eq(user.role, Role.STUDENT)))
		.get();
}

export function searchHistoricalStudentsByNumber(database: Database, number: string) {
	const exact = eq(studentData.studentId, number);
	const results = historicalStudents(database)
		.where(
			and(
				eq(user.role, Role.STUDENT),
				sql`instr(lower(${studentData.studentId}), lower(${number})) > 0`
			)
		)
		.orderBy(desc(exact), asc(studentData.studentId))
		.limit(8)
		.all();
	const match = results.find((entry) => entry.studentNumber === number) ?? null;
	return { match, suggestions: match ? [] : results };
}

function planHistoricalEnrollment(database: Database, record: HistoricalEnrollment) {
	const selected = database
		.select()
		.from(curriculum)
		.where(
			and(
				eq(curriculum.programCode, record.programCode),
				eq(curriculum.name, record.curriculumName)
			)
		)
		.get();
	if (!selected || !selected.publishedAt)
		error(400, 'Choose an existing published curriculum for this program.');
	if (record.yearLevel > selected.yearLevels || record.semester > selected.semesters)
		error(400, 'Year level or semester exceeds this curriculum’s limits.');
	const duplicate = database
		.select({ id: enrollment.id })
		.from(enrollment)
		.where(
			and(
				eq(enrollment.studentId, record.studentNumber),
				eq(enrollment.schoolYearStart, record.schoolYearStart),
				eq(enrollment.semester, record.semester),
				notInArray(enrollment.status, ['voided', 'dropped'])
			)
		)
		.get();
	if (duplicate) error(409, 'This student already has an enrollment for this term.');
	const newest = database
		.select()
		.from(enrollment)
		.where(and(eq(enrollment.studentId, record.studentNumber), ne(enrollment.status, 'voided')))
		.orderBy(
			desc(enrollment.schoolYearStart),
			desc(enrollment.semester),
			desc(enrollment.enrolledAt),
			desc(enrollment.id)
		)
		.get();
	const becomesCurrent = !newest || compareTerm(record, newest) >= 0;
	if (!becomesCurrent && !record.finalizedGrades)
		error(409, 'A term before the latest enrollment must have finalized grades.');
	const codes = record.subjects.map((entry) => entry.code);
	if (new Set(codes).size !== codes.length) error(400, 'A subject can only appear once per term.');
	const catalog = new Map(
		database
			.select({
				id: subject.id,
				code: subject.code,
				name: subject.name,
				entry: curriculumSubject
			})
			.from(subject)
			.leftJoin(
				curriculumSubject,
				and(
					eq(curriculumSubject.subjectId, subject.id),
					eq(curriculumSubject.curriculumId, selected.id)
				)
			)
			.where(inArray(subject.code, codes))
			.all()
			.map((entry) => [entry.code, entry])
	);
	const subjects = record.subjects.map((entry) => {
		const info = catalog.get(entry.code);
		if (!info) error(400, `Unknown subject code ${entry.code}. Add it to the catalog first.`);
		const match =
			info.entry?.yearLevel === record.yearLevel && info.entry.semester === record.semester
				? info.entry
				: null;
		const teacherFilter = entry.teacherId
			? eq(user.id, entry.teacherId)
			: entry.teacherEmail
				? sql`lower(${user.email}) = ${entry.teacherEmail.toLowerCase()}`
				: undefined;
		const teacher = teacherFilter
			? database
					.select({ id: user.id })
					.from(user)
					.where(and(eq(user.role, Role.TEACHER), teacherFilter))
					.get()
			: undefined;
		if (teacherFilter && !teacher)
			error(
				400,
				entry.teacherId
					? `Choose a valid teacher for ${entry.code}.`
					: `No teacher matches the email for ${entry.code}.`
			);
		return {
			subjectId: info.id,
			teacherId: teacher?.id ?? null,
			curriculumSubjectId: match?.id ?? null,
			source: match ? SubjectSource.CURRICULUM : SubjectSource.EXTRA,
			subjectCode: match?.subjectCode ?? info.code,
			subjectName: match?.subjectName ?? info.name,
			units: entry.units,
			grade: typeof entry.grade === 'number' ? entry.grade : null,
			result: entry.result ?? null
		};
	});
	return { record, selected, subjects, becomesCurrent };
}

function writeHistoricalEnrollment(
	tx: Transaction,
	plan: ReturnType<typeof planHistoricalEnrollment>,
	actor: Actor,
	userId: string
) {
	const { record, selected, subjects, becomesCurrent } = plan;
	const now = new Date();
	const inserted = tx
		.insert(enrollment)
		.values({
			studentId: record.studentNumber,
			curriculumId: selected.id,
			section: record.section,
			schoolYearStart: record.schoolYearStart,
			semester: record.semester,
			yearLevel: record.yearLevel,
			status: record.clearanceVerified ? 'completed' : 'enrolled',
			finalizedGrades: record.finalizedGrades,
			submittedClearance: record.clearanceVerified,
			manualClearanceVerifiedAt: record.clearanceVerified ? now : null,
			manualClearanceVerifiedBy: record.clearanceVerified ? actor.id : null,
			manualClearanceVerifierName: record.clearanceVerified ? actor.name : null,
			followUpCompletedAt: record.followUpCompleted ? now : null
		})
		.returning()
		.get();
	const { id } = inserted;
	const attempts = tx
		.insert(enrollmentSubject)
		.values(subjects.map((entry) => ({ ...entry, enrollmentId: id, addedBy: actor.id })))
		.returning()
		.all();
	const pending = and(
		eq(enrollmentRequest.userId, userId),
		eq(enrollmentRequest.status, 'pending')
	);
	// Associate requests for imported terms before closing requests superseded by the new placement.
	tx.update(enrollmentRequest)
		.set({ status: 'enrolled', resultEnrollmentId: id })
		.where(
			and(
				pending,
				eq(enrollmentRequest.schoolYearStart, record.schoolYearStart),
				eq(enrollmentRequest.semester, record.semester),
				sql`(${enrollmentRequest.programCode} is null or ${enrollmentRequest.programCode} = ${record.programCode})`
			)
		)
		.run();
	if (becomesCurrent) {
		tx.update(studentData)
			.set({ currentEnrollmentId: id })
			.where(eq(studentData.userId, userId))
			.run();
		// A request based on the former placement may no longer be valid.
		tx.update(enrollmentRequest).set({ status: 'cancelled' }).where(pending).run();
	}
	tx.insert(enrollmentAudit)
		.values({
			enrollmentId: id,
			actorId: actor.id,
			actorName: actor.name,
			action: 'imported',
			reason: record.reference,
			before: {},
			after: {
				enrollment: inserted,
				curriculum: { name: selected.name, programCode: selected.programCode },
				subjects: attempts
			}
		})
		.run();
	return { enrollmentId: id, userId };
}

export function recordHistoricalEnrollment(
	tx: Transaction,
	record: HistoricalEnrollment,
	actor: Actor,
	expectedUserId: string
) {
	const student = findHistoricalStudent(tx, record.studentNumber);
	if (!student || student.id !== expectedUserId)
		error(409, 'The student number changed. Look up the account again.');
	return writeHistoricalEnrollment(tx, planHistoricalEnrollment(tx, record), actor, student.id);
}

function planHistoricalCsv(database: Database, csv: string) {
	const { rows, issues, profiles, drafts } = readHistoricalCsv(csv);
	const plans: {
		row: number;
		plan: ReturnType<typeof planHistoricalEnrollment>;
		student: ImportStudent;
	}[] = [];
	const numberByRow = new Map(drafts.map(({ row, values }) => [row, values.student_number]));
	const emailOwners = new Map<string, Map<string, number>>();
	for (const { row, values } of drafts) {
		if (!values.email || !values.student_number) continue;
		const email = values.email.toLowerCase();
		const owners = emailOwners.get(email) ?? new Map<string, number>();
		if (!owners.has(values.student_number)) owners.set(values.student_number, row);
		emailOwners.set(email, owners);
	}
	for (const owners of emailOwners.values()) {
		if (owners.size < 2) continue;
		for (const row of owners.values())
			issues.push({ row, field: 'email', message: 'Two student numbers use this email.' });
	}
	const blockedNumbers = new Set(issues.map(({ row }) => numberByRow.get(row)));
	const accounts = new Map<string, ImportStudent | null>();
	const latest = new Map<string, HistoricalEnrollment>();
	for (const { record } of rows) {
		const previous = latest.get(record.studentNumber);
		if (!previous || compareTerm(record, previous) > 0) latest.set(record.studentNumber, record);
	}
	for (const { row, record } of rows) {
		const number = record.studentNumber;
		if (blockedNumbers.has(number)) continue;
		try {
			if (!accounts.has(number)) {
				accounts.set(number, null);
				const profile = profiles.get(number) ?? {};
				const existing = findHistoricalStudent(database, number);
				if (existing) {
					if (profile.email && profile.email !== existing.email.toLowerCase())
						error(409, 'The supplied email differs from the account for this student number.');
					accounts.set(number, { userId: existing.id, email: existing.email, name: existing.name });
				} else {
					if (!Object.keys(profile).length)
						error(
							400,
							'Student number not found. Choose New student on one row and enter the account details.'
						);
					const parsed = createStudentSchema.safeParse(profile);
					if (!parsed.success) {
						const studentDrafts = drafts.filter(({ values }) => values.student_number === number);
						const detailsRow = studentDrafts.find(({ values }) =>
							HISTORICAL_CSV_PROFILE_COLUMNS.some(([column]) => values[column])
						);
						issues.push(
							...parsed.error.issues.map(({ path, message }) => {
								const field = historicalCsvField(path);
								const sourceRow = field
									? studentDrafts.find(({ values }) => values[field])
									: undefined;
								return { row: sourceRow?.row ?? detailsRow?.row ?? row, field, message };
							})
						);
						continue;
					}
					const details = parsed.data;
					if (
						database
							.select({ id: user.id })
							.from(user)
							.where(sql`lower(${user.email}) = ${details.email}`)
							.get()
					)
						error(
							409,
							'This email is already assigned to another account or student number in the CSV.'
						);
					if (
						database
							.select({ id: studentData.studentId })
							.from(studentData)
							.where(eq(studentData.studentId, number))
							.get()
					)
						error(409, 'This student number is linked to another account.');
					accounts.set(number, {
						userId: null,
						name: formatPersonName(details),
						email: details.email,
						details
					});
				}
			}
			const student = accounts.get(number);
			if (!student) continue;
			const plan = planHistoricalEnrollment(database, record);
			if (latest.get(record.studentNumber) !== record) {
				if (!record.finalizedGrades)
					error(409, 'A term before another imported enrollment must have finalized grades.');
				plan.becomesCurrent = false;
			}
			plans.push({ row, plan, student });
		} catch (cause) {
			if (!isHttpError(cause) || cause.status >= 500) throw cause;
			issues.push({ row, message: cause.body.message });
			blockedNumbers.add(number);
		}
	}
	return {
		plans: plans.filter(({ plan }) => !blockedNumbers.has(plan.record.studentNumber)),
		issues
	};
}

export function previewHistoricalCsv(database: Database, csv: string) {
	const { plans, issues } = planHistoricalCsv(database, csv);
	return {
		issues,
		rows: plans.map(({ row, plan, student }) => ({
			match: {
				row,
				userId: student.userId,
				curriculumId: plan.selected.id,
				becomesCurrent: plan.becomesCurrent
			},
			record: {
				...plan.record,
				subjects: plan.record.subjects.map((entry, index) => ({
					...entry,
					source: plan.subjects[index].source
				}))
			},
			name: student.name,
			email: student.email
		}))
	};
}

export function importHistoricalCsv(
	database: typeof db,
	csv: string,
	matches: HistoricalImportMatch[],
	actor: Actor,
	createStudent: (tx: Transaction, number: string, details: StudentDetails) => string
): {
	imported: number;
	createdStudents: number;
	issues: HistoricalIssue[];
} {
	return database.transaction(
		(tx) => {
			const { plans, issues } = planHistoricalCsv(tx, csv);
			if (issues.length) return { imported: 0, createdStudents: 0, issues };
			const expected = new Map(matches.map((match) => [match.row, match]));
			for (const { row, plan, student } of plans) {
				const match = expected.get(row);
				if (
					match?.userId !== student.userId ||
					match.curriculumId !== plan.selected.id ||
					match.becomesCurrent !== plan.becomesCurrent
				)
					issues.push({
						row,
						message: 'Student or placement changed since preview. Preview the rows again.'
					});
			}
			if (issues.length) return { imported: 0, createdStudents: 0, issues };
			plans.sort((a, b) => compareTerm(a.plan.record, b.plan.record));
			const created = new Map<string, string>();
			for (const { plan, student } of plans) {
				const number = plan.record.studentNumber;
				let userId: string;
				if (student.userId === null) {
					userId = created.get(number) ?? createStudent(tx, number, student.details);
					created.set(number, userId);
				} else userId = student.userId;
				writeHistoricalEnrollment(tx, plan, actor, userId);
			}
			return { imported: plans.length, createdStudents: created.size, issues: [] };
		},
		{ behavior: 'immediate' }
	);
}

export function recordTransferCredit(
	tx: Transaction,
	input: z.infer<typeof transferCreditSchema>,
	actor: Actor,
	expectedUserId: string
) {
	const student = findHistoricalStudent(tx, input.studentNumber);
	if (!student || student.id !== expectedUserId) error(409, 'Look up the student account again.');
	const equivalent = tx
		.select({ id: subject.id })
		.from(subject)
		.where(eq(subject.code, input.subjectCode))
		.get();
	if (!equivalent) error(400, 'Choose an equivalent subject from the catalog.');
	const inserted = tx
		.insert(transferCredit)
		.values({
			studentUserId: student.id,
			subjectId: equivalent.id,
			schoolYearStart: input.schoolYearStart,
			semester: input.semester,
			source: input.source,
			reference: input.reference,
			approvedBy: actor.id,
			approverName: actor.name,
			approvedAt: new Date()
		})
		.onConflictDoNothing()
		.returning({ id: transferCredit.id })
		.get();
	if (!inserted) error(409, 'This student already has transfer credit for that subject.');
	return { userId: student.id };
}
