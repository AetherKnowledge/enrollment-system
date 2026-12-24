import { Role } from '#lib/Roles.js';
import { validateUser } from '#lib/server/auth.js';
import {
	downloadStudentClearanceForm,
	getClearanceTemplateImage
} from '#lib/server/clearance-template.js';
import { db } from '#lib/server/db/index.js';
import { getStudentEnrollment } from '#lib/server/student-enrollment.js';
import { error, isHttpError } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, request }) => {
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR, Role.STUDENT]);
	const url = new URL(request.url);
	const revision = url.searchParams.get('revision');
	try {
		const enrollmentId = url.searchParams.get('enrollmentId');
		if (enrollmentId !== null) {
			validateUser(locals, [Role.STUDENT]);
			const { student, enrollment, user } = getStudentEnrollment(db, locals.user.id, enrollmentId);
			if (
				student.currentEnrollmentId !== enrollment.id ||
				!user.setupComplete ||
				!enrollment.finalizedGrades ||
				['dropped', 'voided'].includes(enrollment.status)
			)
				error(409, 'Clearance requires the current, active enrollment with finalized grades.');
			return await downloadStudentClearanceForm(
				student.studentId,
				enrollment,
				revision,
				request.signal
			);
		}
		return await getClearanceTemplateImage(request.signal, revision);
	} catch (caught) {
		if (isHttpError(caught)) throw caught;
		if (caught instanceof Error && caught.name === 'NoSuchKey')
			error(404, 'Template file is unavailable. Contact an administrator.');
		error(503, 'Could not load the clearance template. Try again shortly.');
	}
};
