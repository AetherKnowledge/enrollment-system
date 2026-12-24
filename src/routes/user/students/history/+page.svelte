<script lang="ts">
	import {
		approveTransferCredit,
		saveHistoricalEnrollment,
		searchHistoricalStudents
	} from '#lib/actions/user.remote.js';
	import SearchableSelect from '#lib/components/Dropdown/SearchableSelect.svelte';
	import { getErrorMessage } from '#lib/errors.js';
	import { historicalEnrollmentSchema, transferCreditSchema } from '#lib/historical-enrollment.js';
	import { latestStudentBirthDate } from '#lib/student-demographics.js';
	import { createStudentSchema, studentContactNumberPattern } from '#lib/students.js';
	import { resolve } from '$app/paths';
	import { Award, ClipboardList, Save, Search, Upload, UserRound } from '@lucide/svelte';
	import { onDestroy, untrack } from 'svelte';
	import HistoricalCsvImport from './HistoricalCsvImport.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let mode = $state<'single' | 'csv' | 'credit'>(untrack(() => data.mode));
	let match = $state(untrack(() => data.student));
	let studentNumber = $state(untrack(() => data.student?.studentNumber ?? ''));
	let checkedNumber = $state(untrack(() => data.student?.studentNumber ?? ''));
	let suggestions = $state<Awaited<ReturnType<typeof searchHistoricalStudents>>['suggestions']>([]);
	let lookupPending = $state(false);
	let lookupFailure = $state('');
	let lookupTimer: ReturnType<typeof setTimeout>;
	let lookupVersion = 0;
	let create = $state(false);
	let busy = $state(false);
	let failure = $state('');
	let saved = $state<{ userId: string; message: string } | null>(null);
	let curriculumId = $state('');
	const selected = $derived(data.curricula.find((entry) => entry.id === curriculumId));
	const curriculumOptions = $derived(
		data.curricula.map((entry) => ({
			value: entry.id,
			label: [entry.programCode, entry.program?.name, entry.name].filter(Boolean).join(' · ')
		}))
	);
	let schoolYearStart = $state<number>();
	let semester = $state<number>(1);
	let yearLevel = $state<number>(1);
	let section = $state('');
	let reference = $state('');
	let finalizedGrades = $state(true);
	let clearanceVerified = $state(false);
	let followUpCompleted = $state(false);
	let equivalent = $state('');
	const equivalentSubjectOptions = $derived(
		data.subjects.map(({ code, name }) => ({ value: code, label: `${code} — ${name}` }))
	);
	let creditSchoolYear = $state<number>();
	let creditSemester = $state<number>(1);
	let creditSource = $state('');
	let creditReference = $state('');
	let nextId = 0;
	function newSubject(code = '', units?: number, teacherId = '') {
		return {
			id: nextId++,
			code,
			units,
			grade: '',
			teacherId
		};
	}
	let subjects = $state([newSubject()]);
	const teacherOptions = $derived([
		{ value: '', label: 'Unrecorded' },
		...data.teachers.map(({ id, name, email }) => ({ value: id, label: `${name} (${email})` }))
	]);
	const teacherIds = $derived(new Set(data.teachers.map(({ id }) => id)));
	const validSchoolYear = $derived(
		historicalEnrollmentSchema.shape.schoolYearStart.safeParse(schoolYearStart).success
	);
	const curriculumSubjects = $derived(
		selected?.subjects.filter(
			(entry) => entry.yearLevel === yearLevel && entry.semester === semester
		) ?? []
	);
	const enteredSubjects = $derived(
		subjects.filter(
			(entry) =>
				entry.code.trim() || entry.units !== undefined || entry.grade.trim() || entry.teacherId
		)
	);
	const missingCurriculumSubjects = $derived(
		curriculumSubjects.filter(
			(entry) => !enteredSubjects.some(({ code }) => code.trim() === entry.subject.code)
		)
	);
	const curriculumTeachers = $derived(
		new Map(
			curriculumSubjects
				.filter((entry) => teacherIds.has(entry.teacherId))
				.map((entry) => [entry.subject.code, entry.teacherId])
		)
	);
	const canFillCurriculumTeachers = $derived(
		enteredSubjects.some((entry) => !entry.teacherId && curriculumTeachers.has(entry.code.trim()))
	);
	const canAddCurriculumSubjects = $derived(
		validSchoolYear &&
			(missingCurriculumSubjects.length > 0 || canFillCurriculumTeachers) &&
			enteredSubjects.length + missingCurriculumSubjects.length <= 100
	);

	function addCurriculumSubjects() {
		if (!canAddCurriculumSubjects) return;
		for (const entry of enteredSubjects) {
			if (!entry.teacherId) entry.teacherId = curriculumTeachers.get(entry.code.trim()) ?? '';
		}
		if (missingCurriculumSubjects.length) {
			subjects = [
				...enteredSubjects,
				...missingCurriculumSubjects.map((entry) =>
					newSubject(entry.subject.code, entry.units, curriculumTeachers.get(entry.subject.code))
				)
			];
		}
	}
	let details = $state({
		firstName: '',
		middleName: '',
		lastName: '',
		email: '',
		birthDate: '',
		sex: '',
		contactNumber: '',
		address: ''
	});
	const identityFields = [
		{ key: 'firstName', label: 'First name' },
		{ key: 'middleName', label: 'Middle name' },
		{ key: 'lastName', label: 'Last name' },
		{ key: 'email', label: 'Email' }
	] as const;
	const actions = [
		{ id: 'single', label: 'Record enrollment', icon: ClipboardList },
		{ id: 'csv', label: 'Import CSV', icon: Upload },
		{ id: 'credit', label: 'Approve transfer credit', icon: Award }
	] as const;
	const accountChecked = $derived(!!checkedNumber && checkedNumber === studentNumber.trim());
	const canSave = $derived(
		accountChecked &&
			(!!match || (create && mode === 'single')) &&
			(mode !== 'single' || !!selected) &&
			!busy &&
			!saved
	);

	function updateStudentNumber(value: string) {
		studentNumber = value;
		const number = value.trim();
		const version = ++lookupVersion;
		clearTimeout(lookupTimer);
		failure = '';
		lookupFailure = '';
		saved = null;
		match = null;
		suggestions = [];
		checkedNumber = '';
		create = false;
		lookupPending = !!number;
		if (!number) return;
		lookupTimer = setTimeout(async () => {
			try {
				const result = await searchHistoricalStudents(number);
				if (version !== lookupVersion) return;
				match = result.match;
				suggestions = result.suggestions;
				checkedNumber = number;
			} catch (cause) {
				if (version === lookupVersion)
					lookupFailure = getErrorMessage(cause, 'Could not search student numbers.');
			} finally {
				if (version === lookupVersion) lookupPending = false;
			}
		}, 250);
	}

	function chooseStudent(student: (typeof suggestions)[number]) {
		studentNumber = checkedNumber = student.studentNumber;
		match = student;
		suggestions = [];
		create = false;
	}

	onDestroy(() => {
		lookupVersion++;
		clearTimeout(lookupTimer);
	});

	async function saveEnrollment() {
		if (!canSave) return;
		const parsed = historicalEnrollmentSchema.safeParse({
			studentNumber,
			programCode: selected?.programCode,
			curriculumName: selected?.name,
			schoolYearStart,
			semester,
			yearLevel,
			section,
			reference,
			finalizedGrades,
			clearanceVerified,
			followUpCompleted,
			subjects: subjects.map((entry) => ({
				...entry,
				teacherId: entry.teacherId || undefined,
				grade:
					entry.grade.trim().toUpperCase() === 'INC'
						? 'INC'
						: entry.grade.trim()
							? Number(entry.grade)
							: null
			}))
		});
		if (!parsed.success) {
			failure = parsed.error.issues
				.map(({ path, message }) => `${path.length ? `${path.join('. ')} — ` : ''}${message}`)
				.join(' ');
			return;
		}
		const profile = createStudentSchema.safeParse(details);
		if (!match && !profile.success) {
			failure = profile.error.issues.map(({ message }) => message).join(' ');
			return;
		}
		const account = match
			? { mode: 'existing' as const, userId: match.id }
			: { mode: 'create' as const, student: profile.data! };
		busy = true;
		failure = '';
		try {
			const result = await saveHistoricalEnrollment({ record: parsed.data, account });
			const setup =
				'invitationSent' in result
					? result.invitationSent
						? ' Setup invitation sent.'
						: ' Setup invitation can be resent from the student profile.'
					: '';
			saved = { userId: result.userId, message: `Enrollment recorded.${setup}` };
		} catch (cause) {
			failure = getErrorMessage(cause, 'Could not record enrollment.');
		} finally {
			busy = false;
		}
	}

	async function saveCredit() {
		if (!canSave || !match) return;
		const parsed = transferCreditSchema.safeParse({
			studentNumber,
			subjectCode: equivalent,
			schoolYearStart: creditSchoolYear,
			semester: creditSemester,
			source: creditSource,
			reference: creditReference
		});
		if (!parsed.success) {
			failure = parsed.error.issues.map(({ message }) => message).join(' ');
			return;
		}
		busy = true;
		failure = '';
		try {
			const result = await approveTransferCredit({ ...parsed.data, userId: match.id });
			saved = { ...result, message: 'Transfer credit approved.' };
		} catch (cause) {
			failure = getErrorMessage(cause, 'Could not approve transfer credit.');
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head><title>Enrollment history | BPC Enrollment System</title></svelte:head>

<section class="w-full space-y-5" aria-label="Enrollment history">
	<nav
		class="flex flex-wrap gap-1 rounded-xl border border-base-300 bg-base-200/50 p-1"
		aria-label="Enrollment history actions"
	>
		{#each actions as action (action.id)}
			<button
				type="button"
				class={`btn flex-1 gap-2 btn-sm sm:flex-none ${mode === action.id ? 'bg-base-100 text-primary shadow-sm' : 'btn-ghost'}`}
				aria-pressed={mode === action.id}
				disabled={busy}
				onclick={() => {
					mode = action.id;
					failure = '';
					saved = null;
				}}
			>
				<action.icon class="size-4" aria-hidden="true" />
				{action.label}
			</button>
		{/each}
	</nav>
	<div hidden={mode !== 'csv'}>
		<HistoricalCsvImport />
	</div>
	{#if mode !== 'csv'}
		<section class="portal-panel space-y-4 p-5 sm:p-6" aria-labelledby="history-student">
			<h2 id="history-student" class="flex items-center gap-2 font-bold">
				<UserRound class="size-5 text-primary" aria-hidden="true" />Student account
			</h2>
			<div class="max-w-xl space-y-2">
				<label for="history-student-number" class="block text-sm font-medium">
					Original student number
				</label>
				<div class="input flex w-full items-center gap-2 bg-base-200">
					<Search class="size-4 shrink-0 text-base-content/50" aria-hidden="true" />
					<input
						id="history-student-number"
						class="min-w-0 grow"
						type="search"
						placeholder="Search by student number…"
						autocomplete="off"
						value={studentNumber}
						maxlength="100"
						disabled={busy}
						oninput={(event) => updateStudentNumber(event.currentTarget.value)}
					/>
				</div>
				{#if lookupPending}
					<p role="status" class="text-sm text-base-content/60">Searching student numbers…</p>
				{:else if lookupFailure}
					<p role="alert" class="text-sm text-error">{lookupFailure}</p>
				{:else if accountChecked && match}
					<div
						class="rounded-lg border border-base-300 bg-base-200/40 px-3 py-2 text-sm"
						role="status"
					>
						<p class="font-semibold">{match.name}</p>
						<p class="wrap-break-word text-base-content/65">
							{match.studentNumber} · {match.email}
						</p>
					</div>
				{:else if accountChecked}
					{#if suggestions.length}
						<ul
							aria-label="Matching student numbers"
							class="max-h-64 divide-y divide-base-300 overflow-y-auto rounded-lg border border-base-300"
						>
							{#each suggestions as student (student.id)}
								<li>
									<button
										type="button"
										class="w-full px-3 py-2 text-left text-sm hover:bg-base-200 focus-visible:bg-base-200"
										disabled={busy}
										onclick={() => chooseStudent(student)}
									>
										<span class="font-mono font-semibold">{student.studentNumber}</span>
										<span class="ml-2 text-base-content/70">{student.name}</span>
									</button>
								</li>
							{/each}
						</ul>
					{:else}
						<p role="status" class="text-sm text-base-content/65">
							No account found for {checkedNumber}.
						</p>
					{/if}
					{#if mode === 'single'}
						<label class="flex w-fit items-center gap-2 text-sm">
							<input
								type="checkbox"
								class="checkbox checkbox-sm"
								bind:checked={create}
								disabled={busy || !!saved}
							/>
							<span>
								Create an account with <span class="font-mono">{checkedNumber}</span>
							</span>
						</label>
					{/if}
				{/if}
			</div>
		</section>
		{#if mode === 'single'}
			<form
				class="space-y-5"
				onsubmit={(event) => {
					event.preventDefault();
					void saveEnrollment();
				}}
			>
				{#if create && accountChecked && !match}
					<section class="portal-panel space-y-4 p-5 sm:p-6" aria-labelledby="history-new-student">
						<h2 id="history-new-student" class="font-bold">New student details</h2>
						<fieldset class="space-y-3" disabled={busy || !!saved}>
							<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
								{#each identityFields as field (field.key)}
									<label class="grid gap-1 text-sm">
										{field.label}
										<input
											class="input w-full"
											type={field.key === 'email' ? 'email' : 'text'}
											bind:value={details[field.key]}
											required={field.key !== 'middleName'}
										/>
									</label>
								{/each}
								<label class="grid gap-1 text-sm">
									Birth date
									<input
										type="date"
										class="input w-full"
										bind:value={details.birthDate}
										max={latestStudentBirthDate()}
										required
									/>
								</label>
								<label class="grid gap-1 text-sm">
									Sex
									<select class="select w-full" bind:value={details.sex} required>
										<option value="">Select</option>
										<option value="female">Female</option>
										<option value="male">Male</option>
									</select>
								</label>
								<label class="grid gap-1 text-sm">
									Contact number
									<input
										type="tel"
										class="input w-full"
										bind:value={details.contactNumber}
										pattern={studentContactNumberPattern}
										title="Enter 11 digits"
										required
									/>
								</label>
								<label class="grid gap-1 text-sm">
									Address
									<input
										class="input w-full"
										bind:value={details.address}
										maxlength="500"
										required
									/>
								</label>
							</div>
						</fieldset>
					</section>
				{/if}
				<section class="portal-panel space-y-4 p-5 sm:p-6" aria-labelledby="history-term">
					<h2 id="history-term" class="flex items-center gap-2 font-bold">
						<ClipboardList class="size-5 text-primary" aria-hidden="true" />Recorded term
					</h2>
					<fieldset class="space-y-3" disabled={busy || !!saved}>
						<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
							<div class="min-w-0 space-y-1 text-sm">
								<label for="history-curriculum" class="block">Program and curriculum</label>
								<SearchableSelect
									id="history-curriculum"
									label="Program and curriculum"
									bind:value={curriculumId}
									options={curriculumOptions}
									placeholder="Select a curriculum"
									searchLabel="Search programs and curricula"
									required
									disabled={busy || !!saved || !curriculumOptions.length}
								/>
							</div>
							<label class="grid gap-1 text-sm">
								School year start
								<input
									class="input w-full"
									type="number"
									min="1900"
									max="9998"
									bind:value={schoolYearStart}
									required
								/>
							</label>
							<label class="grid gap-1 text-sm">
								Semester
								<input
									class="input w-full"
									type="number"
									min="1"
									max={selected?.semesters ?? 99}
									bind:value={semester}
									required
								/>
							</label>
							<label class="grid gap-1 text-sm">
								Year level
								<input
									class="input w-full"
									type="number"
									min="1"
									max={selected?.yearLevels ?? 99}
									bind:value={yearLevel}
									required
								/>
							</label>
							<label class="grid gap-1 text-sm">
								Section
								<input class="input w-full" bind:value={section} maxlength="100" required />
							</label>
							<label class="grid gap-1 text-sm">
								Official record reference
								<input class="input w-full" bind:value={reference} maxlength="500" required />
							</label>
						</div>
						<div class="flex flex-wrap gap-x-5 gap-y-3 text-sm">
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									class="checkbox checkbox-sm"
									bind:checked={finalizedGrades}
									onchange={(event) => {
										if (!event.currentTarget.checked) {
											clearanceVerified = false;
											followUpCompleted = false;
										}
									}}
								/>
								Grades finalized
							</label>
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									class="checkbox checkbox-sm"
									bind:checked={clearanceVerified}
									disabled={!finalizedGrades}
									onchange={(event) => {
										if (!event.currentTarget.checked) followUpCompleted = false;
									}}
								/>
								Historical clearance verified
							</label>
							<label class="flex items-center gap-2">
								<input
									type="checkbox"
									class="checkbox checkbox-sm"
									bind:checked={followUpCompleted}
									disabled={!clearanceVerified}
								/>
								Failed-grade follow-up completed
							</label>
						</div>
					</fieldset>
				</section>
				{#if selected}
					<section class="portal-panel space-y-4 p-5 sm:p-6" aria-labelledby="history-subjects">
						<h2 id="history-subjects" class="font-bold">Recorded subjects</h2>
						<fieldset class="space-y-3" disabled={busy || !!saved}>
							<div class="flex flex-wrap items-center gap-3">
								<button
									type="button"
									class="btn btn-outline btn-sm"
									disabled={!canAddCurriculumSubjects}
									onclick={addCurriculumSubjects}
								>
									{!missingCurriculumSubjects.length && canFillCurriculumTeachers
										? 'Fill curriculum teachers'
										: 'Add curriculum subjects'}
								</button>
								{#if !validSchoolYear}
									<span class="text-sm text-base-content/70">
										Enter the school year start first.
									</span>
								{:else if !curriculumSubjects.length}
									<span class="text-sm text-base-content/70">
										No curriculum subjects for this year level and semester.
									</span>
								{:else if !missingCurriculumSubjects.length && !canFillCurriculumTeachers}
									<span class="text-sm text-base-content/70">
										All curriculum subjects for this term are listed below.
									</span>
								{/if}
							</div>
							<p class="text-sm text-base-content/70">
								Enter 1.00 to 5.00 or INC for a finalized grade. Leave pending grades blank.
							</p>
							{#each subjects as subject, index (subject.id)}
								<div
									class="grid items-end gap-2 sm:grid-cols-[2fr_1fr_1fr_2fr_auto]"
									role="group"
									aria-label={`Subject ${index + 1}`}
								>
									<label class="grid gap-1 text-sm">
										Subject code
										<input
											class="input w-full"
											list="history-subject-codes"
											bind:value={subject.code}
											required
										/>
									</label>
									<label class="grid gap-1 text-sm">
										Units
										<input
											class="input w-full"
											type="number"
											min="0.01"
											step="any"
											bind:value={subject.units}
											required
										/>
									</label>
									<label class="grid gap-1 text-sm">
										Grade
										<input
											class="input w-full"
											bind:value={subject.grade}
											required={finalizedGrades}
										/>
									</label>
									<div class="min-w-0 space-y-1 text-sm">
										<label class="block" for={`history-teacher-${subject.id}`}>Teacher</label>
										<SearchableSelect
											id={`history-teacher-${subject.id}`}
											label={`Teacher for subject ${index + 1}`}
											bind:value={subject.teacherId}
											options={teacherOptions}
											placeholder="Select a teacher"
											searchLabel="Search teachers"
											disabled={busy || !!saved}
										/>
									</div>
									<button
										class="btn btn-ghost"
										type="button"
										aria-label={`Remove subject ${index + 1}`}
										disabled={subjects.length < 2}
										onclick={() => (subjects = subjects.filter(({ id }) => id !== subject.id))}
									>
										Remove
									</button>
								</div>
							{/each}
							<button
								type="button"
								class="btn btn-outline btn-sm"
								disabled={subjects.length >= 100}
								onclick={() => subjects.push(newSubject())}
							>
								Add subject
							</button>
						</fieldset>
					</section>
				{/if}
				<div class="flex justify-end">
					<button type="submit" class="btn gap-2 btn-primary" disabled={!canSave}>
						<Save class="size-4" aria-hidden="true" />Save enrollment
					</button>
				</div>
			</form>
		{:else}
			<form
				class="portal-panel space-y-4 p-5 sm:p-6"
				aria-labelledby="history-transfer-credit"
				onsubmit={(event) => {
					event.preventDefault();
					void saveCredit();
				}}
			>
				<h2 id="history-transfer-credit" class="flex items-center gap-2 font-bold">
					<Award class="size-5 text-primary" aria-hidden="true" />Approved transfer credit
				</h2>
				<fieldset class="space-y-3" disabled={busy || !!saved}>
					<p class="text-sm text-base-content/70">
						An approved credit can satisfy prerequisites in terms after the credit was earned.
					</p>
					<div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
						<div class="min-w-0 space-y-1 text-sm">
							<label for="history-equivalent-subject" class="block">Equivalent subject</label>
							<SearchableSelect
								id="history-equivalent-subject"
								label="Equivalent subject"
								bind:value={equivalent}
								options={equivalentSubjectOptions}
								placeholder="Select a subject"
								searchLabel="Search equivalent subjects"
								disabled={busy || !!saved}
								required
							/>
						</div>
						<label class="grid gap-1 text-sm">
							Credit school year start
							<input
								class="input w-full"
								type="number"
								min="1900"
								max="9998"
								bind:value={creditSchoolYear}
								required
							/>
						</label>
						<label class="grid gap-1 text-sm">
							Credit semester
							<input
								class="input w-full"
								type="number"
								min="1"
								max="99"
								bind:value={creditSemester}
								required
							/>
						</label>
						<label class="grid gap-1 text-sm">
							Source school or institution
							<input class="input w-full" bind:value={creditSource} maxlength="200" required />
						</label>
						<label class="grid gap-1 text-sm">
							Official record reference
							<input class="input w-full" bind:value={creditReference} maxlength="500" required />
						</label>
					</div>
				</fieldset>
				<div class="flex justify-end">
					<button type="submit" class="btn gap-2 btn-primary" disabled={!canSave}>
						<Save class="size-4" aria-hidden="true" />Approve credit
					</button>
				</div>
			</form>
		{/if}
		<datalist id="history-subject-codes">
			{#each data.subjects as subject (subject.code)}
				<option value={subject.code}>{subject.name}</option>
			{/each}
		</datalist>
		{#if busy}
			<p role="status" class="text-sm">Working…</p>
		{/if}
		{#if failure}
			<p role="alert" class="text-sm text-error">{failure}</p>
		{/if}
		{#if saved}
			<p role="status" class="text-sm">
				{saved.message}
				<a class="link" href={resolve('/user/students/[userId]', { userId: saved.userId })}>
					View student profile
				</a>
			</p>
		{/if}
	{/if}
</section>
