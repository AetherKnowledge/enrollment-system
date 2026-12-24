import {
	STUDENT_CSV_MAX_BYTES,
	validateStudentCsv,
	type StudentCsvIssue,
	type StudentCsvRow
} from '#lib/student-csv.js';
import {
	HISTORICAL_CSV_MAX_ROWS,
	historicalEnrollmentSchema,
	historicalImportMatchSchema,
	transferCreditSchema
} from '#lib/historical-enrollment.js';
import {
	findHistoricalStudent,
	importHistoricalCsv,
	previewHistoricalCsv,
	recordHistoricalEnrollment,
	recordTransferCredit,
	searchHistoricalStudentsByNumber
} from '#lib/server/historical-enrollment.js';
import { Role, roleLabels, type ManagedStaffRole } from '#lib/Roles.js';
import { formatPersonName, personNameSchema } from '#lib/person-name.js';
import {
	canDeleteStudentAccount,
	createStudentSchema,
	studentIdSchema,
	updateStudentSchema
} from '#lib/students.js';
import {
	curriculumSubject,
	enrollment,
	enrollmentRequest,
	enrollmentSubject,
	studentData,
	studentSequence,
	session,
	transferCredit,
	user,
	verification
} from '#lib/schema.js';
import { auth, validateUser } from '#lib/server/auth.js';
import { accountSetupEmailDelivery } from '#lib/server/email/account-setup.js';
import { enrollStudentSchema, getEnrollmentPlan } from '#lib/server/enrollment.js';
import { sendEmail } from '#lib/server/email/index.js';
import { createEnrollmentConfirmationEmail } from '#lib/server/email/templates.js';
import { recordNotification } from '#lib/server/notifications.js';
import { command, getRequestEvent } from '$app/server';
import { ORIGIN } from '$app/env/private';
import { resolve } from '$app/paths';
import { error, isHttpError } from '@sveltejs/kit';
import { and, eq, like, ne, sql } from 'drizzle-orm';
import { isAPIError } from 'better-auth/api';
import { z } from 'zod';
import { db, type Transaction } from '../server/db';

export const deleteStudent = command(z.object({ userId: z.string().min(1) }), ({ userId }) => {
	const { locals } = getRequestEvent();
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	try {
		return db.transaction(
			(tx) => {
				const target = tx
					.select({
						setupComplete: user.setupComplete,
						studentId: studentData.studentId,
						currentEnrollmentId: studentData.currentEnrollmentId
					})
					.from(user)
					.leftJoin(studentData, eq(studentData.userId, user.id))
					.where(and(eq(user.id, userId), eq(user.role, Role.STUDENT)))
					.get();
				if (!target) error(404, 'Student not found.');
				const hasEnrollment = !!(
					target.studentId &&
					tx
						.select({ id: enrollment.id })
						.from(enrollment)
						.where(eq(enrollment.studentId, target.studentId))
						.get()
				);
				const hasTransferCredit = !!tx
					.select({ id: transferCredit.id })
					.from(transferCredit)
					.where(eq(transferCredit.studentUserId, userId))
					.get();
				if (
					!canDeleteStudentAccount({ ...target, hasEnrollment: hasEnrollment || hasTransferCredit })
				)
					error(
						409,
						'Only students with incomplete account setup and no academic records can be deleted.'
					);

				// Keep eligibility checks and deletion atomic against enrollment or setup completion.
				tx.delete(studentData).where(eq(studentData.userId, userId)).run();
				tx.delete(verification)
					.where(
						and(eq(verification.value, userId), like(verification.identifier, 'reset-password:%'))
					)
					.run();
				// Auth accounts, sessions, two-factor data and addressed notifications cascade with the user.
				tx.delete(user).where(eq(user.id, userId)).run();
				return { success: true };
			},
			{ behavior: 'immediate' }
		);
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		console.error('Student deletion failed:', cause);
		error(500, 'Failed to delete student. Please try again.');
	}
});

