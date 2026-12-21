<script lang="ts">
	import CatalogPage from '#lib/components/Catalog/CatalogPage.svelte';
	import CatalogToolbar from '#lib/components/Catalog/CatalogToolbar.svelte';
	import { enrollmentQueueFilterSchema } from '#lib/enrollment-queue.js';
	import type { getEnrollmentQueuePage } from '#lib/server/enrollment-queue.js';
	import { resolve } from '$app/paths';
	import { ArrowUpRight } from '@lucide/svelte';

	let {
		data,
		kind
	}: {
		data: ReturnType<typeof getEnrollmentQueuePage>;
		kind: 'requests' | 'clearances';
	} = $props();
	const isRequests = $derived(kind === 'requests');
</script>

<CatalogPage
	title={isRequests ? 'Enrollment requests' : 'Clearances'}
	total={data.total}
	itemLabel={isRequests ? 'enrollment requests' : 'clearances'}
>
	{#snippet toolbar()}
		<CatalogToolbar
			search={data.search}
			placeholder="Search by name, student number or email..."
			searchLabel="Search students"
			filterSchema={enrollmentQueueFilterSchema}
			filterOptions={data.options}
			filters={data.filters}
		/>
	{/snippet}
	{#snippet header()}
		<tr
			class="border-b border-base-300 bg-base-200 text-[11px] font-extrabold tracking-wider text-base-content/60 uppercase"
		>
			<th scope="col" class="py-4 pl-5">Student</th>
			<th scope="col">Program</th>
			<th scope="col">Curriculum</th>
			<th scope="col">School year</th>
			<th scope="col">Year level</th>
			<th scope="col">Semester</th>
			<th scope="col">{isRequests ? 'Suggested section' : 'Section'}</th>
			<th scope="col" class="pr-5 text-right">Actions</th>
		</tr>
	{/snippet}
	{#each data.rows as row (row.id)}
		<tr class="border-b border-base-200 transition-colors last:border-0 hover:bg-base-200/80">
			<td class="py-4 pl-5">
				<div class="flex items-center gap-3">
					<span
						class="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 font-bold text-primary"
						aria-hidden="true"
					>
						{row.name.charAt(0)}
					</span>
					<div>
						<p class="font-semibold">{row.name}</p>
						<p class="mt-1 font-mono text-xs text-base-content/60">{row.studentId}</p>
						<p class="mt-1 text-xs text-base-content/60">{row.email}</p>
					</div>
				</div>
			</td>
			<td>
				{#if row.programCode}
					<p class="font-semibold">{row.programCode}</p>
					<p class="text-xs text-base-content/60">{row.programName}</p>
				{:else}
					<span class="text-base-content/60">Selection pending</span>
				{/if}
			</td>
			<td>{row.curriculumName ?? '—'}</td>
			<td class="whitespace-nowrap">{row.schoolYearStart}–{row.schoolYearStart + 1}</td>
			<td>{row.yearLevel}</td>
			<td>{row.semester}</td>
			<td>{row.section ?? 'Unassigned'}</td>
			<td class="pr-5 text-right">
				<a
					class="btn gap-1.5 btn-ghost btn-sm"
					href={isRequests
						? `${resolve('/user/students/[userId]/enroll', { userId: row.userId })}?${new URLSearchParams({ requestId: row.id })}`
						: resolve('/user/students/[userId]/enrollments/[enrollmentId]', {
								userId: row.userId,
								enrollmentId: row.id
							})}
					aria-label={isRequests
						? `Review enrollment request for ${row.name}`
						: `Review clearance for ${row.name}`}
				>
					Review<ArrowUpRight class="size-4" aria-hidden="true" />
				</a>
			</td>
		</tr>
	{/each}
</CatalogPage>
