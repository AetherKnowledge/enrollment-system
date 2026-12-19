<script lang="ts">
	import { resolve } from '$app/paths';
	import { ArrowRight, BookOpen, ClipboardCheck, ClipboardList, Users } from '@lucide/svelte';
	import type { TeacherDashboardData } from '#lib/server/teacher-dashboard.js';

	let { data, name }: { data: TeacherDashboardData; name: string } = $props();
	const number = new Intl.NumberFormat('en-PH');
	const summary = $derived([
		{
			label: 'Current students',
			value: data.students,
			icon: Users,
			color: 'bg-primary/10 text-primary'
		},
		{
			label: 'Current subjects',
			value: data.subjects,
			icon: BookOpen,
			color: 'bg-info/10 text-info'
		},
		{
			label: 'Missing grades',
			value: data.missingGrades,
			icon: ClipboardList,
			color: 'bg-warning/15 text-warning-content'
		},
		{
			label: 'Students awaiting finalization',
			value: data.awaitingFinalization,
			icon: ClipboardCheck,
			color: 'bg-success/15 text-success-content',
			detail: 'All your grades entered'
		}
	]);
</script>

<div class="w-full space-y-6">
	<header class="portal-page-header overflow-hidden">
		<div class="h-1 bg-primary" aria-hidden="true"></div>
		<div class="flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
			<h2 class="text-xl font-bold wrap-anywhere sm:text-2xl">Welcome, {name}</h2>
			<div class="flex flex-wrap gap-2">
				<a class="btn btn-primary btn-sm" href={resolve('/user/teacher/students')}>My students</a>
				<a class="btn btn-outline btn-sm" href={resolve('/user/teacher/subjects')}>My subjects</a>
			</div>
		</div>
	</header>

	<dl class="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Current teaching summary">
		{#each summary as metric (metric.label)}
			<div class="portal-panel min-w-0 space-y-2 p-4 sm:p-5">
				<span class={`grid size-9 place-items-center rounded-xl ${metric.color}`}>
					<metric.icon class="size-4" aria-hidden="true" />
				</span>
				<dt class="text-sm font-medium text-base-content/65">{metric.label}</dt>
				<dd>
					<span class="text-2xl font-bold tabular-nums">{number.format(metric.value)}</span>
					{#if metric.detail}
						<span class="block text-xs text-base-content/55">{metric.detail}</span>
					{/if}
				</dd>
			</div>
		{/each}
	</dl>

	<section class="portal-panel overflow-hidden" aria-labelledby="teacher-missing-grades-heading">
		<header
			class="flex flex-wrap items-center justify-between gap-3 border-b border-base-300 px-5 py-4"
		>
			<h2 id="teacher-missing-grades-heading" class="text-base font-bold">
				Students with missing grades
			</h2>
			{#if data.studentsMissingGrades > data.studentsNeedingGrades.length}
				<a class="link text-sm" href={`${resolve('/user/teacher/students')}?status=not-finalized`}>
					View students with unfinalized grades
				</a>
			{/if}
		</header>
		{#if data.studentsNeedingGrades.length}
			<ul class="divide-y divide-base-200">
				{#each data.studentsNeedingGrades as student (student.studentId)}
					<li>
						<a
							class="flex items-center justify-between gap-3 px-5 py-3 hover:bg-base-200/60"
							href={resolve('/user/teacher/students/[studentId]/grades', {
								studentId: student.studentId
							})}
						>
							<div class="min-w-0">
								<p class="font-semibold wrap-anywhere">{student.name}</p>
								<p class="text-xs text-base-content/60">Section {student.section}</p>
							</div>
							<span class="flex shrink-0 items-center gap-2 text-sm text-base-content/65">
								{number.format(student.missingGrades)} missing
								<ArrowRight class="size-4" aria-hidden="true" />
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="px-5 py-5 text-sm text-base-content/65">
				{data.students
					? 'No missing grades for your current students.'
					: 'No current students assigned.'}
			</p>
		{/if}
	</section>
</div>
