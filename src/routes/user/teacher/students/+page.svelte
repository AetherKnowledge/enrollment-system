<script lang="ts">
	import CatalogPage from '#lib/components/Catalog/CatalogPage.svelte';
	import CatalogToolbar from '#lib/components/Catalog/CatalogToolbar.svelte';
	import { resolve } from '$app/paths';
	import { Eye } from '@lucide/svelte';
	import type { PageProps } from './$types';
	import { teacherGradeStatusOptions, teacherStudentFilters } from '../filters.js';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>My students | BPC Enrollment System</title></svelte:head>

<CatalogPage title="My students" total={data.total} itemLabel="students">
	{#snippet toolbar()}
		<CatalogToolbar
			search={data.search}
			status={data.status}
			filters={data.filters}
			filterSchema={teacherStudentFilters}
			filterOptions={data.filterOptions}
			filterLabel="Grade status"
			statusOptions={teacherGradeStatusOptions}
			placeholder="Search by student name or email..."
			searchLabel="Search students"
		/>
	{/snippet}
	{#snippet header()}
		<tr
			class="border-b border-base-300 bg-base-200 text-[11px] font-extrabold tracking-wider text-base-content/60 uppercase"
		>
			<th scope="col" class="py-4 pl-5">Student</th>
			<th scope="col">Program and curriculum</th>
			<th scope="col">Year and semester</th>
			<th scope="col">Section</th>
			<th scope="col">Grade status</th>
			<th scope="col" class="pr-5 text-right">Actions</th>
		</tr>
	{/snippet}
	{#each data.students as student (student.studentId)}
		<tr class="border-b border-base-200 last:border-0 hover:bg-base-200/80">
			<th scope="row" class="py-4 pl-5">
				<span class="font-semibold">{student.name}</span>
				<span class="block text-xs font-normal text-base-content/60">{student.email}</span>
			</th>
			<td>
				<span class="font-semibold">{student.programCode}</span>
				<span class="block text-xs text-base-content/60">{student.curriculumName}</span>
			</td>
			<td>
				Year {student.yearLevel}, semester {student.semester}
				<span class="block text-xs text-base-content/60">
					{student.schoolYearStart}–{student.schoolYearStart + 1}
				</span>
			</td>
			<td>{student.section}</td>
			<td>
				<span class={student.finalizedGrades ? 'badge badge-success' : 'badge badge-ghost'}>
					{student.finalizedGrades ? 'Finalized' : 'Not finalized'}
				</span>
			</td>
			<td class="pr-5 text-right">
				<a
					class="btn btn-outline whitespace-nowrap btn-sm"
					href={resolve('/user/teacher/students/[studentId]/grades', {
						studentId: student.studentId
					})}
					aria-label={`View grades for ${student.name}`}
				>
					<Eye class="size-4" aria-hidden="true" />View grades
				</a>
			</td>
		</tr>
	{/each}
</CatalogPage>