function deleteStaffAccount(userId: string, role: ManagedStaffRole) {
	const label = roleLabels[role];
	const { locals } = getRequestEvent();
	validateUser(locals, [Role.ADMIN]);
	if (role === Role.ADMIN && userId === locals.user.id)
		error(403, 'You cannot delete your own account.');
	try {
		return db.transaction(
			(tx) => {
				const target = tx
					.select({ id: user.id })
					.from(user)
					.where(and(eq(user.id, userId), eq(user.role, role)))
					.get();
				if (!target) error(404, `${label} account not found.`);
				if (role === Role.TEACHER) {
					const hasCurriculumSubjects = tx
						.select({ id: curriculumSubject.id })
						.from(curriculumSubject)
						.where(eq(curriculumSubject.teacherId, userId))
						.get();
					const hasEnrollmentSubjects = tx
						.select({ id: enrollmentSubject.id })
						.from(enrollmentSubject)
						.where(eq(enrollmentSubject.teacherId, userId))
						.get();
					if (hasCurriculumSubjects || hasEnrollmentSubjects)
						error(
							409,
							'This teacher is assigned to subjects and cannot be deleted. Disable the account to remove access.'
						);
				}

				tx.delete(verification)
					.where(
						and(eq(verification.value, userId), like(verification.identifier, 'reset-password:%'))
					)
					.run();
				// Auth data cascades; academic records and student notifications keep nullable author links.
				tx.delete(user).where(eq(user.id, userId)).run();
				return { success: true };
			},
			{ behavior: 'immediate' }
		);
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		console.error(`${label} deletion failed:`, cause);
		error(500, `Failed to delete ${label.toLowerCase()}. Please try again.`);
	}
}

export const deleteRegistrar = command(z.object({ userId: z.string().min(1) }), ({ userId }) =>
	deleteStaffAccount(userId, Role.REGISTRAR)
);
export const deleteAdmin = command(z.object({ userId: z.string().min(1) }), ({ userId }) =>
	deleteStaffAccount(userId, Role.ADMIN)
);
export const deleteTeacher = command(z.object({ userId: z.string().min(1) }), ({ userId }) =>
	deleteStaffAccount(userId, Role.TEACHER)
);

async function setStaffDisabled(userId: string, disabled: boolean, role: ManagedStaffRole) {
	const label = roleLabels[role];
	const { locals, request } = getRequestEvent();
	validateUser(locals, [Role.ADMIN]);
	if (role === Role.ADMIN && disabled && userId === locals.user.id)
		error(403, 'You cannot disable your own account.');
	const target = db
		.select({ id: user.id })
		.from(user)
		.where(and(eq(user.id, userId), eq(user.role, role)))
		.get();
	if (!target) error(404, `${label} account not found.`);
	try {
		if (disabled) {
			await auth.api.banUser({
				body: { userId, banReason: `${label} account disabled by an administrator.` },
				headers: request.headers
			});
		} else {
			await auth.api.unbanUser({ body: { userId }, headers: request.headers });
		}
		return { success: true };
	} catch (cause) {
		if (isAPIError(cause) && (cause.statusCode === 401 || cause.statusCode === 403))
			error(
				cause.statusCode,
				`You do not have permission to change ${label.toLowerCase()} access.`
			);
		if (isAPIError(cause) && cause.statusCode === 404) error(404, `${label} account not found.`);
		console.error(`${label} access update failed:`, cause);
		error(500, `Failed to update ${label.toLowerCase()} access. Please try again.`);
	}
}

const staffAccessSchema = z.object({ userId: z.string().min(1), disabled: z.boolean() });
export const setRegistrarDisabled = command(staffAccessSchema, ({ userId, disabled }) =>
	setStaffDisabled(userId, disabled, Role.REGISTRAR)
);
export const setAdminDisabled = command(staffAccessSchema, ({ userId, disabled }) =>
	setStaffDisabled(userId, disabled, Role.ADMIN)
);
export const setTeacherDisabled = command(staffAccessSchema, ({ userId, disabled }) =>
	setStaffDisabled(userId, disabled, Role.TEACHER)
);

export const revokeAccountSessions = command(
	z.object({ userId: z.string().min(1) }),
	async ({ userId }) => {
		const { locals } = getRequestEvent();
		validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
		const canRevokeStaff = locals.user.role === Role.ADMIN;
		try {
			return db.transaction(
				(tx) => {
					const target = tx.select({ role: user.role }).from(user).where(eq(user.id, userId)).get();
					if (!target || !Object.values(Role).includes(target.role))
						error(404, 'Account not found.');
					if (target.role !== Role.STUDENT && !canRevokeStaff)
						error(403, 'Only administrators can revoke staff sessions.');
					tx.delete(session).where(eq(session.userId, userId)).run();
					return { success: true };
				},
				{ behavior: 'immediate' }
			);
		} catch (cause) {
			if (isHttpError(cause)) throw cause;
			console.error('Account session revocation failed:', cause);
			error(500, 'Failed to revoke sessions. Please try again.');
		}
	}
);

