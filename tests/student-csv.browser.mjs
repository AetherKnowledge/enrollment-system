import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';

test(
	'student import page supports spreadsheet entry, partial CSV imports, correction, and uncertain results',
	{ timeout: 90000 },
	async () => {
		const root = mkdtempSync(path.resolve('.tmp-student-csv-'));
		let server, browser;
		try {
			const source = path
				.resolve('src/routes/user/students/import/+page.svelte')
				.replaceAll('\\', '/');
			const files = {
				'index.html':
					'<html data-theme="light"><main id="app"></main><script type="module" src="/main.js"></script></html>',
				'main.js':
					"import './style.css';import{mount}from'svelte';import App from './App.svelte';mount(App,{target:document.getElementById('app')});",
				'style.css': "@import '../src/routes/layout.css'; @source '../src';",
				'App.svelte': `<script>import Page from '${source}';</script><Page/>`,
				'actions.js': `import { validateStudentCsv } from '#lib/student-csv.js';
					window.imports = [];
					export async function importStudentCsv({ csv }) {
						window.imports.push(csv);
						if (window.failImport) throw Error('Lost response');
						const { rows, issues, drafts } = validateStudentCsv(csv);
						if (window.holdImport) await new Promise(resolve => window.finishImport = resolve);
						return {
							issues,
							repairs: drafts.flatMap(draft => {
								const rowIssues = issues.filter(issue => issue.row === draft.row);
								return rowIssues.length ? [{ ...draft, issues: rowIssues }] : [];
							}),
							results: rows.map(row => ({
								row: row.row, email: row.student.email, status: 'created', studentId: 'MA-001',
								invitationSent: false, message: 'Student created. Use Resend setup link.'
							}))
						};
					}`,
				'paths.js': "export const resolve=(path)=>'/portal'+path;",
				'navigation.js': 'export const beforeNavigate=(callback)=>window.beforeNavigate=callback;'
			};
			for (const [file, text] of Object.entries(files)) writeFileSync(path.join(root, file), text);
			server = await createServer({
				root,
				configFile: false,
				plugins: [tailwindcss(), svelte({ configFile: false, preprocess: vitePreprocess() })],
				resolve: {
					alias: [
						{ find: '#lib/actions/user.remote.js', replacement: path.join(root, 'actions.js') },
						{ find: '$app/navigation', replacement: path.join(root, 'navigation.js') },
						{ find: '$app/paths', replacement: path.join(root, 'paths.js') },
						{ find: '#lib', replacement: path.resolve('src/lib') }
					]
				},
				server: { host: '127.0.0.1', port: 0, fs: { allow: [process.cwd()] } }
			});
			await server.listen();
			browser = await chromium.launch({ channel: 'chrome', headless: true });
			const page = await browser.newPage();
			const errors = [];
			page.on('pageerror', (cause) => errors.push(cause.message));
			await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`, {
				waitUntil: 'networkidle'
			});
			const upload = page.getByLabel('Student CSV file', { exact: true });
			const submit = page.getByRole('button', { name: 'Import students', exact: true });
			const cell = (row, label) => page.getByLabel(`Row ${row} ${label}`, { exact: true });
			await expect(submit).toBeDisabled();
			await cell(1, 'First name').fill('Manual');
			await cell(1, 'Last name').fill('Student');
			await cell(1, 'Email').fill('manual@example.com');
			await cell(1, 'Birth date').fill('2000-01-01');
			await cell(1, 'Sex').fill('female');
			await cell(1, 'Contact number').fill('09171234567');
			await cell(1, 'Address').fill('Bulacan');
			assert.equal(
				await page.evaluate(() => {
					let cancelled = false;
					const confirm = window.confirm;
					window.confirm = () => false;
					window.beforeNavigate({ willUnload: false, cancel: () => (cancelled = true) });
					window.confirm = confirm;
					return cancelled;
				}),
				true
			);
			await submit.click();
			await expect(page.getByRole('status')).toContainText('1 student imported');
			await expect(cell(1, 'Email')).toBeDisabled();
			await expect(submit).toBeDisabled();
			await page.getByRole('button', { name: 'Add row', exact: true }).click();
			await expect(cell(1, 'First name')).toBeEditable();
			await expect(cell(2, 'Email')).toHaveValue('manual@example.com');
			await cell(1, 'First name').evaluate((input) => {
				const clipboardData = new DataTransfer();
				clipboardData.setData(
					'text/plain',
					'Paste\t\tOne\tpaste.one@example.com\t2000-01-01\tfemale\t09171234567\tBulacan\n' +
						'Paste\t\tTwo\tpaste.two@example.com\t2000-01-01\tmale\t09171234567\tManila'
				);
				input.dispatchEvent(
					new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
				);
			});
			await expect(cell(2, 'Email')).toHaveValue('paste.two@example.com');
			await submit.click();
			await expect(page.getByRole('status')).toContainText('2 students imported');
			assert.equal(await page.evaluate(() => window.imports.length), 2);
			await upload.setInputFiles({
				name: 'invalid.csv',
				mimeType: 'text/csv',
				buffer: Buffer.from('first_name\nAna')
			});
			await expect(page.getByRole('alert')).toContainText('Missing required column');
			assert.equal(await page.evaluate(() => window.imports.length), 2);
			const csv =
				'first_name,last_name,email,birth_date,sex,contact_number,address\nAna,Santos,ana@example.com,2000-01-01,female,09171234567,"Malolos, Bulacan"\nBen,Santos,bad-email,2000-01-01,male,09171234567,Bulacan';
			const file = { name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) };
			await page.evaluate(() => (window.holdImport = true));
			await upload.setInputFiles(file);
			await expect(upload).toBeDisabled();
			await expect(submit).toBeDisabled();
			await page.waitForFunction(() => typeof window.finishImport === 'function');
			await page.evaluate(() => window.finishImport());
			await expect(page.getByRole('status')).toContainText('1 row needs correction');
			await expect(cell(1, 'Email')).toHaveValue('bad-email');
			await expect(cell(1, 'Email')).toBeEditable();
			await expect(cell(1, 'Email')).toHaveAttribute('aria-invalid', 'true');
			await expect(cell(5, 'Email')).toHaveValue('ana@example.com');
			await expect(cell(5, 'Email')).toBeDisabled();
			await expect(page.getByRole('table')).toContainText('Resend setup link');
			await page.evaluate(() => (window.holdImport = false));
			await cell(1, 'Email').fill('fixed@example.com');
			await submit.click();
			await expect(page.getByRole('status')).toContainText(
				'1 student imported. 0 rows need correction.'
			);
			await expect(cell(5, 'Email')).toBeDisabled();
			assert.equal(await page.evaluate(() => window.imports.length), 4);
			await page.evaluate(() => (window.failImport = true));
			await upload.setInputFiles(file);
			await expect(page.getByRole('alert')).toContainText(
				'some students may already have been created'
			);
			await expect(cell(1, 'Email')).toHaveValue('ana@example.com');
			await expect(cell(1, 'Email')).toBeDisabled();
			await expect(cell(2, 'Email')).toHaveValue('bad-email');
			await expect(cell(2, 'Email')).toBeDisabled();
			await expect(submit).toBeDisabled();
			assert.equal(await page.evaluate(() => window.imports.length), 5);
			await page.setViewportSize({ width: 390, height: 844 });
			assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
			assert.deepEqual(errors, []);
		} finally {
			await browser?.close();
			await server?.close();
			assert.equal(path.dirname(root), process.cwd());
			rmSync(root, { recursive: true, force: true });
		}
	}
);
