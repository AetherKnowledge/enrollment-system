<script lang="ts">
	import { getEnrollmentSectionCapacity } from '#lib/actions/enrollment.remote.js';
	import { enrollStudent } from '#lib/actions/user.remote.js';
	import { getMissingPrerequisites } from '#lib/subject-prerequisites.js';
	import { getErrorMessage } from '#lib/errors.js';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { untrack } from 'svelte';
	import type { PageData } from './[userId]/enroll/$types';

	let { data }: { data: PageData } = $props();
	let section = $state(untrack(() => data.student.section));
	let busy = $state(false);
	let saved = $state(false);
	let message = $state('');
	const request = $derived(data.request);
	const plan = $derived(data.plan);
	const entries = $derived(
		plan?.entries.filter(
			(entry) => entry.yearLevel === request?.yearLevel && entry.semester === request.semester
		) ?? []
	);
	const subjects = $derived(
		plan?.restoredSubjects ?? entries.map((entry) => ({ id: entry.subjectId, units: entry.units }))
	);
	const missing = $derived(
		request && plan
			? getMissingPrerequisites(
					plan.prerequisites.requirements,
					plan.prerequisites.attempts,
					request,
					plan.prerequisites.credits
				).some(({ subjectId }) => subjects.some(({ id }) => id === subjectId))
			: false
	);
	const editReason = $derived(
		!request?.programCode || !plan
			? 'Select a program and review enrollment details.'
			: request.transfer
				? 'Review placement and subjects for the requested program change.'
				: data.gradeConcerns.failedCount || data.gradeConcerns.incompleteCount
					? 'Review the student’s grade concerns.'
					: request.yearLevel > plan.curriculum.yearLevels ||
						  request.semester > plan.curriculum.semesters
						? 'Review placement within the curriculum.'
						: !subjects.length
							? 'Choose subjects for this term.'
							: missing
								? 'Review subjects with unmet prerequisites.'
								: ''
	);
	const capacity = $derived(
		request?.programCode && section.trim() && !editReason
			? getEnrollmentSectionCapacity({
					programCode: request.programCode,
					schoolYearStart: request.schoolYearStart,
					semester: request.semester,
					yearLevel: request.yearLevel,
					section: section.trim()
				})
			: null
	);
	const editHref = $derived(
		`${resolve('/user/students/[userId]/enroll', { userId: data.student.userId })}?${new URLSearchParams(
			{
				requestId: request?.id ?? '',
				edit: '1'
			}
		)}`
	);

	async function confirm(event: SubmitEvent) {
		event.preventDefault();
		if (
			!request?.programCode ||
			!plan ||
			editReason ||
			!section.trim() ||
			capacity?.current?.full ||
			busy ||
			saved
		)
			return;
		busy = true;
		message = '';
		try {
			const result = await enrollStudent({
				requestId: request.id,
				userId: data.student.userId,
				currentEnrollmentId: request.sourceEnrollmentId,
				programCode: request.programCode,
				curriculumId: plan.curriculum.id,
				schoolYearStart: request.schoolYearStart,
				semester: request.semester,
				yearLevel: request.yearLevel,
				section: section.trim(),
				subjects
			});
			saved = true;
			await goto(
				resolve('/user/students/[userId]/enrollments/[enrollmentId]', {
					userId: result.userId,
					enrollmentId: result.enrollmentId
				})
			);
		} catch (cause) {
			if (!saved) void capacity?.refresh().catch(() => {});
			message = saved
				? 'Enrollment saved. Open the student record to continue.'
				: getErrorMessage(cause, 'Could not complete enrollment.');
		} finally {
			busy = false;
		}
	}
</script>

{#if request}
	<section class="portal-panel space-y-5 p-5 sm:p-6" aria-labelledby="request-title">
		<div>
			<h1 id="request-title" class="text-lg font-bold">
				Enrollment request for {data.student.name}
			</h1>
			<p class="mt-1 text-sm text-base-content/65">
				{plan?.program.name ?? request.programCode ?? 'Program selection pending'} · Year {request.yearLevel}
				· Semester {request.semester} · SY {request.schoolYearStart}–{request.schoolYearStart + 1}
			</p>
		</div>
		{#if subjects.length}
			<div>
				<h2 class="text-sm font-semibold">{plan?.curriculum.name} subjects</h2>
				<ul class="mt-2 divide-y divide-base-300 text-sm">
					{#each subjects as subject (subject.id)}
						{@const entry = plan?.entries.find((row) => row.subjectId === subject.id)}
						{@const catalog = plan?.subjects.find((row) => row.id === subject.id)}
						<li class="flex justify-between gap-4 py-2">
							<span>
								{entry?.subjectCode ?? catalog?.code}
								{entry?.subjectName ?? catalog?.name}
							</span>
							<span class="shrink-0">{subject.units} units</span>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
		<form class="space-y-4" onsubmit={confirm}>
			{#if editReason}
				<p class="text-sm text-warning">{editReason}</p>
			{:else}
				<label class="block max-w-xs space-y-2">
					<span class="text-sm font-semibold">Section</span>
					<input
						class="input w-full"
						bind:value={section}
						required
						disabled={busy || saved}
						aria-describedby="request-section-capacity"
					/>
				</label>
				<p id="request-section-capacity" role="status" class="text-sm">
					{#if capacity?.current}
						{capacity.current.occupied} of {capacity.current.limit} seats filled.
						{#if capacity.current.full}
							Section is full. Choose another section.
						{/if}
					{:else if capacity?.error}
						Could not check section capacity.
					{:else if capacity}
						Checking section capacity…
					{/if}
				</p>
				{#if capacity?.current?.full || capacity?.error}
					<button
						type="button"
						class="btn btn-ghost btn-sm"
						onclick={() => capacity?.refresh().catch(() => {})}
					>
						Recheck capacity
					</button>
				{/if}
			{/if}
			{#if message}
				<p role="alert" class="text-sm text-error">{message}</p>
			{/if}
			<div class="flex flex-wrap gap-2">
				{#if !editReason}
					<button
						type="submit"
						class="btn btn-primary"
						disabled={!section.trim() || !!capacity?.current?.full || busy || saved}
					>
						{busy ? 'Enrolling…' : 'Confirm enrollment'}
					</button>
				{/if}
				{#if saved}
					<a
						class="btn btn-outline"
						href={resolve('/user/students/[userId]', { userId: data.student.userId })}
					>
						Open student record
					</a>
				{:else if !busy}
					<a class="btn btn-outline" href={editHref}>Edit enrollment details</a>
				{/if}
			</div>
		</form>
	</section>
{/if}
