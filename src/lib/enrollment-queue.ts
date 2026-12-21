import { z } from 'zod';

const select = (title: string) =>
	z.string().optional().meta({ title, filterControl: 'searchable-select' });
const number = (title: string) =>
	z.number().int().positive().optional().meta({ title, filterControl: 'searchable-select' });

export const enrollmentQueueFilterSchema = z.object({
	programCode: select('Program'),
	curriculumId: select('Curriculum'),
	schoolYearStart: number('School year'),
	yearLevel: number('Year level'),
	semester: number('Semester'),
	section: select('Section')
});

export type EnrollmentQueueRow = {
	id: string;
	userId: string;
	name: string;
	studentId: string;
	email: string;
	programCode: string | null;
	programName: string | null;
	curriculumId: string | null;
	curriculumName: string | null;
	schoolYearStart: number;
	yearLevel: number;
	semester: number;
	section: string | null;
};
