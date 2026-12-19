<script lang="ts">
	import CatalogPage from '#lib/components/Catalog/CatalogPage.svelte';
	import CatalogToolbar from '#lib/components/Catalog/CatalogToolbar.svelte';
	import { resolve } from '$app/paths';
	import { BookOpen } from '@lucide/svelte';
	import type { PageProps } from './$types';
	import {
		teacherGradeStatusOptions,
		teacherSubjectFilters,
		teacherSubjectRosterQuery
	} from '../filters.js';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>My subjects | BPC Enrollment System</title></svelte:head>

<CatalogPage title="My subjects" total={data.total} itemLabel="subjects">
	{#snippet toolbar()}
		<CatalogToolbar
			search={data.search}
			status={data.status}
			filters={data.filters}
			filterSchema={teacherSubjectFilters}
			filterOptions={data.filterOptions}
			filterLabel="Grade status"
			statusOptions={teacherGradeStatusOptions}
			placeholder="Search by subject name or code..."
			searchLabel="Search subjects"
		/>
	{/snippet}
	{#snippet header()}
		<tr
			class="border-b border-base-300 bg-base-200 text-[11px] font-extrabold tracking-wider text-base-content/60 uppercase"
		>
			<th scope="col" class="py-4 pl-5">Subject</th>
			<th scope="col">Code</th>
			<th scope="col" class="pr-5 text-right">Current students</th>
		</tr>
	{/snippet}
	{#each data.subjects as subject (subject.id)}
		<tr class="border-b border-base-200 last:border-0 hover:bg-base-200/80">
			<th scope="row" class="py-4 pl-5">
				<span class="flex items-center gap-3">
					<span
						class="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"
					>
						<BookOpen class="size-4" aria-hidden="true" />
					</span>
					{subject.name}
				</span>
			</th>
			<td class="font-mono text-xs">{subject.code}</td>
			<td class="pr-5 text-right tabular-nums">
				<a
					class="link font-semibold text-primary"
					href={`${resolve('/user/teacher/students')}?${teacherSubjectRosterQuery(subject.id, data.status, data.filters.curriculumId)}`}
					aria-label={`View ${subject.studentCount} ${subject.studentCount === 1 ? 'student' : 'students'} in ${subject.name}`}
				>
					{subject.studentCount}
				</a>
			</td>
		</tr>
	{/each}
</CatalogPage>
