import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function loadNavigation(base = '') {
	const source = readFileSync(
		new URL('../src/lib/components/Sidebar/navigation.ts', import.meta.url),
		'utf8'
	);
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	});
	const exports = {};
	const dependencies = {
		'$app/paths': { resolve: (route) => base + route },
		'#lib/Roles.js': {
			Role: { ADMIN: 'admin', REGISTRAR: 'registrar', STUDENT: 'student', TEACHER: 'teacher' }
		},
		'@lucide/svelte': {}
	};
	new Function('require', 'exports', outputText)((id) => dependencies[id], exports);
	return exports;
}

const { getSidebarItems, isActiveLink, isActiveItem } = loadNavigation();

for (const [role, expected] of [
	[
		'admin',
		[
			'Dashboard',
			'Enrollment Requests',
			'Clearances',
			'User Management',
			'Masterlist',
			'Subjects',
			'Programs',
			'Curriculum',
			'Notifications',
			'Reports',
			'Settings'
		]
	],
	[
		'registrar',
		[
			'Dashboard',
			'Enrollment Requests',
			'Clearances',
			'Students',
			'Masterlist',
			'Subjects',
			'Programs',
			'Curriculum',
			'Notifications',
			'Reports',
			'Settings'
		]
	],
	['student', ['Dashboard', 'Enrollment', 'Notifications', 'Settings']],
	['teacher', ['Dashboard', 'Students', 'Subjects', 'Notifications', 'Settings']]
]) {
	test(`${role} receives the correct navigation groups and settings links`, () => {
		const items = getSidebarItems(role);
		assert.deepEqual(
			items.map((item) => item.label),
			expected
		);
		if (role === 'teacher') {
			assert.equal(items.find((item) => item.label === 'Students').href, '/user/teacher/students');
			assert.equal(items.find((item) => item.label === 'Subjects').href, '/user/teacher/subjects');
		}
		if (role === 'admin' || role === 'registrar') {
			assert.equal(
				items.find((item) => item.label === 'Enrollment Requests').href,
				'/user/enrollment-requests'
			);
			assert.equal(items.find((item) => item.label === 'Clearances').href, '/user/clearances');
		}
		const users = items.find((item) => item.id === 'users');
		if (role === 'admin') {
			assert.deepEqual(
				users.children.map((item) => item.label),
				['Admins', 'Registrars', 'Teachers', 'Students']
			);
			for (const route of [
				'/user/students/123',
				'/user/registrars',
				'/user/admins',
				'/user/teachers'
			])
				assert.equal(isActiveItem(users, route), true);
			assert.equal(isActiveItem(users, '/user/dashboard'), false);
		} else {
			assert.equal(users, undefined);
		}
		const settings = items.find((item) => item.id === 'settings');
		assert.deepEqual(
			settings.children.map((item) => item.label),
			role === 'admin'
				? ['Email', 'Clearance', 'Storage', 'Profile', 'Security']
				: ['Profile', 'Security']
		);
		assert.equal(isActiveItem(settings, '/user/settings/profile/'), true);
		assert.equal(isActiveItem(settings, '/user/settings/security'), true);
		assert.equal(isActiveItem(settings, '/user/settings/email'), role === 'admin');
		assert.equal(isActiveItem(settings, '/user/settings/storage'), role === 'admin');
		assert.equal(isActiveItem(settings, '/user/settings/clearance'), role === 'admin');
	});
}

test('missing or unknown sessions receive no links', () => {
	for (const role of [undefined, null, '', 'unknown']) {
		assert.deepEqual(getSidebarItems(role), []);
	}
});

test('role changes do not mutate the shared menu', () => {
	getSidebarItems('student');
	getSidebarItems('registrar');
	assert.equal(getSidebarItems('admin').find((item) => item.id === 'settings').children.length, 5);
});

test('active links match route boundaries and trailing slashes', () => {
	assert.equal(isActiveLink('/user/applicants', '/user/applicants/123'), true);
	assert.equal(isActiveLink('/user/applicants/', '/user/applicants/'), true);
	assert.equal(isActiveLink('/user/applicants', '/user/applicants-other'), false);
	assert.equal(isActiveLink('/user/settings/profile', '/user/dashboard'), false);
});

test('resolved links and group highlighting support a deployment base path', () => {
	const navigation = loadNavigation('/portal');
	const settings = navigation.getSidebarItems('admin').find((item) => item.id === 'settings');
	assert.equal(
		settings.children.find((child) => child.label === 'Profile').href,
		'/portal/user/settings/profile'
	);
	assert.equal(navigation.isActiveItem(settings, '/portal/user/settings/email'), true);
});
