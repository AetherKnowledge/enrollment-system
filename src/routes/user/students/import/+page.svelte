<script lang="ts">
	import { importStudentCsv } from '#lib/actions/user.remote.js';
	import {
		STUDENT_CSV_COLUMNS,
		STUDENT_CSV_MAX_BYTES,
		STUDENT_CSV_MAX_ROWS,
		STUDENT_CSV_TEMPLATE,
		validateStudentCsv,
		type StudentCsvDraft,
		type StudentCsvField,
		type StudentCsvIssue
	} from '#lib/student-csv.js';
	import { beforeNavigate } from '$app/navigation';
	import { Download, Plus, Trash2, Upload } from '@lucide/svelte';

	type ImportRow = {
		id: number;
		values: StudentCsvDraft['values'];
		issues: StudentCsvIssue[];
		status: 'draft' | 'created' | 'unconfirmed';
		message: string;
	};
	const labels: Record<StudentCsvField, string> = {
		firstName: 'First name',
		middleName: 'Middle name',
		lastName: 'Last name',
		email: 'Email',
		birthDate: 'Birth date',
		sex: 'Sex',
		contactNumber: 'Contact number',
		address: 'Address',
		studentNumber: 'Original student number'
	};
	let nextId = 0;
	function newRow(values?: StudentCsvDraft['values']): ImportRow {
		return {
			id: nextId++,
			values: values ?? {
				firstName: '',
				middleName: '',
				lastName: '',
				email: '',
				birthDate: '',
				sex: '',
				contactNumber: '',
				address: '',
				studentNumber: ''
			},
			issues: [],
			status: 'draft',
			message: ''
		};
	}
	let rows = $state<ImportRow[]>([newRow()]);
	let busy = $state(false);
	let error = $state('');
	let notice = $state('');
	const drafts = $derived(rows.filter((row) => row.status === 'draft'));
	const pending = $derived(
		drafts.filter((row) => Object.values(row.values).some((value) => value.trim()))
	);
	const created = $derived(rows.filter((row) => row.status === 'created').length);
	const displayedRows = $derived([
		...rows.filter((row) => row.status !== 'created'),
		...rows.filter((row) => row.status === 'created')
	]);

	beforeNavigate((navigation) => {
		if (busy || pending.length) {
			if (
				navigation.willUnload ||
				!window.confirm(
					busy
						? 'Import is still running. Leave this page?'
						: 'Discard students that have not been imported?'
				)
			)
				navigation.cancel();
		}
	});

	function addRow() {
		if (busy || drafts.length >= STUDENT_CSV_MAX_ROWS) return;
		rows.push(newRow());
	}
	function paste(event: ClipboardEvent, row: ImportRow, column: number) {
		const text = event.clipboardData?.getData('text/plain');
		if (!text || (!text.includes('\t') && !text.includes('\n'))) return;
		event.preventDefault();
		const cells = text
			.replace(/\r\n?/g, '\n')
			.replace(/\n$/, '')
			.split('\n')
			.map((line) => line.split('\t'));
		const start = drafts.findIndex((draft) => draft.id === row.id);
		if (start < 0 || busy) return;
		if (
			start + cells.length > STUDENT_CSV_MAX_ROWS ||
			cells.some((values) => column + values.length > STUDENT_CSV_COLUMNS.length)
		) {
			error = 'Pasted cells exceed the table. Use at most 100 rows and match the column order.';
			return;
		}
		while (drafts.length < start + cells.length) rows.push(newRow());
		const targets = drafts;
		for (const [offset, values] of cells.entries()) {
			const target = targets[start + offset];
			for (const [index, value] of values.entries())
				target.values[STUDENT_CSV_COLUMNS[column + index][1]] = value.trim();
			target.issues = [];
		}
		error = '';
	}
	async function importRows(csv: string, targets: { row: number; target: ImportRow }[]) {
		busy = true;
		error = '';
		notice = '';
		try {
			const outcome = await importStudentCsv({ csv });
			for (const { row, target } of targets) {
				target.issues = outcome.issues.filter((issue) => issue.row === row);
				const result = outcome.results.find((result) => result.row === row);
				if (result) {
					target.status = result.status === 'created' ? 'created' : 'unconfirmed';
					target.message = result.message;
				}
			}
			const count = outcome.results.filter((result) => result.status === 'created').length;
			notice = `${count} ${count === 1 ? 'student' : 'students'} imported. ${outcome.repairs.length} ${outcome.repairs.length === 1 ? 'row needs' : 'rows need'} correction.`;
			if (!targets.length) error = outcome.issues.map((issue) => issue.message).join(' ');
		} catch {
			for (const { target } of targets) {
				target.status = 'unconfirmed';
				target.message = 'Check the student list before retrying this student.';
			}
			error =
				'Import could not be confirmed. Check the student list before retrying; some students may already have been created.';
		} finally {
			busy = false;
		}
	}
	async function submit() {
		if (busy || !pending.length) return;
		const targets = pending.map((target, index) => ({ row: index + 2, target }));
		const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
		const csv = [
			STUDENT_CSV_COLUMNS.map(([header]) => header).join(','),
			...targets.map(({ target }) =>
				STUDENT_CSV_COLUMNS.map(([, field]) => quote(target.values[field])).join(',')
			)
		].join('\r\n');
		if (new TextEncoder().encode(csv).length > STUDENT_CSV_MAX_BYTES) {
			error = 'Import must be 256 KB or smaller. Remove some rows and try again.';
			return;
		}
		await importRows(csv, targets);
	}
	async function upload(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file || busy) return;
		error = '';
		if (!file.name.toLowerCase().endsWith('.csv') || file.size > STUDENT_CSV_MAX_BYTES) {
			error = 'Choose a .csv file of 256 KB or smaller.';
			return;
		}
		busy = true;
		let csv: string;
		try {
			csv = await file.text();
		} catch {
			error = 'Could not read this CSV. Choose the file again.';
			busy = false;
			return;
		}
		const parsed = validateStudentCsv(csv);
		busy = false;
		if (!parsed.drafts.length) {
			error = parsed.issues.map((issue) => issue.message).join(' ');
			return;
		}
		if (pending.length + parsed.drafts.length > STUDENT_CSV_MAX_ROWS) {
			error =
				'Use at most 100 pending students. Import or remove existing rows before uploading this file.';
			return;
		}
		rows = rows.filter((row) => row.status !== 'draft' || pending.includes(row));
		const start = rows.length;
		rows.push(...parsed.drafts.map((draft) => newRow(draft.values)));
		const targets = parsed.drafts.map((draft, index) => ({
			row: draft.row,
			target: rows[start + index]
		}));
		await importRows(csv, targets);
	}
