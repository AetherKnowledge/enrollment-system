import { error, isHttpError } from '@sveltejs/kit';

// The account tests transpile application modules with a fixture-specific database.
export function loadHistoricalModule(id, load, modules) {
	if (id !== '#lib/historical-enrollment.js' && id !== '#lib/server/historical-enrollment.js')
		return undefined;
	const { studentCsv, schema } = modules();
	const input = load('src/lib/historical-enrollment.ts', {
		'./student-csv': studentCsv,
		'./students': load('src/lib/students.ts', {
			'./person-name': load('src/lib/person-name.ts'),
			'./student-demographics': load('src/lib/student-demographics.ts')
		})
	});
	if (id === '#lib/historical-enrollment.js') return input;
	return load('src/lib/server/historical-enrollment.ts', {
		'#lib/historical-enrollment.js': input,
		'#lib/schema.js': schema,
		'#lib/Roles.js': load('src/lib/Roles.ts'),
		'#lib/person-name.js': load('src/lib/person-name.ts'),
		'#lib/students.js': load('src/lib/students.ts', {
			'./person-name': load('src/lib/person-name.ts'),
			'./student-demographics': load('src/lib/student-demographics.ts')
		}),
		'#lib/subject-prerequisites.js': load('src/lib/subject-prerequisites.ts', {
			'#lib/enrollment-grades.js': load('src/lib/enrollment-grades.ts')
		}),
		'@sveltejs/kit': { error, isHttpError }
	});
}
