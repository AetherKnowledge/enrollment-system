import z from 'zod';

export const teacherSubjectFilters = z.object({
	curriculumId: z
		.string()
		.trim()
		.min(1)
		.meta({ title: 'Curriculum', filterControl: 'searchable-select' })
});

const positiveInteger = z.number().int().positive();

export const teacherEnrollmentFilters = teacherSubjectFilters.extend({
	programCode: z.string().trim().min(1).meta({ title: 'Program', filterControl: 'select' }),
	yearLevel: positiveInteger.meta({ filterControl: 'select' }),
	schoolYearStart: positiveInteger.meta({ title: 'School year', filterControl: 'select' }),
	semester: positiveInteger.meta({ filterControl: 'select' }),
	section: z.string().trim().min(1).meta({ filterControl: 'searchable-select' })
});

export const teacherStudentFilters = teacherEnrollmentFilters.extend({
	subjectId: z.string().trim().min(1).meta({ title: 'Subject', filterControl: 'searchable-select' })
});

export function teacherSubjectRosterQuery(
	subjectId: string,
	status: string,
	curriculumId?: string
) {
	const parameters = new URLSearchParams({ 'filter.subjectId': subjectId });
	if (status !== 'all') parameters.set('status', status);
	if (curriculumId) parameters.set('filter.curriculumId', curriculumId);
	return parameters.toString();
}

export const teacherGradeStatusOptions = [
	{ value: 'all', label: 'All grades' },
	{ value: 'finalized', label: 'Finalized' },
	{ value: 'not-finalized', label: 'Not finalized' }
];

export function readTeacherGradeStatus(parameters: URLSearchParams) {
	const value = parameters.get('status');
	return value === 'finalized' || value === 'not-finalized' ? value : 'all';
}