async function sendPasswordResetLink(email: string, headers: Headers) {
	const delivery = { sent: false };
	try {
		await accountSetupEmailDelivery.run(delivery, () =>
			auth.api.requestPasswordReset({
				body: {
					email,
					redirectTo: '/first-login'
				},
				headers: headers
			})
		);
	} catch (err) {
		console.error('Account setup email failed:', err);
		error(502, 'Failed to send account setup email. Please try again.');
	}
	if (!delivery.sent) error(502, 'Failed to send account setup email. Please try again.');
}

export const resendMagicLink = command(
	z.object({
		email: z.email()
	}),
	async ({ email }) => {
		const { locals, request } = getRequestEvent();
		validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);

		if (!email) {
			error(400, 'Email is required.');
		}

		const target = db
			.select({ role: user.role })
			.from(user)
			.where(sql`lower(${user.email}) = ${email.toLowerCase()}`)
			.get();
		if (target?.role === Role.ADMIN && locals.user.role !== Role.ADMIN)
			error(403, 'Only administrators can resend administrator setup links.');
		if (target?.role === Role.TEACHER && locals.user.role !== Role.ADMIN)
			error(403, 'Only administrators can resend teacher setup links.');
		await sendPasswordResetLink(email, request.headers);

		return {
			success: true
		};
	}
);

const createUserSchema = personNameSchema.extend({
	email: z.email('Please enter a valid email address').trim().toLowerCase()
});
type CreateUserSchema = z.infer<typeof createUserSchema>;

export type CreateUserResult = {
	success: boolean;
	invitationSent: boolean;
	userId: string;
	email: string;
};

function rejectExistingEmail(email: string, excludeUserId?: string) {
	const existing = db
		.select({ role: user.role })
		.from(user)
		.where(
			and(
				sql`lower(${user.email}) = ${email}`,
				excludeUserId ? ne(user.id, excludeUserId) : undefined
			)
		)
		.get();
	if (!existing) return;
	const message =
		existing.role === Role.STUDENT
			? 'A student account already exists with this email.'
			: existing.role === Role.REGISTRAR
				? 'A registrar account already exists with this email.'
				: existing.role === Role.ADMIN
					? 'An administrator account already exists with this email.'
					: existing.role === Role.TEACHER
						? 'A teacher account already exists with this email.'
						: 'An account already exists with this email.';
	error(409, message);
}

// Auth is asynchronous; callers handle database writes and invitations separately.
async function createUser(data: CreateUserSchema, role: Role, headers: Headers) {
	rejectExistingEmail(data.email);
	try {
		const result = await auth.api.createUser({
			body: {
				name: formatPersonName(data),
				email: data.email,
				data: {
					firstName: data.firstName,
					middleName: data.middleName,
					lastName: data.lastName
				},
				role: role === Role.STUDENT ? undefined : role
			},
			headers
		});
		return result.user;
	} catch (cause) {
		// A competing request may have registered the email after the first check.
		rejectExistingEmail(data.email);
		console.error('Account creation failed:', cause);
		error(500, 'Failed to create account. Please try again.');
	}
}

async function createStaffAccount(
	data: CreateUserSchema,
	role: ManagedStaffRole
): Promise<CreateUserResult> {
	const { locals, request } = getRequestEvent();
	validateUser(locals, [Role.ADMIN]);

	const createdUser = await createUser(data, role, request.headers);
	let invitationSent = true;
	try {
		await sendPasswordResetLink(createdUser.email, request.headers);
	} catch {
		invitationSent = false;
	}

	return {
		success: true,
		invitationSent,
		userId: createdUser.id,
		email: createdUser.email
	};
}

export const createRegistrar = command(createUserSchema, (data) =>
	createStaffAccount(data, Role.REGISTRAR)
);
export const createAdmin = command(createUserSchema, (data) =>
	createStaffAccount(data, Role.ADMIN)
);
export const createTeacher = command(createUserSchema, (data) =>
	createStaffAccount(data, Role.TEACHER)
);

