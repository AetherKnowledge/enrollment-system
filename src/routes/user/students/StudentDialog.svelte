<script lang="ts">
	import { createStudent, updateStudent } from '#lib/actions/user.remote.js';
	import type { EditableStudentInformation, StudentInformationSnapshot } from '#lib/students.js';
	import { studentContactNumberPattern } from '#lib/students.js';
	import { getErrorMessage } from '#lib/errors.js';
	import {
		formatStudentSex,
		latestStudentBirthDate,
		studentSexValues,
		todayInManila,
		type StudentSex
	} from '#lib/student-demographics.js';
	import { showError, showSuccess, showYesNo } from '#lib/components/Popup/Popup.svelte.js';
	import { goto, refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { ArrowRight, Clock3, GraduationCap, Mail, Pencil, UserPlus, X } from '@lucide/svelte';
	import { tick } from 'svelte';
	let dialog: HTMLDialogElement;
	let firstName = $state(''),
		middleName = $state(''),
		lastName = $state(''),
		email = $state(''),
		address = $state(''),
		contactNumber = $state('');
	let birthDate = $state('');
	let studentId = $state('');
	let sex = $state<StudentSex | ''>('');
	let editingUserId = $state<string | null>(null);
	let original = $state<StudentInformationSnapshot | null>(null);
	const dirty = $derived(
		!original ||
			studentId.trim() !== original.studentId ||
			firstName.trim() !== original.firstName.trim() ||
			middleName.trim() !== original.middleName.trim() ||
			lastName.trim() !== original.lastName.trim() ||
			email.trim().toLowerCase() !== original.email.trim().toLowerCase() ||
			address.trim() !== original.address.trim() ||
			contactNumber.trim() !== original.contactNumber.trim() ||
			(birthDate || null) !== original.birthDate ||
			(sex || null) !== original.sex
	);
	let enrollNow = $state(true),
		busy = $state(false),
		savedUserId = $state<string | null>(null);
	let createMessage = $state('');
	function setPersonalDetails(student?: EditableStudentInformation) {
		studentId = student?.studentId ?? '';
		firstName = student?.firstName ?? '';
		middleName = student?.middleName ?? '';
		lastName = student?.lastName ?? '';
		email = student?.email ?? '';
		address = student?.address ?? '';
		contactNumber = student?.contactNumber ?? '';
		birthDate = student?.birthDate ?? '';
		sex = student?.sex ?? '';
	}
	export function open(student?: EditableStudentInformation) {
		if (busy) return;
		editingUserId = student?.userId ?? null;
		original = student
			? {
					studentId: student.studentId,
					name: student.name,
					firstName: student.firstName,
					middleName: student.middleName,
					lastName: student.lastName,
					email: student.email,
					address: student.address,
					contactNumber: student.contactNumber,
					birthDate: student.birthDate,
					sex: student.sex
				}
			: null;
		setPersonalDetails(student);
		createMessage = '';
		enrollNow = true;
		savedUserId = null;
		dialog.showModal();
	}
	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (busy || savedUserId) return;
		// Submit the email shown in the input even when browser autofill skips the input event.
		const form = event.currentTarget as HTMLFormElement;
		const formEmail = new FormData(form).get('email');
		if (typeof formEmail === 'string') email = formEmail;
		if (!dirty || !birthDate || !sex) return;
		const fields = {
			firstName,
			middleName,
			lastName,
			email,
			address,
			contactNumber,
			birthDate,
			sex
		};
		busy = true;
		createMessage = '';
		const createForLater = !editingUserId && !enrollNow;
		let invitationSent = true;
		const invitationWarning = {
			tone: 'warning' as const,
			title: 'Student account created; email not sent',
			message:
				'The student account was created successfully, but the account setup email could not be sent.',
			hintText:
				'Do not create the account again. Open the student record and use Resend setup link to try again.'
		};
		try {
			if (editingUserId && original) {
				const emailChanged = email.trim().toLowerCase() !== original.email.trim().toLowerCase();
				if (
					emailChanged &&
					!(await showYesNo({
						title: 'Change student email?',
						message:
							'This changes the student’s sign-in email and signs them out of all sessions. Existing account setup and password reset links will stop working. Email verification will be reset. No new setup email will be sent automatically.',
						warning: true,
						yesText: 'Save changes',
						noText: 'Cancel'
					}))
				)
					return;
				const result = await updateStudent({
					userId: editingUserId,
					studentId,
					...fields,
					original: { ...original }
				});
				savedUserId = result.userId;
				dialog.close();
				await refreshAll();
				showSuccess('Student information updated successfully.');
				return;
			}
			const result = await createStudent(fields);
			savedUserId = result.userId;
			invitationSent = result.invitationSent;
			if (createForLater) {
				setPersonalDetails();
				await refreshAll();
				if (invitationSent) createMessage = 'Student created successfully.';
				else showError(invitationWarning);
				return;
			}
			// Navigation can destroy this component and clear its dialog binding.
			dialog.close();
			await goto(resolve('/user/students/[userId]/enroll', { userId: result.userId }), {
				refreshAll: true
			});
			if (invitationSent) showSuccess('Student created. Continue with enrollment.');
			else showError(invitationWarning);
		} catch (cause) {
			// Keep the saved-record link available if navigation leaves this page mounted.
			if (savedUserId && createForLater) {
				showError(
					invitationSent
						? {
								title: 'Student created',
								message: 'The student list could not refresh. Reload it to see the account.'
							}
						: {
								...invitationWarning,
								hintText:
									'Reload the student list, then use Resend setup link from the saved student record.'
							}
				);
				return;
			}
			if (savedUserId && !editingUserId && dialog?.isConnected) dialog.showModal();
			if (savedUserId && !editingUserId && !invitationSent) {
				showError({
					...invitationWarning,
					hintText:
						'The page could not open. Use View student below to open the saved account, then Resend setup link. Do not create the account again.'
				});
				return;
			}
			showError({
				title: savedUserId
					? editingUserId
						? 'Student updated'
						: 'Student created'
					: editingUserId
						? 'Unable to update student'
						: 'Unable to create student',
				message: savedUserId
					? editingUserId
						? 'Changes saved, but the page could not refresh. Reload the student record to see the latest information.'
						: 'Student saved. Open their record below to continue.'
					: getErrorMessage(
							cause,
							editingUserId
								? 'Failed to update student. Please try again.'
								: 'Failed to create student. Please try again.'
						)
			});
		} finally {
			busy = false;
			if (createForLater && savedUserId) {
				savedUserId = null;
				await tick();
				form.querySelector<HTMLInputElement>('input[name="firstName"]')?.focus();
			}
		}
	}
