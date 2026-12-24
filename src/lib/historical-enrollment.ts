import { z } from 'zod';
import { parseCsvRecords, STUDENT_CSV_COLUMNS, STUDENT_CSV_MAX_BYTES } from './student-csv';
import { studentIdSchema } from './students';

const term = {
	schoolYearStart: z.number().int().min(1900).max(9998),
	semester: z.number().int().min(1).max(99)
};
const code = z.string().trim().min(1).max(100);
const reference = z.string().trim().min(1, 'Enter the official record reference.').max(500);
const historicalSubject = z
	.object({
		code,
		units: z.number().positive(),
		teacherId: z.string().trim().min(1).optional(),
		teacherEmail: z.union([z.email(), z.literal('')]).default(''),
		grade: z.union([z.number().min(1).max(5), z.literal('INC'), z.null()]),
		result: z.enum(['dropped', 'withdrawn']).optional()
	})
	.refine((subject) => !subject.result || subject.grade === null, {
		path: ['grade'],
		message: 'Leave the grade blank for a dropped or withdrawn subject.'
	});

const historicalPlacement = z.object({
	studentNumber: studentIdSchema,
	programCode: code,
	curriculumName: z.string().trim().min(1).max(200),
	...term,
	yearLevel: z.number().int().min(1).max(99),
	section: z.string().trim().min(1).max(100),
	finalizedGrades: z.boolean(),
	clearanceVerified: z.boolean(),
	followUpCompleted: z.boolean(),
	reference
});

export const historicalEnrollmentSchema = historicalPlacement
	.extend({ subjects: z.array(historicalSubject).min(1).max(100) })
	.refine((record) => !record.clearanceVerified || record.finalizedGrades, {
		message: 'Verify historical clearance only for a term with finalized grades.'
	})
	.refine(
		(record) =>
			!record.finalizedGrades ||
			record.subjects.every(({ grade, result }) => grade !== null || result),
		{
			message: 'Enter an official grade or INC for every finalized subject.'
		}
	)
	.refine(
		(record) => record.finalizedGrades || record.subjects.every(({ grade }) => grade !== 'INC'),
		{
			message: 'Use a blank grade for pending results in an active term.'
		}
	)
	.refine(
		(record) =>
			!record.followUpCompleted ||
			(record.clearanceVerified &&
				record.subjects.some(({ grade }) => typeof grade === 'number' && grade > 3)),
		{ message: 'Record follow-up only for a cleared term with a failing grade.' }
	);

export type HistoricalEnrollment = z.infer<typeof historicalEnrollmentSchema>;
export type HistoricalRow = { row: number; record: HistoricalEnrollment };
export type HistoricalIssue = { row: number; message: string; field?: HistoricalCsvColumn };

export const transferCreditSchema = z.object({
	studentNumber: studentIdSchema,
	subjectCode: code,
	...term,
	source: z.string().trim().min(1, 'Enter the source school or institution.').max(200),
	reference
});

export const HISTORICAL_CSV_MAX_ROWS = 500;
export const historicalImportMatchSchema = z.object({
	row: z.number().int().min(2),
	userId: z.string().min(1).nullable(),
	curriculumId: z.string().min(1),
	becomesCurrent: z.boolean()
});
export type HistoricalImportMatch = z.infer<typeof historicalImportMatchSchema>;

const requiredColumns = [
	'student_number',
	'program_code',
	'curriculum_name',
	'school_year_start',
	'semester',
	'year_level',
	'section',
	'finalized_grades',
	'clearance_verified',
	'follow_up_completed',
	'reference',
	'subject_code',
	'units',
	'grade',
	'teacher_email'
] as const;
export const HISTORICAL_CSV_PROFILE_COLUMNS = STUDENT_CSV_COLUMNS.filter(
	([header]) => header !== 'student_number'
);
export const HISTORICAL_CSV_COLUMNS = [
	...requiredColumns,
	'result',
	...HISTORICAL_CSV_PROFILE_COLUMNS.map(([header]) => header)
] as const;
export type HistoricalCsvColumn = (typeof HISTORICAL_CSV_COLUMNS)[number];
export type HistoricalCsvValues = Record<HistoricalCsvColumn, string>;
export type HistoricalCsvDraft = { row: number; values: HistoricalCsvValues };

export function historicalCsvField(path: PropertyKey[]): HistoricalCsvColumn | undefined {
	const field = path.at(-1);
	if (typeof field !== 'string') return;
	const header =
		field === 'code'
			? 'subject_code'
			: field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
	return HISTORICAL_CSV_COLUMNS.find((column) => column === header);
}

export function writeHistoricalCsv(rows: HistoricalCsvValues[]) {
	const cell = (value: string) =>
		/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
	return [
		HISTORICAL_CSV_COLUMNS.join(','),
		...rows.map((values) => HISTORICAL_CSV_COLUMNS.map((column) => cell(values[column])).join(','))
	].join('\r\n');
}
export const HISTORICAL_CSV_TEMPLATE =
	'\uFEFF' +
	HISTORICAL_CSV_COLUMNS.join(',') +
	'\r\n2024-0001,BSIS,2024 Curriculum,2024,2,1,A,yes,yes,no,Official grade sheet 24-015,IS101,3,1.75,,,Ana,Maria,Santos,ana.santos@example.com,2000-01-01,female,09171234567,"Malolos, Bulacan"\r\n' +
	'2024-0001,BSIS,2024 Curriculum,2024,2,1,A,yes,yes,no,Official grade sheet 24-015,GE101,3,,,withdrawn,,,,,,,,\r\n';

