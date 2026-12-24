import type { LayoutLoad } from './$types';
import { resolve } from '$app/paths';

const routeMeta: Record<string, { pageTitle?: string; pageDescription?: string }> = {
	'/user/clearances': {
		pageTitle: 'CLEARANCES',
		pageDescription: 'Review and verify submitted student clearances.'
	},
	'/user/enrollment-requests': {
		pageTitle: 'ENROLLMENT REQUESTS',
		pageDescription: 'Review requested programs and complete student enrollments.'
	},
	'/user/dashboard': {
		pageTitle: 'DASHBOARD',
		pageDescription: 'View an overview of your enrollment system.'
	},
	'/user/admins': {
		pageTitle: 'ADMINISTRATORS',
		pageDescription: 'Manage administrator accounts and access.'
	},
	'/user/registrars': {
		pageTitle: 'REGISTRARS',
		pageDescription: 'Manage and maintain registrar accounts and access.'
	},
	'/user/students': {
		pageTitle: 'STUDENTS',
		pageDescription: 'Create student accounts and manage enrollment records.'
	},
	'/user/students/import': {
		pageTitle: 'Import students',
		pageDescription:
			'Create student accounts for later enrollment. Setup invitations are emailed automatically.'
	},
	'/user/students/history': {
		pageTitle: 'Enrollment history',
		pageDescription: 'Record prior enrollments, import CSVs, and approve transfer credits.'
	},
	'/user/masterlist': {
		pageTitle: 'STUDENT MASTERLIST',
		pageDescription:
			'View student rosters by school year, semester, program, year level, and section.'
	},
	'/user/students/[userId]/enroll': {
		pageTitle: 'ENROLL STUDENT',
		pageDescription:
			'Choose a program, review enrollment information, and customize subjects and units.'
	},
	'/user/students/[userId]': {
		pageTitle: 'STUDENT DETAILS',
		pageDescription: 'Review student information, account status, and enrollment history.'
	},
	'/user/students/[userId]/enrollments/[enrollmentId]': {
		pageTitle: 'ENROLLMENT DETAILS',
		pageDescription: 'Review enrollment subjects and grades.'
	},
	'/user/students/[userId]/enrollments/[enrollmentId]/edit': {
		pageTitle: 'CORRECT ENROLLMENT',
		pageDescription: 'Review academic details and subjects, then save corrections with a reason.'
	},
	'/user/enrollment': {
		pageTitle: 'ENROLLMENT',
		pageDescription: 'Review your current enrollment, subjects, and grades.'
	},
	'/user/subjects': {
		pageTitle: 'SUBJECTS',
		pageDescription: 'Manage the catalog of subjects offered.'
	},
	'/user/programs': {
		pageTitle: 'PROGRAMS',
		pageDescription: 'Manage degree and program offerings.'
	},
	'/user/curriculum': {
		pageTitle: 'CURRICULUM',
		pageDescription: 'View curriculum subjects, semesters, and unit requirements.'
	},
	'/user/curriculum/new': {
		pageTitle: 'NEW CURRICULUM',
		pageDescription: 'Build a curriculum and arrange its subjects.'
	},
	'/user/curriculum/[curriculumId]/edit': {
		pageTitle: 'EDIT CURRICULUM',
		pageDescription: 'Update the curriculum draft and arrange its subjects.'
	},
	'/user/curriculum/*': {
		pageTitle: 'CURRICULUM DETAILS',
		pageDescription: 'Review curriculum subjects, semesters, and units.'
	},
	'/user/requirements': {
		pageTitle: 'REQUIREMENTS',
		pageDescription: 'Review enrollment information.'
	},
	'/user/notifications': {
		pageTitle: 'NOTIFICATIONS',
		pageDescription: 'Review enrollment news, academic updates, and next steps.'
	},
	'/user/reports': {
		pageTitle: 'REPORTS',
		pageDescription: 'Review academic reports, export CSV files, and print term summaries.'
	},
	'/user/settings/email': {
		pageTitle: 'EMAIL SETTINGS',
		pageDescription: 'Configure the sender and provider for outgoing system emails.'
	},
	'/user/settings/profile': {
		pageTitle: 'MY PROFILE',
		pageDescription: 'View your personal details and account information.'
	},
	'/user/settings/security': {
		pageTitle: 'SECURITY',
		pageDescription: 'Manage your password and two-factor authentication.'
	},
	'/user/settings': {
		pageTitle: 'SETTINGS',
		pageDescription: 'Configure system and user settings.'
	}
};

export const load: LayoutLoad = ({ url, route, params, data }) => {
	const path = url.pathname.replace(/\/$/, '') || '/user/dashboard';
	const meta =
		routeMeta[route.id ?? ''] ??
		routeMeta[path] ??
		(path.startsWith('/user/curriculum/') ? routeMeta['/user/curriculum/*'] : undefined) ??
		{};
	return {
		...data,
		backHref:
			route.id === '/user/students/[userId]/enrollments/[enrollmentId]/edit' &&
			params.userId &&
			params.enrollmentId
				? resolve('/user/students/[userId]/enrollments/[enrollmentId]', {
						userId: params.userId,
						enrollmentId: params.enrollmentId
					})
				: (route.id === '/user/students/[userId]/enrollments/[enrollmentId]' ||
							route.id === '/user/students/[userId]/enroll') &&
					  params.userId
					? resolve('/user/students/[userId]', { userId: params.userId })
					: undefined,
		pageTitle: meta.pageTitle,
		pageDescription: meta.pageDescription
	};
};
