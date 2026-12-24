<script lang="ts">
	import {
		importHistoricalEnrollmentCsv,
		previewHistoricalEnrollmentCsv
	} from '#lib/actions/user.remote.js';
	import { getErrorMessage } from '#lib/errors.js';
	import {
		HISTORICAL_CSV_COLUMNS,
		HISTORICAL_CSV_MAX_ROWS,
		HISTORICAL_CSV_PROFILE_COLUMNS,
		HISTORICAL_CSV_TEMPLATE,
		readHistoricalCsvDrafts,
		writeHistoricalCsv,
		type HistoricalCsvColumn,
		type HistoricalCsvValues,
		type HistoricalIssue
	} from '#lib/historical-enrollment.js';
	import { STUDENT_CSV_MAX_BYTES } from '#lib/student-csv.js';
	import { beforeNavigate } from '$app/navigation';
	import { Download, Plus, Trash2, Upload } from '@lucide/svelte';

	type ImportRow = {
		id: number;
		values: HistoricalCsvValues;
		studentType: 'number' | 'new';
		status: 'draft' | 'imported' | 'unconfirmed';
		issues: HistoricalIssue[];
	};
	const profileColumns = HISTORICAL_CSV_PROFILE_COLUMNS.map(([column]) => column);
	const profileFields = new Set<HistoricalCsvColumn>(profileColumns);
	const enrollmentColumns = HISTORICAL_CSV_COLUMNS.filter((column) => !profileFields.has(column));
	type PreviewRow = Awaited<ReturnType<typeof previewHistoricalEnrollmentCsv>>['rows'][number];
	const labels: Record<HistoricalCsvColumn, string> = {
		student_number: 'Student number',
		program_code: 'Program code',
		curriculum_name: 'Curriculum name',
		school_year_start: 'School year start',
		semester: 'Semester',
		year_level: 'Year level',
		section: 'Section',
		finalized_grades: 'Grades finalized',
		clearance_verified: 'Clearance verified',
		follow_up_completed: 'Follow-up complete',
		reference: 'Official record reference',
		subject_code: 'Subject code',
		units: 'Units',
		grade: 'Grade',
		teacher_email: 'Teacher email',
		result: 'Subject result',
		first_name: 'First name',
		middle_name: 'Middle name',
		last_name: 'Last name',
		email: 'Student email',
		birth_date: 'Birth date',
		sex: 'Sex',
		contact_number: 'Contact number',
		address: 'Address'
	};
	let nextId = 0;
	function newRow(values?: HistoricalCsvValues): ImportRow {
		return {
			id: nextId++,
			studentType:
				values && profileColumns.some((column) => values[column].trim()) ? 'new' : 'number',
			values:
				values ??
				(Object.fromEntries(
					HISTORICAL_CSV_COLUMNS.map((column) => [column, ''])
				) as HistoricalCsvValues),
			status: 'draft',
			issues: []
		};
	}
	let rows = $state<ImportRow[]>([newRow()]);
	let preview = $state<PreviewRow[] | null>(null);
	let busy = $state(false);
	let failure = $state('');
	let message = $state('');
	const drafts = $derived(rows.filter((row) => row.status === 'draft'));
	const pending = $derived(
		drafts.filter((row) =>
			(row.studentType === 'new' ? HISTORICAL_CSV_COLUMNS : enrollmentColumns).some((column) =>
				row.values[column].trim()
			)
		)
	);
	const imported = $derived(rows.filter((row) => row.status === 'imported'));
	const displayedRows = $derived([...rows.filter((row) => row.status !== 'imported'), ...imported]);
	const readyStudents = $derived(
		new Map(preview?.map((entry) => [entry.record.studentNumber, entry]))
	);

	beforeNavigate((navigation) => {
		if (busy || pending.length) {
			if (
				navigation.willUnload ||
				!window.confirm(
					busy
						? 'Import is still running. Leave this page?'
						: 'Discard enrollment rows that have not been imported?'
				)
			)
				navigation.cancel();
		}
	});

	function edit(row?: ImportRow) {
		preview = null;
		failure = '';
		if (row) row.issues = [];
	}

	function encodeRows(targets: ImportRow[]) {
		return writeHistoricalCsv(
			targets.map(({ values, studentType }) => {
				if (studentType === 'new') return values;
				const enrollmentValues = { ...values };
				for (const column of profileColumns) enrollmentValues[column] = '';
				return enrollmentValues;
			})
		);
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
		const start = drafts.indexOf(row);
		if (busy || start < 0) return;
		if (
			start + cells.length > HISTORICAL_CSV_MAX_ROWS ||
			cells.some((values) => column + values.length > HISTORICAL_CSV_COLUMNS.length)
		) {
			failure = 'Pasted cells exceed the grid. Match the column order and row limit.';
			return;
		}
		while (drafts.length < start + cells.length) rows.push(newRow());
		for (const [offset, values] of cells.entries()) {
			const target = drafts[start + offset];
			for (const [index, value] of values.entries()) {
				const field = HISTORICAL_CSV_COLUMNS[column + index];
				target.values[field] = value.trim();
				if (profileFields.has(field) && target.values[field]) target.studentType = 'new';
			}
			target.issues = [];
		}
		edit();
	}

	function applyIssues(issues: HistoricalIssue[], targets: ImportRow[]) {
		const globalIssues: string[] = [];
		for (const issue of issues) {
			const row = targets[issue.row - 2];
			if (row) row.issues.push(issue);
			else globalIssues.push(issue.message);
		}
		failure = globalIssues.join(' ');
	}

	async function review() {
		if (!pending.length || busy) return;
		const targets = [...pending];
		const csv = encodeRows(targets);
		edit();
		if (new TextEncoder().encode(csv).length > STUDENT_CSV_MAX_BYTES) {
			failure = 'Use 256 KB or less per preview. Remove some rows and try again.';
			return;
		}
		busy = true;
		for (const row of targets) row.issues = [];
		try {
			const result = await previewHistoricalEnrollmentCsv({ csv });
			applyIssues(result.issues, targets);
			preview = result.rows;
		} catch (cause) {
			failure = getErrorMessage(cause, 'Could not preview enrollments.');
		} finally {
			busy = false;
		}
	}

	async function upload(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file || busy) return;
		if (file.size > STUDENT_CSV_MAX_BYTES) {
			failure = 'CSV must be 256 KB or smaller.';
			return;
		}
		busy = true;
		try {
			const csv = readHistoricalCsvDrafts(await file.text());
			if (!csv.drafts.length) {
				failure = csv.issues.map((issue) => `Row ${issue.row} · ${issue.message}`).join(' ');
				return;
			}
			if (pending.length + csv.drafts.length > HISTORICAL_CSV_MAX_ROWS) {
				failure = 'Remove or import some pending rows before adding this file.';
				return;
			}
			const blankDrafts = new Set(drafts.filter((row) => !pending.includes(row)));
			rows = rows.filter((row) => !blankDrafts.has(row));
			rows.push(...csv.drafts.map(({ values }) => newRow(values)));
			edit();
		} catch (cause) {
			failure = getErrorMessage(cause, 'Could not read the enrollment CSV.');
			return;
		} finally {
			busy = false;
		}
		await review();
	}

	async function save() {
		if (!preview?.length || busy) return;
		// Import every row for each ready student, including details supplied on another term.
		const targets: ImportRow[] = [];
		const rowNumbers = new Map<number, number>();
		for (const [index, row] of pending.entries()) {
			if (!readyStudents.has(row.values.student_number.trim())) continue;
			rowNumbers.set(index + 2, targets.length + 2);
			targets.push(row);
		}
		const matches = preview.map(({ match }) => ({ ...match, row: rowNumbers.get(match.row)! }));
		const csv = encodeRows(targets);
		busy = true;
		edit();
		message = '';
		try {
			const result = await importHistoricalEnrollmentCsv({ csv, matches });
			if (result.issues.length) {
				applyIssues(result.issues, targets);
				if (!failure) failure = 'Review the highlighted rows and preview the import again.';
				return;
			}
			for (const row of targets) row.status = 'imported';
			message = `Imported ${result.imported} enrollment ${result.imported === 1 ? 'record' : 'records'}.`;
			if (result.createdStudents)
				message += ` Created ${result.createdStudents} student ${result.createdStudents === 1 ? 'account' : 'accounts'}. Setup links can be sent from student profiles.`;
			if (!drafts.length) rows.push(newRow());
		} catch (cause) {
			for (const row of targets) row.status = 'unconfirmed';
			failure = getErrorMessage(
				cause,
				'Import could not be confirmed. Check enrollment history before trying these rows again.'
			);
		} finally {
			busy = false;
		}
	}
