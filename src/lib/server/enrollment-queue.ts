import { error, redirect } from '@sveltejs/kit';
import { curriculum, curriculumSubject, enrollment, program } from '#lib/schema.js';
import type { db } from '#lib/server/db/index.js';
import { MAX_ITEMS_PER_PAGE } from '#lib/components/Table/TableValues.js';
import {
	filterFields,
	parseFieldFilter,
	readFilterValues,
	type FilterOptions
} from '#lib/components/Filter/fields.js';
import {
	enrollmentQueueFilterSchema as schema,
	type EnrollmentQueueRow
} from '#lib/enrollment-queue.js';

const sectionValue = (section: string | null) =>
	section === null ? 'unassigned' : `section:${section.trim()}`;
const fields = filterFields(schema);

export function getEnrollmentQueuePage(
	database: typeof db,
	rows: EnrollmentQueueRow[],
	url: URL,
	allowUnassignedSection = false
) {
	const search = url.searchParams.get('q')?.trim() ?? '';
	const matchingText = search.toLowerCase();
	const filters = readFilterValues(schema, url.searchParams);
	const selections = fields.flatMap((field) => {
		const filter = parseFieldFilter(schema, field, filters);
		if (!filter.success) error(400, filter.error);
		return filter.values;
	});
	const options: FilterOptions = {};
	const values = Object.fromEntries(fields.map(({ key }) => [key, new Map<string, string>()]));
	for (const { code, name } of database
		.select({ code: program.code, name: program.name })
		.from(program)
		.all())
		values.programCode.set(code, `${code} — ${name}`);
	for (const { id, programCode, name } of database
		.select({ id: curriculum.id, programCode: curriculum.programCode, name: curriculum.name })
		.from(curriculum)
		.all())
		values.curriculumId.set(id, `${programCode} — ${name}`);
	for (const section of ['A', 'B', 'C', 'D']) values.section.set(sectionValue(section), section);
	if (allowUnassignedSection) values.section.set(sectionValue(null), 'Unassigned');

	function addTerm({
		schoolYearStart,
		yearLevel,
		semester,
		section
	}: Pick<EnrollmentQueueRow, 'schoolYearStart' | 'yearLevel' | 'semester' | 'section'>) {
		values.schoolYearStart.set(
			String(schoolYearStart),
			`${schoolYearStart}–${schoolYearStart + 1}`
		);
		values.yearLevel.set(String(yearLevel), `Year ${yearLevel}`);
		values.semester.set(String(semester), `Semester ${semester}`);
		if (section?.trim()) values.section.set(sectionValue(section), section.trim());
	}
	const recordedTerms = database
		.selectDistinct({
			schoolYearStart: enrollment.schoolYearStart,
			yearLevel: enrollment.yearLevel,
			semester: enrollment.semester,
			section: enrollment.section
		})
		.from(enrollment)
		.all();
	for (const term of recordedTerms) addTerm(term);
	for (const { yearLevel, semester } of database
		.selectDistinct({
			yearLevel: curriculumSubject.yearLevel,
			semester: curriculumSubject.semester
		})
		.from(curriculumSubject)
		.all()) {
		values.yearLevel.set(String(yearLevel), `Year ${yearLevel}`);
		values.semester.set(String(semester), `Semester ${semester}`);
	}
	for (const row of rows) addTerm(row);

	const filtered = rows.filter((row) => {
		const actual = { ...row, section: sectionValue(row.section) };
		return (
			(!matchingText ||
				[row.name, row.studentId, row.email].some((value) =>
					value.toLowerCase().includes(matchingText)
				)) &&
			selections.every(({ key, value }) => actual[key as keyof typeof actual] === value)
		);
	});
	for (const [key, choices] of Object.entries(values)) {
		options[key] = Array.from(choices, ([value, label]) => ({ value, label })).sort((a, b) =>
			a.label.localeCompare(b.label, undefined, { numeric: true })
		);
	}

	const total = filtered.length;
	const requestedPage = Number(url.searchParams.get('page'));
	const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
	const lastPage = Math.max(1, Math.ceil(total / MAX_ITEMS_PER_PAGE));
	if (page > lastPage) {
		const destination = new URL(url);
		destination.searchParams.set('page', String(lastPage));
		redirect(302, destination.pathname + destination.search);
	}
	const offset = (page - 1) * MAX_ITEMS_PER_PAGE;
	return {
		rows: filtered.slice(offset, offset + MAX_ITEMS_PER_PAGE),
		total,
		search,
		filters,
		options
	};
}