</script>

<dialog
	bind:this={dialog}
	class="portal-dialog modal"
	aria-labelledby="new-student-title"
	aria-describedby="new-student-description"
	oncancel={(event) => {
		if (busy) event.preventDefault();
	}}
>
	<div
		class="popup-accent-panel portal-dialog-panel modal-box flex max-h-[calc(100dvh-2rem)] max-w-2xl flex-col overflow-hidden p-0"
	>
		<header class="portal-dialog-header justify-between">
			<div class="flex min-w-0 items-start gap-4">
				<span class="portal-dialog-icon bg-primary/10 text-primary">
					{#if editingUserId}
						<Pencil class="size-6" aria-hidden="true" />
					{:else}
						<UserPlus class="size-6" aria-hidden="true" />
					{/if}
				</span>
				<div class="min-w-0">
					<h2 id="new-student-title" class="portal-dialog-title">
						{editingUserId ? 'Edit student' : 'Create student'}
					</h2>
					<p id="new-student-description" class="portal-dialog-description max-w-sm">
						{editingUserId
							? 'Update personal details and account contact information.'
							: 'Start with their personal details, then choose when to enroll.'}
					</p>
				</div>
			</div>
			<button
				type="button"
				class="btn btn-square btn-ghost btn-sm"
				aria-label="Close"
				disabled={busy}
				onclick={() => dialog.close()}
			>
				<X class="size-4" aria-hidden="true" />
			</button>
		</header>
		<form onsubmit={save} class="portal-dialog-form" aria-busy={busy}>
			<div class="portal-dialog-body">
				{#if createMessage}
					<p role="status" class="mb-4 text-sm text-success">{createMessage}</p>
				{/if}
				<fieldset disabled={busy || !!savedUserId} class="grid min-w-0 gap-4 sm:grid-cols-2">
					{#if editingUserId}
						<label class="space-y-2 sm:col-span-2">
							<span class="text-sm font-semibold">Student ID</span>
							<input
								class="input w-full bg-base-200 font-mono"
								name="studentId"
								bind:value={studentId}
								required
								maxlength="100"
								autocomplete="off"
							/>
						</label>
					{/if}
					<div class="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
						<h3 class="text-sm font-bold">Personal details</h3>
						<span class="text-xs text-base-content/45">Required unless marked optional</span>
					</div>
					<label class="space-y-2">
						<span class="text-sm font-semibold">First name</span>
						<input
							class="input w-full bg-base-200"
							name="firstName"
							bind:value={firstName}
							required
							maxlength="100"
							autocomplete="given-name"
							placeholder="e.g. Maria"
						/>
					</label>
					<label class="space-y-2">
						<span class="text-sm font-semibold">
							Middle name <span class="font-normal text-base-content/50">(optional)</span>
						</span>
						<input
							class="input w-full bg-base-200"
							bind:value={middleName}
							maxlength="100"
							autocomplete="additional-name"
							placeholder="Middle name"
						/>
					</label>
					<label class="space-y-2 sm:col-span-2">
						<span class="text-sm font-semibold">Last name</span>
						<input
							class="input w-full bg-base-200"
							bind:value={lastName}
							required
							maxlength="100"
							autocomplete="family-name"
							placeholder="e.g. Santos"
						/>
					</label>
					<label class="space-y-2">
						<span class="text-sm font-semibold">Birth date</span>
						<input
							class="input w-full bg-base-200"
							type="date"
							aria-label="Birth date"
							required
							bind:value={birthDate}
							max={editingUserId ? todayInManila() : latestStudentBirthDate()}
							autocomplete="bday"
							aria-describedby={!editingUserId ? 'student-birth-date-help' : undefined}
						/>
						{#if !editingUserId}
							<span id="student-birth-date-help" class="block text-xs text-base-content/60">
								Student must be at least 17 years old.
							</span>
						{/if}
					</label>
					<label class="space-y-2">
						<span class="text-sm font-semibold">Sex</span>
						<select class="select w-full bg-base-200" bind:value={sex} required>
							<option value="">Choose sex</option>
							{#each studentSexValues as value (value)}
								<option {value}>{formatStudentSex(value)}</option>
							{/each}
						</select>
					</label>
					<label class="space-y-2">
						<span class="text-sm font-semibold">Email</span>
						<input
							class="input w-full bg-base-200"
							type="email"
							name="email"
							bind:value={email}
							required
							autocomplete="email"
							placeholder="student@example.com"
						/>
					</label>
					<label class="space-y-2">
						<span class="text-sm font-semibold">Contact number</span>
						<input
							class="input w-full bg-base-200"
							type="tel"
							aria-label="Contact number"
							inputmode="numeric"
							bind:value={contactNumber}
							required
							pattern={editingUserId ? undefined : studentContactNumberPattern}
							minlength={editingUserId ? undefined : 11}
							maxlength="30"
							autocomplete="tel"
							placeholder="e.g. 0917 123 4567"
							aria-describedby={!editingUserId ? 'student-contact-number-help' : undefined}
						/>
						{#if !editingUserId}
							<span id="student-contact-number-help" class="block text-xs text-base-content/60">
								Enter 11 digits. Spaces and hyphens are allowed.
							</span>
						{/if}
					</label>
					<label class="space-y-2 sm:col-span-2">
						<span class="text-sm font-semibold">Address</span>
						<textarea
							class="textarea min-h-22 w-full resize-y bg-base-200"
							bind:value={address}
							required
							maxlength="500"
							rows="2"
							placeholder="House / street, barangay, city or municipality, province"
							autocomplete="street-address"></textarea>
					</label>
					{#if !editingUserId}
						<p
							class="flex items-start gap-2 text-xs leading-relaxed text-base-content/50 sm:col-span-2"
						>
							<Mail class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />The account setup link
							will be sent to this email address.
						</p>
						<div class="mt-1 border-t border-base-300 pt-5 sm:col-span-2">
							<h3 class="text-sm font-bold">What happens next?</h3>
							<p class="mt-1 text-xs text-base-content/50">
								The student account is saved with either option.
							</p>
							<div class="mt-4 grid gap-3 sm:grid-cols-2">
								<label
									class={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors focus-within:ring-2 focus-within:ring-primary/30 ${enrollNow ? 'border-primary/40 bg-primary/5' : 'border-base-300 bg-base-100 hover:bg-base-200/50'}`}
								>
									<input
										type="radio"
										class="radio mt-0.5 radio-sm radio-primary"
										bind:group={enrollNow}
										value={true}
									/>
									<span>
										<span class="flex items-center gap-2 text-sm font-bold">
											<GraduationCap class="size-4 text-primary" aria-hidden="true" />Enroll now
										</span>
										<span class="mt-1.5 block text-xs leading-relaxed text-base-content/55">
											Choose a program, term, section, and subjects next.
										</span>
									</span>
								</label>
								<label
									class={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors focus-within:ring-2 focus-within:ring-primary/30 ${!enrollNow ? 'border-primary/40 bg-primary/5' : 'border-base-300 bg-base-100 hover:bg-base-200/50'}`}
								>
									<input
										type="radio"
										class="radio mt-0.5 radio-sm radio-primary"
										bind:group={enrollNow}
										value={false}
									/>
									<span>
										<span class="flex items-center gap-2 text-sm font-bold">
											<Clock3 class="size-4 text-base-content/55" aria-hidden="true" />Enroll later
										</span>
										<span class="mt-1.5 block text-xs leading-relaxed text-base-content/55">
											The student chooses a program and requests enrollment after account setup.
										</span>
									</span>
								</label>
							</div>
						</div>
					{/if}
				</fieldset>
			</div>
			<div class="portal-dialog-footer">
				{#if savedUserId}
					<a
						class="btn btn-primary"
						href={resolve('/user/students/[userId]', { userId: savedUserId })}
					>
						View student
					</a>
				{:else}
					<button
						type="button"
						class="btn border-base-300 btn-outline"
						disabled={busy}
						onclick={() => dialog.close()}
					>
						Cancel
					</button>
					<button type="submit" class="btn btn-primary" disabled={busy || !dirty}>
						{#if busy}
							<span class="loading loading-sm loading-spinner" aria-hidden="true"></span>
						{/if}
						{busy
							? editingUserId
								? 'Saving...'
								: 'Creating...'
							: editingUserId
								? 'Save changes'
								: enrollNow
									? 'Create & enroll'
									: 'Create student'}
						{#if !busy && !editingUserId && enrollNow}
							<ArrowRight class="size-4" aria-hidden="true" />
						{/if}
					</button>
				{/if}
			</div>
		</form>
	</div>
</dialog>