</script>

{#snippet cellInput(row: ImportRow, field: HistoricalCsvColumn, index: number)}
	{@const issues = row.issues.filter((issue) => issue.field === field)}
	<input
		id={`history-cell-${row.id}-${field}`}
		class="input w-full min-w-28 border-transparent bg-base-200/40 text-sm input-sm hover:bg-base-200/70 focus:border-primary focus:bg-base-100"
		class:input-error={issues.length > 0}
		aria-label={`Row ${index + 1} ${labels[field]}`}
		aria-invalid={issues.length > 0}
		aria-describedby={issues.length ? `history-error-${row.id}-${field}` : undefined}
		bind:value={row.values[field]}
		disabled={busy || row.status !== 'draft'}
		autocomplete="off"
		oninput={() => edit(row)}
		onpaste={(event) => paste(event, row, HISTORICAL_CSV_COLUMNS.indexOf(field))}
	/>
	{#if issues.length}
		<p
			id={`history-error-${row.id}-${field}`}
			class="max-w-60 px-2 py-1 text-xs whitespace-normal text-error"
		>
			{issues.map((issue) => issue.message).join(' ')}
		</p>
	{/if}
{/snippet}

<div class="min-w-0 space-y-5">
	<section class="portal-panel overflow-hidden" aria-label="Import historical CSV">
		<div class="flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5">
			<label class="flex min-w-0 flex-1 flex-wrap items-center gap-4">
				<span
					class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
				>
					<Upload class="size-5" aria-hidden="true" />
				</span>
				<span class="min-w-0 space-y-2">
					<span class="block text-sm font-bold">Import enrollment CSV</span>
					<input
						type="file"
						accept=".csv,text/csv"
						aria-label="Enrollment CSV file"
						class="file-input w-full max-w-sm bg-base-200/50 file-input-sm"
						disabled={busy}
						onchange={upload}
					/>
				</span>
			</label>
			<a
				class="btn ml-auto gap-2 border-base-300 btn-outline btn-sm"
				href={`data:text/csv;charset=utf-8,${encodeURIComponent(HISTORICAL_CSV_TEMPLATE)}`}
				download="historical-enrollments.csv"
			>
				<Download class="size-4" aria-hidden="true" />Download CSV template
			</a>
		</div>
		<p
			class="border-t border-base-300 bg-base-200/40 px-4 py-3 text-xs leading-relaxed text-base-content/65 sm:px-5"
		>
			Enter one row per subject taken. Repeat the term details and use catalog subject codes. Use <code
			>
				INC
			</code>
			for an incomplete grade. Enter
			<code>dropped</code>
			or
			<code>withdrawn</code>
			under Subject result and leave its grade blank. Choose New student on one row to enter account details.
			Use the same student number on their other rows. Maximum {HISTORICAL_CSV_MAX_ROWS} pending rows
			and 256 KB per preview.
		</p>
	</section>
	{#if failure}
		<p role="alert" class="rounded-lg bg-error/10 p-3 text-sm text-error">{failure}</p>
	{/if}
	{#if busy}
		<p role="status" class="text-sm">Processing enrollment rows…</p>
	{/if}
	{#if message}
		<p role="status" class="text-sm text-success">{message}</p>
	{/if}
	<section class="portal-panel overflow-hidden" aria-labelledby="historical-grid-title">
		<div
			class="flex flex-wrap items-center justify-between gap-4 border-b border-base-300 p-4 sm:p-5"
		>
			<div>
				<h2 id="historical-grid-title" class="text-base font-bold">Enrollment rows</h2>
				<p class="mt-1 text-xs text-base-content/65">
					Type in cells or paste from Excel. Preview changes before importing ready students.
				</p>
			</div>
			<button
				type="button"
				class="btn gap-2 border-base-300 btn-outline btn-sm"
				disabled={busy || drafts.length >= HISTORICAL_CSV_MAX_ROWS}
				onclick={() => rows.push(newRow())}
			>
				<Plus class="size-4" aria-hidden="true" />Add row
			</button>
		</div>
		<div class="@container max-h-[65vh] overflow-auto" aria-busy={busy}>
			<table class="table w-full border-collapse text-sm">
				<caption class="sr-only">Historical enrollment import grid</caption>
				<thead
					class="sticky top-0 z-10 bg-base-200 text-[11px] font-extrabold tracking-wider text-base-content/60 uppercase"
				>
					<tr>
						<th scope="col" class="px-4 py-4 text-center">Row</th>
						<th scope="col" class="min-w-52 py-4">Result</th>
						<th scope="col" class="min-w-40 py-4">Student entry</th>
						{#each enrollmentColumns as column (column)}
							<th
								scope="col"
								class={column.includes('email') || column === 'address'
									? 'min-w-56 py-4'
									: 'min-w-36 py-4'}
							>
								{labels[column]}
							</th>
						{/each}
						<th scope="col"><span class="sr-only">Actions</span></th>
					</tr>
				</thead>
				<tbody>
					{#each displayedRows as row, index (row.id)}
						{@const ready =
							row.status === 'draft' && readyStudents.get(row.values.student_number.trim())}
						{@const blocked =
							!!preview && row.status === 'draft' && pending.includes(row) && !ready}
						<tr
							class={`border-b border-base-200 last:border-0 ${row.status === 'imported' ? 'bg-success/5' : 'hover:bg-base-200/30'}`}
						>
							<th
								scope="row"
								class="bg-base-200/30 px-4 pt-5 text-center align-top font-mono text-xs font-medium"
							>
								{index + 1}
							</th>
							<td class="px-4 py-3 align-top whitespace-normal">
								{#if row.status === 'imported'}
									<span class="badge border-0 bg-success/10 badge-sm text-success">Imported</span>
								{:else if row.status === 'unconfirmed'}
									<span class="badge border-0 bg-warning/10 badge-sm text-warning">
										Review history
									</span>
								{:else if row.issues.length || blocked}
									<span class="badge border-0 bg-error/10 badge-sm text-error">
										Needs correction
									</span>
									{#if !row.issues.length}
										<p class="mt-1 text-xs">Fix the other rows for this student.</p>
									{/if}
								{:else if ready}
									<span class="badge border-0 bg-success/10 badge-sm text-success">Ready</span>
									<p class="mt-1 text-xs">
										{ready.name}{ready.match.userId === null ? ' · New account' : ''}
									</p>
								{:else}
									<span class="badge border-0 bg-base-200 badge-sm text-base-content/65">
										Pending
									</span>
								{/if}
								{#each row.issues.filter((issue) => !issue.field || (row.studentType === 'number' && profileFields.has(issue.field))) as issue}
									<p class="mt-1 text-xs text-error">{issue.message}</p>
								{/each}
							</td>
							<td class="border-r border-base-200 p-2 align-top">
								<select
									class="select w-full bg-base-200/40 select-sm"
									aria-label={`Row ${index + 1} Student entry`}
									aria-controls={row.studentType === 'new'
										? `history-student-details-${row.id}`
										: undefined}
									bind:value={row.studentType}
									disabled={busy || row.status !== 'draft'}
									onchange={() => edit(row)}
								>
									<option value="number">Student number</option>
									<option value="new">New student</option>
								</select>
							</td>
							{#each enrollmentColumns as field (field)}
								<td class="border-r border-base-200 p-2 align-top">
									{@render cellInput(row, field, index)}
								</td>
							{/each}
							<td class="p-2 align-top">
								{#if row.status !== 'imported'}
									<button
										type="button"
										class="btn btn-square btn-ghost text-base-content/40 btn-sm hover:bg-error/10 hover:text-error"
										aria-label={`Remove row ${index + 1}`}
										disabled={busy}
										onclick={() => {
											rows = rows.filter((entry) => entry.id !== row.id);
											edit();
										}}
									>
										<Trash2 class="size-4" aria-hidden="true" />
									</button>
								{/if}
							</td>
						</tr>
						{#if row.studentType === 'new'}
							<tr class="border-b border-base-300 bg-base-200/30">
								<td colspan={enrollmentColumns.length + 4} class="p-0">
									<fieldset
										id={`history-student-details-${row.id}`}
										class="sticky left-0 w-[min(64rem,100cqw)] min-w-0 px-4 pt-2 pb-4"
									>
										<legend class="px-1 text-xs font-bold">
											Row {index + 1} new student details
										</legend>
										<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
											{#each profileColumns as field (field)}
												<div class="min-w-0 space-y-1">
													<label
														for={`history-cell-${row.id}-${field}`}
														class="block text-xs font-medium"
													>
														{labels[field]}
													</label>
													{@render cellInput(row, field, index)}
												</div>
											{/each}
										</div>
									</fieldset>
								</td>
							</tr>
						{/if}
					{/each}
				</tbody>
			</table>
		</div>
		<div
			class="flex flex-wrap items-center justify-between gap-3 border-t border-base-300 bg-base-200/40 px-4 py-4 sm:px-5"
		>
			<p class="text-xs font-medium text-base-content/65">
				{pending.length} pending rows · {imported.length} imported rows
			</p>
			<div class="flex flex-wrap gap-2">
				<button
					type="button"
					class="btn border-base-300 btn-outline btn-sm"
					disabled={busy || !pending.length}
					onclick={review}
				>
					Preview rows
				</button>
				<button
					type="button"
					class="btn gap-2 btn-primary btn-sm"
					disabled={busy || !preview?.length}
					onclick={save}
				>
					<Upload class="size-4" aria-hidden="true" />
					{preview?.length
						? `Import ${preview.length} ready ${preview.length === 1 ? 'enrollment' : 'enrollments'}`
						: 'Import ready enrollments'}
				</button>
			</div>
		</div>
	</section>
</div>