function reserveStudentNumber(tx: Transaction, studentId: string) {
	const generatedId = /^MA-(\d{4})(0[1-9]|1[0-2])-(\d{6})$/.exec(studentId);
	if (!generatedId) return;
	const lastNumber = Number(generatedId[3]);
	tx.insert(studentSequence)
		.values({ year: Number(generatedId[1]), month: Number(generatedId[2]), lastNumber })
		.onConflictDoUpdate({
			target: [studentSequence.year, studentSequence.month],
			set: { lastNumber: sql`max(${studentSequence.lastNumber}, ${lastNumber})` }
		})
		.run();
}

function nextStudentNumber(tx: Transaction) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: 'Asia/Manila',
		year: 'numeric',
		month: '2-digit'
	}).formatToParts(new Date());
	const year = Number(parts.find((part) => part.type === 'year')!.value);
	const month = Number(parts.find((part) => part.type === 'month')!.value);
	const sequence = tx
		.insert(studentSequence)
		.values({ year, month, lastNumber: 1 })
		.onConflictDoUpdate({
			target: [studentSequence.year, studentSequence.month],
			set: { lastNumber: sql`${studentSequence.lastNumber} + 1` },
			setWhere: sql`${studentSequence.lastNumber} < 999999`
		})
		.returning({ lastNumber: studentSequence.lastNumber })
		.get();
	if (!sequence) error(409, 'Monthly student number limit reached.');
	return `MA-${year}${String(month).padStart(2, '0')}-${String(sequence.lastNumber).padStart(6, '0')}`;
}

function insertStudentProfile(
	tx: Transaction,
	data: z.infer<typeof createStudentSchema>,
	id: string,
	userId: string
) {
	tx.insert(studentData)
		.values({
			studentId: id,
			userId,
			address: data.address,
			contactNumber: data.contactNumber,
			birthDate: data.birthDate,
			sex: data.sex
		})
		.run();
}

async function createStudentAccount(
	data: z.infer<typeof createStudentSchema>,
	headers: Headers,
	legacy?: { studentNumber: string; record?: (tx: Transaction, userId: string) => void }
) {
	const createdUser = await createUser(data, Role.STUDENT, headers);
	let studentId: string;
	try {
		studentId = db.transaction(
			(tx) => {
				const id = legacy?.studentNumber ?? nextStudentNumber(tx);
				if (
					legacy &&
					tx
						.select({ id: studentData.studentId })
						.from(studentData)
						.where(eq(studentData.studentId, id))
						.get()
				)
					error(409, 'A student already has this student number.');
				insertStudentProfile(tx, data, id, createdUser.id);
				if (legacy) {
					reserveStudentNumber(tx, id);
					legacy.record?.(tx, createdUser.id);
				}
				return id;
			},
			{ behavior: 'immediate' }
		);
	} catch (cause) {
		try {
			db.delete(user).where(eq(user.id, createdUser.id)).run();
		} catch (cleanupError) {
			console.error('Student account cleanup failed:', cleanupError);
			error(500, 'Student creation failed. Contact an administrator before trying again.');
		}
		if (isHttpError(cause)) throw cause;
		console.error('Student creation failed:', cause);
		error(500, 'Failed to create student. Please try again.');
	}
	// The student exists even if email delivery fails; staff can resend the setup link.
	let invitationSent = true;
	try {
		await sendPasswordResetLink(createdUser.email, headers);
	} catch {
		invitationSent = false;
	}
	return {
		success: true,
		userId: createdUser.id,
		email: createdUser.email,
		studentId,
		invitationSent
	};
}

export const createStudent = command(createStudentSchema, async (data) => {
	const { locals, request } = getRequestEvent();
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	return createStudentAccount(data, request.headers);
});

export const searchHistoricalStudents = command(studentIdSchema, (studentNumber) => {
	const { locals } = getRequestEvent();
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	return searchHistoricalStudentsByNumber(db, studentNumber);
});

const historicalAccount = z.discriminatedUnion('mode', [
	z.object({ mode: z.literal('existing'), userId: z.string().min(1) }),
	z.object({ mode: z.literal('create'), student: createStudentSchema })
]);

export const saveHistoricalEnrollment = command(
	z.object({ record: historicalEnrollmentSchema, account: historicalAccount }),
	async ({ record, account }) => {
		const { locals, request } = getRequestEvent();
		validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
		const actor = locals.user;
		if (account.mode === 'existing') {
			return db.transaction((tx) => recordHistoricalEnrollment(tx, record, actor, account.userId), {
				behavior: 'immediate'
			});
		}
		if (findHistoricalStudent(db, record.studentNumber))
			error(409, 'A student already has this student number.');
		return createStudentAccount(account.student, request.headers, {
			studentNumber: record.studentNumber,
			record: (tx, userId) => recordHistoricalEnrollment(tx, record, actor, userId)
		});
	}
);