</script>

<svelte:head><title>Import students</title></svelte:head>

<div class="min-w-0 space-y-5">
	<section class="portal-panel overflow-hidden" aria-label="Import CSV">
		<div class="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
			<label class="flex min-w-0 flex-1 flex-wrap items-center gap-4">
				<span
					class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
				>
					<Upload class="size-5" aria-hidden="true" />
				</span>
				<span class="min-w-0 space-y-2">
					<span class="block text-sm font-bold">Import CSV</span>
					<input
						type="file"
						accept=".csv,text/csv"
						aria-label="Student CSV file"
						class="file-input w-full max-w-sm bg-base-200/50 file-input-sm"
						disabled={busy}
						onchange={upload}
					/>
				</span>
			</label>
			<a
				class="btn ml-auto gap-2 border-base-300 btn-outline btn-sm"
				href={`data:text/csv;charset=utf-8,${encodeURIComponent(STUDENT_CSV_TEMPLATE)}`}
				download="students-template.csv"
			>
				<Download class="size-4" aria-hidden="true" />Download CSV template
			</a>
		</div>
		<p
			class="border-t border-base-300 bg-base-200/40 px-4 py-3 text-xs leading-relaxed text-base-content/60 sm:px-5"
		>
			Selecting a CSV creates student accounts for valid rows. Students choose a program after
			account setup. Enter original student numbers for returning students, or leave them blank to
			generate numbers. Correct rejected rows below. Maximum 100 students and 256 KB per import.
		</p>
	</section>
	{#if error}
		<p role="alert" class="rounded-lg bg-error/10 p-3 text-sm text-error">{error}</p>
	{/if}
	{#if busy}
		<p role="status" class="text-sm">
			Importing students and sending invitations. Keep this page open.
		</p>
	{:else if notice}
		<p role="status" class="text-sm">{notice}</p>
	{/if}
	<section class="portal-panel overflow-hidden" aria-labelledby="student-import-heading">
		<div
			class="flex flex-wrap items-center justify-between gap-4 border-b border-base-300 p-4 sm:p-5"
		>
			<div>
				<h2 id="student-import-heading" class="text-base font-bold">Student details</h2>
				<p class="mt-1 text-xs leading-relaxed text-base-content/55">
					Type in cells or paste rows from Excel. Birth date uses YYYY-MM-DD, age 17+. Contact
					number requires 11 digits.
				</p>
			</div>
			<button
				class="btn gap-2 border-base-300 btn-outline btn-sm"
				disabled={busy || drafts.length >= STUDENT_CSV_MAX_ROWS}
				onclick={addRow}
			>
				<Plus class="size-4" aria-hidden="true" />Add row
			</button>
		</div>
		<div class="max-h-[65vh] overflow-auto" aria-busy={busy}>
			<table class="table w-full border-collapse text-sm">
				<caption class="sr-only">Student import table</caption>
				<thead
					class="sticky top-0 z-10 bg-base-200 text-[11px] font-extrabold tracking-wider text-base-content/60 uppercase"
				>
					<tr>
						<th scope="col" class="px-4 py-4 text-center">Row</th>
						{#each STUDENT_CSV_COLUMNS as [, field]}
							<th
								scope="col"
								class={field === 'email' || field === 'address' ? 'min-w-56 py-4' : 'min-w-40 py-4'}
							>
								{labels[field]}{field === 'middleName' || field === 'studentNumber'
									? ' (optional)'
									: ''}
							</th>
						{/each}
						<th scope="col" class="min-w-56 py-4">Result</th>
						<th scope="col"><span class="sr-only">Actions</span></th>
					</tr>
				</thead>
				<tbody>
					{#each displayedRows as row, index (row.id)}
						<tr
							class={`border-b border-base-200 transition-colors last:border-b-0 ${row.status === 'created' ? 'bg-success/5' : 'hover:bg-base-200/30'}`}
						>
							<th
								scope="row"
								class="bg-base-200/30 px-4 pt-5 text-center align-top font-mono text-xs font-medium text-base-content/45"
							>
								{index + 1}
							</th>
							{#each STUDENT_CSV_COLUMNS as [, field], column}
								{@const issues = row.issues.filter((issue) => issue.field === field)}
								<td class="border-r border-base-200 p-2 align-top">
									<input
										class="input w-full min-w-32 border-transparent bg-base-200/40 text-sm input-sm hover:bg-base-200/70 focus:border-primary focus:bg-base-100"
										class:input-error={issues.length > 0}
										aria-label={`Row ${index + 1} ${labels[field]}`}
										aria-invalid={issues.length > 0}
										aria-describedby={issues.length ? `error-${row.id}-${field}` : undefined}
										bind:value={row.values[field]}
										disabled={busy || row.status !== 'draft'}
										autocomplete="off"
										placeholder={field === 'birthDate'
											? 'YYYY-MM-DD'
											: field === 'sex'
												? 'female / male'
												: undefined}
										inputmode={field === 'email'
											? 'email'
											: field === 'contactNumber'
												? 'tel'
												: 'text'}
										list={field === 'sex' ? 'student-import-sex' : undefined}
										onpaste={(event) => paste(event, row, column)}
									/>
									{#if issues.length}
										<p
											id={`error-${row.id}-${field}`}
											class="max-w-60 px-2 py-1 text-xs whitespace-normal text-error"
										>
											{issues.map((issue) => issue.message).join(' ')}
										</p>
									{/if}
								</td>
							{/each}
							<td class="px-4 py-3 align-top whitespace-normal">
								{#if row.status === 'created'}
									<span
										class="inline-flex rounded-full bg-success/10 px-2.5 py-1 text-xs font-semibold text-success"
									>
										Imported
									</span>
								{:else if row.status === 'unconfirmed'}
									<span
										class="inline-flex rounded-full bg-warning/10 px-2.5 py-1 text-xs font-semibold text-warning"
									>
										Review student list
									</span>
								{:else if row.issues.length}
									<span
										class="inline-flex rounded-full bg-error/10 px-2.5 py-1 text-xs font-semibold text-error"
									>
										Needs correction
									</span>
								{:else}
									<span
										class="inline-flex rounded-full bg-base-200 px-2.5 py-1 text-xs font-medium text-base-content/60"
									>
										Pending
									</span>
								{/if}
								{#if row.message}
									<p class="mt-2 text-xs leading-relaxed text-base-content/65">{row.message}</p>
								{/if}
								{#each row.issues.filter((issue) => !issue.field) as issue}
									<p class="text-xs text-error">{issue.message}</p>
								{/each}
							</td>
							<td class="p-2 align-top">
								<button
									class="btn btn-square btn-ghost text-base-content/40 btn-sm hover:bg-error/10 hover:text-error"
									aria-label={`Remove row ${index + 1}`}
									disabled={busy}
									onclick={() => (rows = rows.filter((entry) => entry.id !== row.id))}
								>
									<Trash2 class="size-4" aria-hidden="true" />
								</button>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<datalist id="student-import-sex">
			<option value="female"></option>
			<option value="male"></option>
		</datalist>
		<div
			class="flex flex-wrap items-center justify-between gap-3 border-t border-base-300 bg-base-200/40 px-4 py-4 sm:px-5"
		>
			<p class="text-xs font-medium text-base-content/55">
				<span class="font-bold text-base-content/80 tabular-nums">{pending.length}</span>
				pending
				<span class="px-2 text-base-content/25" aria-hidden="true">/</span>
				<span class="font-bold text-base-content/80 tabular-nums">{created}</span>
				imported
			</p>
			<button
				class="btn gap-2 btn-primary btn-sm"
				disabled={busy || !pending.length}
				onclick={submit}
			>
				<Upload class="size-4" aria-hidden="true" />Import students
			</button>
		</div>
	</section>
</div>
