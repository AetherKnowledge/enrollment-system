import { Role } from '#lib/Roles.js';
import { validateUser } from '#lib/server/auth.js';
import { db } from '#lib/server/db/index.js';
import { listPendingEnrollmentRequests } from '#lib/server/enrollment.js';
import { getEnrollmentQueuePage } from '#lib/server/enrollment-queue.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, url }) => {
	validateUser(locals, [Role.ADMIN, Role.REGISTRAR]);
	return getEnrollmentQueuePage(
		db,
		listPendingEnrollmentRequests(db).map(({ request, ...row }) => ({
			...row,
			id: request.id,
			userId: request.userId,
			programCode: request.programCode,
			schoolYearStart: request.schoolYearStart,
			semester: request.semester,
			yearLevel: request.yearLevel
		})),
		url,
		true
	);
};