const historicalCsvRow = historicalPlacement.extend({ subject: historicalSubject });

function yesNo(value: string) {
	if (value.toLowerCase() === 'yes') return true;
	if (value.toLowerCase() === 'no') return false;
	return value;
}

export function readHistoricalCsvDrafts(csv: string): {
	drafts: HistoricalCsvDraft[];
	issues: HistoricalIssue[];
} {
	if (new TextEncoder().encode(csv).length > STUDENT_CSV_MAX_BYTES)
		return { drafts: [], issues: [{ row: 1, message: 'CSV must be 256 KB or smaller.' }] };
	let records: string[][];
	try {
		records = parseCsvRecords(csv.replace(/^\uFEFF/, ''), HISTORICAL_CSV_MAX_ROWS, 'subject');
	} catch (cause) {
		return { drafts: [], issues: [{ row: 1, message: (cause as Error).message }] };
	}
	const [header, ...data] = records;
	const headers = header?.map((value) => value.trim().toLowerCase()) ?? [];
	if (
		new Set(headers).size !== headers.length ||
		headers.some(
			(column) =>
				!HISTORICAL_CSV_COLUMNS.includes(column as (typeof HISTORICAL_CSV_COLUMNS)[number])
		) ||
		requiredColumns.some((column) => !headers.includes(column))
	)
		return {
			drafts: [],
			issues: [{ row: 1, message: 'CSV columns must match the enrollment template.' }]
		};
	const drafts: HistoricalCsvDraft[] = [];
	const issues: HistoricalIssue[] = [];
	for (const [index, cells] of data.entries()) {
		const row = index + 2;
		if (cells.every((cell) => !cell.trim())) continue;
		if (cells.length > headers.length)
			return {
				drafts: [],
				issues: [
					{
						row,
						message: `Found ${cells.length} values for ${headers.length} columns. Quote fields that contain commas and upload again.`
					}
				]
			};
		if (cells.length !== headers.length) {
			issues.push({ row, message: `Expected ${headers.length} columns; found ${cells.length}.` });
		}
		drafts.push({
			row,
			values: Object.fromEntries(
				HISTORICAL_CSV_COLUMNS.map((column) => [
					column,
					cells[headers.indexOf(column)]?.trim() ?? ''
				])
			) as HistoricalCsvValues
		});
	}
	if (!drafts.length) issues.push({ row: 2, message: 'Add at least one subject row.' });
	return { drafts, issues };
}

export function readHistoricalCsv(csv: string) {
	const { drafts, issues } = readHistoricalCsvDrafts(csv);
	const groups = new Map<string, HistoricalRow>();
	const profiles = new Map<string, Record<string, string>>();
	for (const { row, values } of drafts) {
		const cell = (key: HistoricalCsvColumn) => values[key];
		const grade = cell('grade');
		const parsed = historicalCsvRow.safeParse({
			studentNumber: cell('student_number'),
			programCode: cell('program_code'),
			curriculumName: cell('curriculum_name'),
			schoolYearStart: Number(cell('school_year_start')),
			semester: Number(cell('semester')),
			yearLevel: Number(cell('year_level')),
			section: cell('section'),
			finalizedGrades: yesNo(cell('finalized_grades')),
			clearanceVerified: yesNo(cell('clearance_verified')),
			followUpCompleted: yesNo(cell('follow_up_completed')),
			reference: cell('reference'),
			subject: {
				code: cell('subject_code'),
				units: Number(cell('units')),
				teacherEmail: cell('teacher_email'),
				result: cell('result').toLowerCase() || undefined,
				grade: grade.toUpperCase() === 'INC' ? 'INC' : grade === '' ? null : Number(grade)
			}
		});
		if (!parsed.success) {
			issues.push(
				...parsed.error.issues.map((issue) => ({
					row,
					field: historicalCsvField(issue.path),
					message: issue.message
				}))
			);
			continue;
		}
		const { subject, ...placement } = parsed.data;
		const profile = profiles.get(placement.studentNumber) ?? {};
		for (const [header, field] of HISTORICAL_CSV_PROFILE_COLUMNS) {
			const value = field === 'email' ? cell(header).toLowerCase() : cell(header);
			if (!value) continue;
			if (profile[field] && profile[field] !== value)
				issues.push({
					row,
					field: header,
					message: `Conflicting ${header} for student ${placement.studentNumber}.`
				});
			else profile[field] = value;
		}
		profiles.set(placement.studentNumber, profile);
		const key = JSON.stringify([
			placement.studentNumber,
			placement.schoolYearStart,
			placement.semester
		]);
		const previous = groups.get(key);
		if (!previous) groups.set(key, { row, record: { ...placement, subjects: [subject] } });
		else {
			const { subjects, ...previousPlacement } = previous.record;
			if (JSON.stringify(placement) !== JSON.stringify(previousPlacement))
				issues.push({
					row,
					message: 'This row differs from the other enrollment details for this term.'
				});
			else if (subjects.some((item) => item.code === subject.code))
				issues.push({
					row,
					field: 'subject_code',
					message: `Subject ${subject.code} is repeated in this term.`
				});
			else subjects.push(subject);
		}
	}
	for (const { row, record } of groups.values()) {
		const result = historicalEnrollmentSchema.safeParse(record);
		if (!result.success)
			issues.push(...result.error.issues.map(({ message }) => ({ row, message })));
	}
	return { rows: [...groups.values()], issues, profiles, drafts };
}
