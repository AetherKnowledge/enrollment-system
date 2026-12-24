import { Role } from '#lib/Roles.js';
import {
	curriculum,
	enrollmentSubject,
	enrollmentAudit,
	enrollmentDropDetails,
	user
} from '#lib/schema.js';
import {
	canCorrectEnrollment,
	canVoidEnrollment,
	canReopenEnrollment,
	type EnrollmentSnapshot
} from '#lib/server/enrollment-corrections.js';
import { validateUser } from '#lib/server/auth.js';
import { db } from '#lib/server/db/index.js';
import {
	canDropEnrollment,
	canFinalizeEnrollmentGrades,
	getEnrollmentGradeLockReason,
	getStudentEnrollment
} from '#lib/server/student-enrollment.js';
import { error } from '@sveltejs/kit';
import { asc, desc, eq, getTableColumns } from 'drizzle-orm';
import type { PageServerLoad } from './$types';
import { getSubmission, submissionInfo } from '#lib/server/clearance-workflow.js';
import { getClearancePolicy } from '#lib/server/clearance-settings.js';

export const load: PageServerLoad = async ({ locals, params }) => {
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	const record = getStudentEnrollment(db, params.userId, params.enrollmentId);
	const selectedCurriculum = await db.query.curriculum.findFirst({
		where: eq(curriculum.id, record.enrollment.curriculumId),
		with: { program: true }
	});
	if (!selectedCurriculum) error(404, 'Curriculum not found.');
	const subjects = db
		.select({ ...getTableColumns(enrollmentSubject), teacherName: user.name })
		.from(enrollmentSubject)
		.leftJoin(user, eq(user.id, enrollmentSubject.teacherId))
		.where(eq(enrollmentSubject.enrollmentId, record.enrollment.id))
		.orderBy(asc(enrollmentSubject.subjectCode), asc(enrollmentSubject.id))
		.all();
	const isCurrent = record.student.currentEnrollmentId === record.enrollment.id;
	const gradeLockReason = getEnrollmentGradeLockReason(record);
	return {
		automatedClearanceVerificationEnabled:
			getClearancePolicy(db).automatedClearanceVerificationEnabled,
		clearance: submissionInfo(getSubmission(db, record.enrollment.id)),
		canCorrect: canCorrectEnrollment(locals.user.role, record),
		canVoid: canVoidEnrollment(locals.user.role, record),
		canReopen: canReopenEnrollment(locals.user.role, record),
		audit: db
			.select()
			.from(enrollmentAudit)
			.where(eq(enrollmentAudit.enrollmentId, record.enrollment.id))
			.orderBy(desc(enrollmentAudit.createdAt), desc(enrollmentAudit.id))
			.all()
			.map((entry) => ({
				...entry,
				before: entry.action === 'imported' ? null : (entry.before as EnrollmentSnapshot),
				after: entry.after as EnrollmentSnapshot
			})),
		canDrop: canDropEnrollment(locals.user.role, record),
		dropDetails:
			record.enrollment.status === 'dropped'
				? (db
						.select({ reason: enrollmentDropDetails.reason, notes: enrollmentDropDetails.notes })
						.from(enrollmentDropDetails)
						.where(eq(enrollmentDropDetails.enrollmentId, record.enrollment.id))
						.get() ?? null)
				: null,
		student: { ...record.user, studentId: record.student.studentId },
		enrollment: { ...record.enrollment, curriculum: selectedCurriculum, subjects },
		isCurrent,
		gradeLockReason,
		canFinalize: canFinalizeEnrollmentGrades(locals.user.role, record)
	};
};