export const approveTransferCredit = command(
	transferCreditSchema.extend({ userId: z.string().min(1) }),
	({ userId, ...input }) => {
		const { locals } = getRequestEvent();
		validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
		return db.transaction((tx) => recordTransferCredit(tx, input, locals.user, userId), {
			behavior: 'immediate'
		});
	}
);

const studentCsvInput = z.object({ csv: z.string().max(STUDENT_CSV_MAX_BYTES) }).strict();

export const previewHistoricalEnrollmentCsv = command(studentCsvInput, ({ csv }) => {
	const { locals } = getRequestEvent();
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	return previewHistoricalCsv(db, csv);
});

export const importHistoricalEnrollmentCsv = command(
	studentCsvInput.extend({
		matches: z.array(historicalImportMatchSchema).max(HISTORICAL_CSV_MAX_ROWS)
	}),
	({ csv, matches }) => {
		const { locals } = getRequestEvent();
		validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
		return importHistoricalCsv(db, csv, matches, locals.user, (tx, number, details) => {
			// Create an unconfigured student in the same transaction as the imported records.
			const id = crypto.randomUUID();
			tx.insert(user)
				.values({
					id,
					name: formatPersonName(details),
					firstName: details.firstName,
					middleName: details.middleName,
					lastName: details.lastName,
					email: details.email,
					role: Role.STUDENT
				})
				.run();
			insertStudentProfile(tx, details, number, id);
			reserveStudentNumber(tx, number);
			return id;
		});
	}
);
function checkStudentBatch(preview: { rows: StudentCsvRow[]; issues: StudentCsvIssue[] }) {
	const emails = new Set<string>();
	for (const row of preview.rows) {
		if (emails.has(row.student.email)) {
			preview.issues.push({
				row: row.row,
				field: 'email',
				message: 'Duplicate email in this batch.'
			});
			continue;
		}
		emails.add(row.student.email);
		if (
			row.studentNumber &&
			db
				.select({ id: studentData.studentId })
				.from(studentData)
				.where(eq(studentData.studentId, row.studentNumber))
				.get()
		) {
			preview.issues.push({
				row: row.row,
				field: 'studentNumber',
				message: 'A student already has this student number.'
			});
		}
		try {
			rejectExistingEmail(row.student.email);
		} catch (cause) {
			if (isHttpError(cause) && cause.status === 409)
				preview.issues.push({ row: row.row, field: 'email', message: cause.body.message });
			else throw cause;
		}
	}
	return preview;
}
function checkedStudentCsv(csv: string) {
	const parsed = validateStudentCsv(csv);
	const { rows, issues } = checkStudentBatch(parsed);
	const issuesByRow = new Map<number, StudentCsvIssue[]>();
	for (const issue of issues) {
		const rowIssues = issuesByRow.get(issue.row) ?? [];
		rowIssues.push(issue);
		issuesByRow.set(issue.row, rowIssues);
	}
	return {
		rows: rows.filter(({ row }) => !issuesByRow.has(row)),
		issues,
		repairs: parsed.drafts.flatMap((draft) => {
			const issues = issuesByRow.get(draft.row);
			return issues ? [{ ...draft, issues }] : [];
		})
	};
}
export const previewStudentCsv = command(studentCsvInput, ({ csv }) => {
	validateUser(getRequestEvent().locals, [Role.ADMIN, Role.REGISTRAR]);
	return checkedStudentCsv(csv);
});
async function createStudentBatch(preview: ReturnType<typeof checkStudentBatch>, headers: Headers) {
	const results: {
		row: number;
		email: string;
		status: 'created' | 'failed';
		studentId?: string;
		invitationSent?: boolean;
		message: string;
	}[] = [];
	if (preview.issues.length) return { issues: preview.issues, results };
	// Reserve supplied numbers before assigning any generated numbers in the batch.
	const ordered = [...preview.rows].sort(
		(a, b) => Number(!!b.studentNumber) - Number(!!a.studentNumber)
	);
	for (const row of ordered) {
		try {
			const created = await createStudentAccount(
				row.student,
				headers,
				row.studentNumber ? { studentNumber: row.studentNumber } : undefined
			);
			results.push({
				row: row.row,
				email: row.student.email,
				status: 'created',
				studentId: created.studentId,
				invitationSent: created.invitationSent,
				message: created.invitationSent
					? 'Student created; setup invitation sent.'
					: 'Student created; setup invitation could not be sent. Use Resend setup link.'
			});
		} catch (cause) {
			const known = isHttpError(cause) && cause.status >= 400 && cause.status < 500;
			results.push({
				row: row.row,
				email: row.student.email,
				status: 'failed',
				message: known
					? cause.body.message
					: 'Could not confirm student creation. Refresh the student list before retrying this row.'
			});
			if (!known) break;
		}
	}
	const processed = new Set(results.map((result) => result.row));
	for (const row of preview.rows)
		if (!processed.has(row.row))
			results.push({
				row: row.row,
				email: row.student.email,
				status: 'failed',
				message:
					'Not attempted because an earlier row failed. Resolve that failure before retrying this row.'
			});
	return { issues: [] as StudentCsvIssue[], results: results.sort((a, b) => a.row - b.row) };
}

