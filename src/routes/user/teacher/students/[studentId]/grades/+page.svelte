<script lang="ts">
	import { updateEnrollmentGrades } from '#lib/actions/grades.remote.js';
	import { showYesNo } from '#lib/components/Popup/Popup.svelte.js';
	import { formatGrade } from '#lib/enrollment-grades.js';
	import { getErrorMessage } from '#lib/errors.js';
	import { beforeNavigate, goto, refreshAll } from '$app/navigation';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let drafts = $state<Record<string, number | null>>({});
	let draftRevision = $state<number | null>(null);
	let busy = $state(false);
	let errorMessage = $state('');
	let savedRevision = $state<number | null>(null);
	let confirmingDiscard = false;
	let allowDiscard = false;
	const enrollmentId = $derived(data.reference.enrollmentId);
	$effect(() => {
		void enrollmentId;
		drafts = {};
		draftRevision = null;
		errorMessage = '';
		savedRevision = null;
	});
	const waitingForRefresh = $derived(
		savedRevision !== null && data.reference.revision < savedRevision
	);
	const changes = $derived(
		data.subjects.flatMap((subject) => {
			const draft = drafts[subject.id];
			return draft !== undefined && draft !== subject.grade
				? [{ id: subject.id, grade: draft, originalGrade: subject.grade }]
				: [];
		})
	);
	beforeNavigate(async ({ cancel, to, willUnload }) => {
		if (allowDiscard || (!busy && (!changes.length || waitingForRefresh))) return;
		cancel();
		if (!to || willUnload || busy || confirmingDiscard) return;
		confirmingDiscard = true;
		try {
			if (!(await showYesNo('Discard unsaved grade changes?'))) return;
			allowDiscard = true;
			await goto(to.url);
		} catch (cause) {
			errorMessage = getErrorMessage(cause, 'Could not open the requested page.');
		} finally {
			allowDiscard = false;
			confirmingDiscard = false;
		}
	});

	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (busy || data.finalizedGrades || !changes.length || waitingForRefresh) return;
		busy = true;
		errorMessage = '';
		try {
			const result = await updateEnrollmentGrades({
				...data.reference,
				revision: draftRevision ?? data.reference.revision,
				grades: changes
			});
			savedRevision = result.revision;
			await refreshAll();
			drafts = {};
			draftRevision = null;
		} catch (cause) {
			errorMessage = waitingForRefresh
				? 'Grades were saved. Reload the page before making another change.'
				: getErrorMessage(cause, 'Could not save grades.');
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head><title>Student grades | BPC Enrollment System</title></svelte:head>

<form
	class="portal-panel w-full overflow-hidden"
	aria-labelledby="student-grades-heading"
	onsubmit={save}
>
	<header
		class="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-5 py-4"
	>
		<div>
			<h2 id="student-grades-heading" class="text-lg font-bold">{data.student.name}</h2>
			<p class="font-mono text-xs text-base-content/60">{data.student.id}</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<span class={data.finalizedGrades ? 'badge badge-success' : 'badge badge-ghost'}>
				{data.finalizedGrades ? 'Finalized' : 'Not finalized'}
			</span>
			{#if !data.finalizedGrades}
				<button
					type="submit"
					class="btn btn-primary btn-sm"
					disabled={busy || !changes.length || waitingForRefresh}
				>
					{busy ? 'Saving…' : 'Save grades'}
				</button>
			{/if}
		</div>
	</header>
	{#if errorMessage}
		<p role="alert" class="px-5 py-3 text-sm text-error">{errorMessage}</p>
	{:else if savedRevision !== null && !busy}
		<p role="status" class="px-5 py-3 text-sm">Grades saved.</p>
	{/if}
	<div class="overflow-x-auto">
		<table class="table w-full">
			<caption class="sr-only">Grades for your assigned subjects</caption>
			<thead class="bg-base-200">
				<tr>
					<th scope="col" class="pl-5">Subject</th>
					<th scope="col">Code</th>
					<th scope="col" class="pr-5 text-right">Grade</th>
				</tr>
			</thead>
			<tbody>
				{#each data.subjects as subject (subject.id)}
					<tr>
						<th scope="row" class="pl-5 font-semibold">{subject.name}</th>
						<td class="font-mono text-xs">{subject.code}</td>
						<td class="pr-5 text-right tabular-nums">
							{#if data.finalizedGrades}
								{formatGrade(subject.grade, 'INC (Incomplete)')}
							{:else}
								<input
									aria-label={`Grade for ${subject.code}`}
									class="input w-28 bg-base-200 input-sm"
									type="number"
									min="1"
									max="5"
									step="any"
									placeholder="No grade"
									disabled={busy || waitingForRefresh}
									value={drafts[subject.id] === undefined ? subject.grade : drafts[subject.id]}
									oninput={(event) => {
										const input = event.currentTarget;
										drafts[subject.id] = input.value === '' ? null : input.valueAsNumber;
										draftRevision = changes.length
											? (draftRevision ?? data.reference.revision)
											: null;
									}}
								/>
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</form>