export const importStudentCsv = command(studentCsvInput, async ({ csv }) => {
	const { locals, request } = getRequestEvent();
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	const { rows, issues, repairs } = checkedStudentCsv(csv);
	const { results } = await createStudentBatch({ rows, issues: [] }, request.headers);
	return { issues, repairs, results };
});

// Both staff editors use the same account and email-change safeguards.
function saveAccountInformation(
	tx: Transaction,
	userId: string,
	originalEmail: string,
	data: CreateUserSchema
) {
	rejectExistingEmail(data.email, userId);
	const emailChanged = originalEmail.toLowerCase() !== data.email;
	tx.update(user)
		.set({
			name: formatPersonName(data),
			firstName: data.firstName,
			middleName: data.middleName,
			lastName: data.lastName,
			email: data.email,
			...(emailChanged ? { emailVerified: false } : {})
		})
		.where(eq(user.id, userId))
		.run();
	if (emailChanged) {
		// Auth has no cookie cache or secondary store. Invalidate sessions and setup/reset links.
		tx.delete(session).where(eq(session.userId, userId)).run();
		tx.delete(verification)
			.where(and(eq(verification.value, userId), like(verification.identifier, 'reset-password:%')))
			.run();
	}
	return { success: true, userId, emailChanged };
}

const updateStaffSchema = createUserSchema.extend({
	userId: z.string().min(1),
	original: z.object({
		name: z.string(),
		firstName: z.string(),
		middleName: z.string(),
		lastName: z.string(),
		email: z.string()
	})
});

function updateStaffAccount(data: z.infer<typeof updateStaffSchema>, role: ManagedStaffRole) {
	const label = roleLabels[role];
	const { locals } = getRequestEvent();
	validateUser(locals, [Role.ADMIN]);
	try {
		return db.transaction(
			(tx) => {
				const current = tx
					.select({
						name: user.name,
						firstName: user.firstName,
						middleName: user.middleName,
						lastName: user.lastName,
						email: user.email
					})
					.from(user)
					.where(and(eq(user.id, data.userId), eq(user.role, role)))
					.get();
				if (!current) error(404, `${label} not found.`);
				if (
					Object.keys(current).some((field) => {
						const key = field as keyof typeof current;
						return current[key] !== data.original[key];
					})
				)
					error(409, `${label} information changed. Reload the list before saving again.`);
				return saveAccountInformation(tx, data.userId, current.email, data);
			},
			{ behavior: 'immediate' }
		);
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		console.error(`${label} information update failed:`, cause);
		error(500, `Failed to update ${label.toLowerCase()} information. Please try again.`);
	}
}

export const updateRegistrar = command(updateStaffSchema, (data) =>
	updateStaffAccount(data, Role.REGISTRAR)
);
export const updateAdmin = command(updateStaffSchema, (data) =>
	updateStaffAccount(data, Role.ADMIN)
);
export const updateTeacher = command(updateStaffSchema, (data) =>
	updateStaffAccount(data, Role.TEACHER)
);

export const updateStudent = command(updateStudentSchema, (data) => {
	const { locals } = getRequestEvent();
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	try {
		return db.transaction(
			(tx) => {
				const current = tx
					.select({
						studentId: studentData.studentId,
						name: user.name,
						firstName: user.firstName,
						middleName: user.middleName,
						lastName: user.lastName,
						email: user.email,
						address: studentData.address,
						contactNumber: studentData.contactNumber,
						birthDate: studentData.birthDate,
						sex: studentData.sex
					})
					.from(user)
					.innerJoin(studentData, eq(studentData.userId, user.id))
					.where(and(eq(user.id, data.userId), eq(user.role, Role.STUDENT)))
					.get();
				if (!current) error(404, 'Student not found.');
				if (
					(data.studentId !== undefined && data.original.studentId !== current.studentId) ||
					Object.entries(data.original).some(
						([field, value]) => current[field as keyof typeof current] !== value
					)
				)
					error(409, 'Student information changed. Reload the record before saving again.');
				const studentId = data.studentId ?? current.studentId;
				if (studentId !== current.studentId) {
					if (
						tx
							.select({ id: studentData.studentId })
							.from(studentData)
							.where(eq(studentData.studentId, studentId))
							.get()
					)
						error(409, 'A student already has this student ID.');
					// Check both sides of the renamed relationship together at commit.
					tx.run(sql`PRAGMA defer_foreign_keys = ON`);
					tx.update(enrollment)
						.set({ studentId })
						.where(eq(enrollment.studentId, current.studentId))
						.run();
					reserveStudentNumber(tx, studentId);
				}
				// These fields span auth and academic tables: commit them together.
				const result = saveAccountInformation(tx, data.userId, current.email, data);
				tx.update(studentData)
					.set({
						studentId,
						address: data.address,
						contactNumber: data.contactNumber,
						birthDate: data.birthDate,
						sex: data.sex
					})
					.where(eq(studentData.userId, data.userId))
					.run();
				return result;
			},
			{ behavior: 'immediate' }
		);
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		console.error('Student information update failed:', cause);
		error(500, 'Failed to update student information. Please try again.');
	}
});

export const enrollStudent = command(enrollStudentSchema, async (data) => {
	const { locals } = getRequestEvent();
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	try {
		const { recipient, message, ...result } = db.transaction(
			(tx) => {
				const plan = getEnrollmentPlan(tx, data);
				const result = tx
					.insert(enrollment)
					.values({
						studentId: plan.student.studentId,
						curriculumId: plan.curriculum.id,
						section: data.section,
						schoolYearStart: data.schoolYearStart,
						semester: data.semester,
						yearLevel: data.yearLevel,
						status: 'enrolled',
						enrolledAt: new Date()
					})
					.returning({ id: enrollment.id })
					.get();
				if (!result) error(500, 'Failed to create enrollment.');
				tx.insert(enrollmentSubject)
					.values(
						plan.subjects.map((entry) => ({
							...entry,
							enrollmentId: result.id,
							addedBy: locals.user.id
						}))
					)
					.run();
				tx.update(studentData)
					.set({ currentEnrollmentId: result.id })
					.where(eq(studentData.studentId, plan.student.studentId))
					.run();
				tx.update(enrollmentRequest)
					.set({ status: 'enrolled', resultEnrollmentId: result.id })
					.where(
						and(
							eq(enrollmentRequest.userId, plan.user.id),
							eq(enrollmentRequest.status, 'pending'),
							sql`${enrollmentRequest.sourceEnrollmentId} is ${data.currentEnrollmentId}`
						)
					)
					.run();
				const message = createEnrollmentConfirmationEmail({
					name: plan.user.name,
					schoolYearStart: data.schoolYearStart,
					semester: data.semester,
					programCode: data.programCode,
					yearLevel: data.yearLevel,
					section: data.section,
					url: new URL(resolve('/user/enrollment'), ORIGIN).href
				});
				recordNotification(tx, {
					...message.notification,
					recipientId: plan.user.id,
					actorId: locals.user.id,
					enrollmentId: result.id
				});
				return {
					recipient: plan.user,
					message,
					success: true,
					userId: plan.user.id,
					studentId: plan.student.studentId,
					enrollmentId: result.id
				};
			},
			{ behavior: 'immediate' }
		);
		// Email delivery happens only after enrollment, subjects and the current link commit.
		let notificationSent = false;
		try {
			notificationSent = await sendEmail(
				recipient.email,
				message.subject,
				message.text,
				message.html
			);
		} catch (cause) {
			console.error('Enrollment confirmation email failed:', cause);
		}
		return { ...result, notificationSent };
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		console.error('Enrollment failed:', cause);
		error(500, 'Failed to enroll student. Please try again.');
	}
});
