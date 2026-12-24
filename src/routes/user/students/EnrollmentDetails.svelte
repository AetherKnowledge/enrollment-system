<script lang="ts">
	import { rejectClearance } from '#lib/actions/clearance.remote.js';
	import {
		completeEnrollmentFollowUp,
		dropEnrollment,
		finalizeEnrollmentGrades,
		sendEnrollmentMeetingRequest,
		verifyEnrollmentClearance
	} from '#lib/actions/grades.remote.js';
	import ClearanceFindings from '#lib/clearance/ClearanceFindings.svelte';
	import { clearanceCanSubmit, clearanceNeedsIdentityReview } from '#lib/clearance/report.js';
	import CORDownload from '#lib/components/CORDownload.svelte';
	import { showSuccess, showYesNo } from '#lib/components/Popup/Popup.svelte.js';
	import {
		dropReasonLabels,
		formatGrade,
		formatSubjectGrade,
		getEnrollmentLockReason,
		getGradeConcerns,
		getSemesterGwa,
		type DropReason
	} from '#lib/enrollment-grades.js';
	import { getErrorMessage } from '#lib/errors.js';
	import { beforeNavigate, refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		ArrowRight,
		BookOpen,
		Check,
		ClipboardCheck,
		LockKeyhole,
		Mail,
		UserMinus
	} from '@lucide/svelte';
	import { semesterLabel } from '../curriculum/SubjectLayout.svelte';
	import type { PageData } from './[userId]/enrollments/[enrollmentId]/$types';
	import EnrollmentRecordActions from './EnrollmentRecordActions.svelte';

	let { data }: { data: PageData } = $props();
	const rows = $derived(data.enrollment.subjects);
	let busy = $state(false);
	let message = $state('');
	let success = $state('');
	let rejectionReason = $state('');
	let identityConfirmed = $state(false);
	$effect(() => {
		void data.clearance?.id;
		void data.enrollment.revision;
		identityConfirmed = false;
	});
	let finalizedHere = $state(false);
	let meetingSentHere = $state<Date | null>(null);
	const meetingSentAt = $derived(meetingSentHere ?? data.enrollment.meetingRequestSentAt);
	let followUpCompletedHere = $state<Date | null>(null);
	const followUpCompletedAt = $derived(
		followUpCompletedHere ?? data.enrollment.followUpCompletedAt
	);
	let clearanceVerifiedHere = $state(false);
	let droppedHere = $state(false);
	let dropDialog: HTMLDialogElement;
	let dropReason = $state<DropReason | ''>('');
	let dropNotes = $state('');
	let dropError = $state('');
	const dropDetails = $derived(
		data.dropDetails ??
			(droppedHere && dropReason ? { reason: dropReason, notes: dropNotes.trim() } : null)
	);
	const clearanceVerified = $derived(clearanceVerifiedHere || data.enrollment.submittedClearance);
	const clearanceReviewable = $derived(
		!!data.clearance && clearanceCanSubmit(data.clearance.report)
	);
	const identityReviewNeeded = $derived(
		!!data.clearance && clearanceNeedsIdentityReview(data.clearance.report)
	);
	const finalized = $derived(finalizedHere || data.enrollment.finalizedGrades);
	const voided = $derived(data.enrollment.status === 'voided');
	const dropped = $derived(droppedHere || data.enrollment.status === 'dropped');
	const enrollmentStatus = $derived(
		voided
			? 'voided'
			: dropped
				? 'dropped'
				: finalized && clearanceVerified
					? 'completed'
					: data.enrollment.status
	);
	const canFinalize = $derived(!voided && !dropped && data.canFinalize && !finalized);
	const incompleteCount = $derived(rows.filter((row) => row.grade === null && !row.result).length);
	const semesterGwa = $derived(
		getSemesterGwa(rows.map((row) => ({ grade: row.grade, units: row.units })))
	);
	const gradeConcerns = $derived(getGradeConcerns(rows, finalized));
	const hasGradeConcerns = $derived(!!(gradeConcerns.failedCount || gradeConcerns.incompleteCount));
	const enrollmentLockReason = $derived(
		getEnrollmentLockReason(
			{
				status: enrollmentStatus,
				finalizedGrades: finalized,
				submittedClearance: clearanceVerified,
				followUpCompletedAt
			},
			gradeConcerns.failedCount
		)
	);
	const gradeConcernSummary = $derived(
		[
			gradeConcerns.failedCount ? `${gradeConcerns.failedCount} failing` : '',
			gradeConcerns.incompleteCount ? `${gradeConcerns.incompleteCount} incomplete (INC)` : ''
		]
			.filter(Boolean)
			.join(' · ') || 'No failing or incomplete grades'
	);
	const savedGradesValid = $derived(
		rows.length > 0 &&
			rows.every(
				(row) =>
					row.grade === null || (Number.isFinite(row.grade) && row.grade >= 1 && row.grade <= 5)
			)
	);
	const lockReason = $derived(
		voided
			? 'Voided enrollments are retained for reference and cannot be changed.'
			: dropped
				? 'Dropped enrollments cannot be edited or finalized.'
				: finalized
					? 'Grades are finalized. An administrator must reopen this enrollment before making corrections.'
					: data.gradeLockReason
	);
	const formatter = new Intl.DateTimeFormat('en-PH', {
		timeZone: 'Asia/Manila',
		dateStyle: 'medium'
	});
	beforeNavigate(({ cancel }) => {
		if (busy) cancel();
	});

	function openDropDialog() {
		dropReason = '';
		dropNotes = '';
		dropError = '';
		dropDialog.showModal();
	}

	async function drop(event: SubmitEvent) {
		event.preventDefault();
		if (busy || !data.canDrop || enrollmentStatus !== 'enrolled' || !dropReason) return;
		busy = true;
		message = '';
		success = '';
		dropError = '';
		try {
			const result = await dropEnrollment({
				userId: data.student.id,
				enrollmentId: data.enrollment.id,
				revision: data.enrollment.revision,
				reason: dropReason,
				notes: dropNotes
			});
			droppedHere = true;
			dropDialog.close();
			success = result.notificationSent
				? 'Enrollment dropped and notification email sent.'
				: 'Enrollment dropped. The notification email could not be sent.';
			showSuccess(success);
			await refreshAll();
		} catch (cause) {
			if (droppedHere) message = 'Enrollment dropped. Reload to refresh the record.';
			else dropError = getErrorMessage(cause, 'Failed to drop enrollment. Please try again.');
		} finally {
			busy = false;
		}
	}

	async function completeFollowUp() {
		if (busy || dropped || voided || !finalized || !meetingSentAt || followUpCompletedAt) return;
		busy = true;
		message = '';
		success = '';
		try {
			if (
				!(await showYesNo({
					title: 'Complete follow-up?',
					message: `Confirm that the academic follow-up with ${data.student.name} has been completed. This closes the meeting request on the student dashboard and satisfies the meeting requirement for failed grades. Grades and clearance stay as recorded.`,
					yesText: 'Complete follow-up',
					noText: 'Cancel'
				}))
			)
				return;
			const result = await completeEnrollmentFollowUp({
				userId: data.student.id,
				enrollmentId: data.enrollment.id,
				revision: data.enrollment.revision
			});
			followUpCompletedHere = result.followUpCompletedAt;
			success = 'Academic follow-up completed.';
			showSuccess(success);
			await refreshAll();
		} catch (cause) {
			message = getErrorMessage(cause, 'Failed to complete follow-up. Please try again.');
		} finally {
			busy = false;
		}
	}

	async function requestMeeting() {
		if (busy || dropped || voided || !finalized || !hasGradeConcerns || meetingSentAt) return;
		busy = true;
		message = '';
		success = '';
		try {
			if (
				!(await showYesNo({
					title: 'Send meeting request?',
					message: `Send an email to ${data.student.name} at ${data.student.email} asking them to arrange a meeting with the Registrar's Office about failing or incomplete grades?`,
					yesText: 'Send meeting request',
					noText: 'Cancel'
				}))
			)
				return;
			const result = await sendEnrollmentMeetingRequest({
				userId: data.student.id,
				enrollmentId: data.enrollment.id,
				revision: data.enrollment.revision
			});
			meetingSentHere = result.meetingRequestSentAt;
			success = 'Meeting request email sent successfully.';
			showSuccess(success);
			await refreshAll();
		} catch (cause) {
			message = getErrorMessage(cause, 'Failed to send the meeting request. Please try again.');
		} finally {
			busy = false;
		}
	}

	async function verifyClearance() {
		if (
			busy ||
			dropped ||
			voided ||
			!finalized ||
			clearanceVerified ||
			(data.automatedClearanceVerificationEnabled !== false &&
				(data.clearance?.status !== 'requested' ||
					!clearanceReviewable ||
					(identityReviewNeeded && !identityConfirmed)))
		)
			return;
		busy = true;
		message = '';
		success = '';
		try {
			if (
				!(await showYesNo({
					title: 'Verify clearance?',
					message:
						data.automatedClearanceVerificationEnabled === false
							? `Confirm that you received and reviewed ${data.student.name}'s completed paper clearance, including office authorizations. Your approval is required before enrollment.`
							: `Confirm that you reviewed ${data.student.name}'s uploaded clearance and office marks. ${identityReviewNeeded ? 'Automated identity reading needs review. Your verification confirms that you checked the student name and number against the original document and student record.' : data.clearance?.report.identity === 'disabled' ? 'Automated checks covered template and office marks. Personal information verification was disabled; check the student details yourself.' : 'Automated checks compare the template, office marks, and student name/number.'} Confirm the document and office authorizations yourself. Reenrollment also requires a completed Registrar meeting if the current enrollment has failed grades.`,
					warning: true,
					yesText: 'Verify clearance',
					noText: 'Cancel'
				}))
			)
				return;
			await verifyEnrollmentClearance({
				submissionId:
					data.automatedClearanceVerificationEnabled === false ? undefined : data.clearance?.id,
				manualClearanceConfirmed: data.automatedClearanceVerificationEnabled === false,
				identityConfirmed: identityReviewNeeded && identityConfirmed,
				userId: data.student.id,
				enrollmentId: data.enrollment.id,
				revision: data.enrollment.revision
			});
			clearanceVerifiedHere = true;
			success = 'Clearance verified successfully.';
			showSuccess(success);
			await refreshAll();
		} catch (cause) {
			message = getErrorMessage(cause, 'Failed to verify clearance. Please try again.');
		} finally {
			busy = false;
		}
	}
	async function rejectUploadedClearance() {
		if (busy || data.clearance?.status !== 'requested' || rejectionReason.trim().length < 5) return;
		busy = true;
		message = '';
		try {
			await rejectClearance({
				userId: data.student.id,
				enrollmentId: data.enrollment.id,
				revision: data.enrollment.revision,
				submissionId: data.clearance.id,
				reason: rejectionReason.trim()
			});
			rejectionReason = '';
			showSuccess('Clearance returned for correction.');
			await refreshAll();
		} catch (cause) {
			message = getErrorMessage(cause, 'Could not return clearance for correction.');
		} finally {
			busy = false;
		}
	}

	async function finalize() {
		if (busy || !canFinalize || !savedGradesValid) return;
		message = '';
		success = '';
		busy = true;
		try {
			if (
				!(await showYesNo({
					title: 'Finalize grades?',
					message: `Finalize all ${rows.length} subject grades for ${data.student.name}?${incompleteCount ? ` ${incompleteCount} ${incompleteCount === 1 ? 'subject has' : 'subjects have'} no grade and will be marked as INC (Incomplete).` : ''} Grades and enrollment details will be locked. An administrator must reopen the enrollment before making corrections.`,
					warning: true,
					yesText: 'Finalize grades',
					noText: 'Cancel'
				}))
			)
				return;
			const result = await finalizeEnrollmentGrades({
				userId: data.student.id,
				enrollmentId: data.enrollment.id,
				revision: data.enrollment.revision,
				grades: rows.map((row) => ({ id: row.id, grade: row.grade }))
			});
			finalizedHere = true;
			success = result.notificationSent
				? 'Grades finalized and notification email sent.'
				: 'Grades finalized. The notification email could not be sent.';
			showSuccess(success);
			await refreshAll();
		} catch (cause) {
			message = getErrorMessage(cause, 'Failed to finalize grades. Please try again.');
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head><title>Enrollment · {data.student.name} | BPC Enrollment System</title></svelte:head>

<div class="w-full space-y-6">
	<header class="portal-page-header">
		<div class="h-1 bg-primary" aria-hidden="true"></div>
		<div class="p-5 sm:p-6">
			<div class="mb-3 flex flex-wrap items-center gap-2 text-xs font-semibold">
				<span class="flex items-center gap-2 text-primary">
					<span class="size-1.5 rounded-full bg-primary" aria-hidden="true"></span>
					{data.isCurrent ? 'Current enrollment' : 'Historical enrollment'}
				</span>
				{#if enrollmentStatus !== 'enrolled'}
					<span class="badge badge-outline badge-sm capitalize">{enrollmentStatus}</span>
				{/if}
				<div class="ml-auto flex flex-wrap items-center gap-2">
					<CORDownload
						enrollmentId={data.enrollment.id}
						status={enrollmentStatus}
						disabled={busy}
					/>
					{#if data.canDrop && enrollmentStatus === 'enrolled'}
						<button
							type="button"
							class="btn gap-2 btn-ghost text-error btn-sm"
							disabled={busy}
							onclick={openDropDialog}
						>
							<UserMinus class="size-4" aria-hidden="true" />Drop enrollment
						</button>
					{/if}
				</div>
			</div>
			<div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
				<h1 class="text-2xl font-bold wrap-break-word">{data.student.name}</h1>
				<p class="font-mono text-xs text-base-content/50">{data.student.studentId}</p>
			</div>
			<p class="mt-3 text-sm text-base-content/65">
				{data.enrollment.schoolYearStart}–{data.enrollment.schoolYearStart + 1} · {semesterLabel(
					data.enrollment.semester
				)} · Year {data.enrollment.yearLevel} · Section {data.enrollment.section}
			</p>
		</div>
		<dl
			class="grid gap-5 border-t border-base-300 bg-base-200/40 p-5 text-sm sm:grid-cols-3 sm:p-6"
		>
			<div>
				<dt class="text-xs text-base-content/50">Program</dt>
				<dd class="mt-1 font-semibold">
					{data.enrollment.curriculum.program?.name ?? data.enrollment.curriculum.programCode}
				</dd>
			</div>
			<div>
				<dt class="text-xs text-base-content/50">Curriculum</dt>
				<dd class="mt-1 font-semibold">{data.enrollment.curriculum.name}</dd>
			</div>
			<div>
				<dt class="text-xs text-base-content/50">Recorded</dt>
				<dd class="mt-1 font-semibold">
					{data.enrollment.enrolledAt
						? formatter.format(data.enrollment.enrolledAt)
						: 'Not recorded'}
				</dd>
			</div>
		</dl>
	</header>

	<EnrollmentRecordActions {data} disabled={busy} />

	{#if dropped}
		<section class="portal-panel space-y-3 p-5 sm:p-6" aria-labelledby="drop-details-heading">
			<h2 id="drop-details-heading" class="font-bold">Drop details</h2>
			<dl class="space-y-3 text-sm">
				<div>
					<dt class="text-base-content/60">Drop reason</dt>
					<dd class="font-semibold">
						{dropDetails ? dropReasonLabels[dropDetails.reason] : 'Not recorded'}
					</dd>
				</div>
				{#if dropDetails?.notes}
					<div>
						<dt class="text-base-content/60">Staff notes</dt>
						<dd class="wrap-anywhere whitespace-pre-wrap">{dropDetails.notes}</dd>
					</div>
				{/if}
			</dl>
		</section>
	{/if}

	{#if lockReason}
		<p
			class="flex items-center gap-3 rounded-xl border border-base-300 bg-base-100 p-4 text-sm text-base-content/70"
		>
			<LockKeyhole class="size-5 shrink-0" aria-hidden="true" />{lockReason}
		</p>
	{/if}
	{#if message}
		<p role="alert" class="rounded-xl border border-error/20 bg-error/10 p-4 text-sm text-error">
			{message}
		</p>
	{/if}
	{#if success}
		<p role="status" class="rounded-xl border border-success/30 bg-success/10 p-4 text-sm">
			{success}
		</p>
	{/if}

	<section class="portal-panel overflow-hidden" aria-labelledby="progress-heading">
		<div
			class="flex flex-wrap items-center justify-between gap-2 border-b border-base-300/70 px-5 py-3.5 sm:px-6"
		>
			<h2
				id="progress-heading"
				class="text-xs font-semibold tracking-wider text-base-content/55 uppercase"
			>
				Enrollment progress
			</h2>
			<span class="flex items-center gap-1.5 text-xs font-medium text-base-content/65">
				{#if finalized}
					<Check class="size-3.5 text-success" aria-hidden="true" />Grades finalized
				{:else}
					Awaiting finalization
				{/if}
			</span>
		</div>
		<div class={`grid ${finalized && (hasGradeConcerns || meetingSentAt) ? 'md:grid-cols-2' : ''}`}>
			<div class="flex flex-wrap items-center justify-between gap-3 p-5 sm:px-6">
				<div class="flex items-start gap-3">
					<ClipboardCheck class="mt-0.5 size-4 shrink-0 text-base-content/45" aria-hidden="true" />
					<div>
						<h3 class="text-sm font-semibold">Clearance</h3>
						{#if data.automatedClearanceVerificationEnabled === false}
							<p class="mt-1 text-xs text-base-content/55">
								Paper clearance must be received and verified before enrollment.
							</p>
						{:else if !clearanceVerified}
							<p class="mt-1 text-xs text-base-content/55">
								{finalized
									? data.clearance?.status === 'requested'
										? 'Review the uploaded clearance below.'
										: 'Waiting for the student to send clearance for review.'
									: 'Available after grade finalization.'}
							</p>
						{/if}
					</div>
				</div>
				{#if clearanceVerified}
					<span class="flex items-center gap-1.5 text-xs font-medium text-base-content/65">
						<Check class="size-3.5 text-success" aria-hidden="true" />Clearance verified
						{#if data.enrollment.manualClearanceVerifiedAt}
							<span>
								Paper clearance: {data.enrollment.manualClearanceVerifierName ?? 'Staff'}, {new Date(
									data.enrollment.manualClearanceVerifiedAt
								).toLocaleString()}
							</span>
						{/if}
					</span>
				{:else}
					<button
						type="button"
						class="btn gap-2 border-base-300 btn-outline btn-sm"
						disabled={busy ||
							dropped ||
							voided ||
							!finalized ||
							!data.isCurrent ||
							(data.automatedClearanceVerificationEnabled !== false &&
								(data.clearance?.status !== 'requested' ||
									!clearanceReviewable ||
									(identityReviewNeeded && !identityConfirmed)))}
						onclick={verifyClearance}
					>
						Verify clearance
					</button>
				{/if}
			</div>
			{#if !voided && !dropped && finalized && (hasGradeConcerns || meetingSentAt)}
				<div
					class="flex flex-wrap items-center justify-between gap-3 border-t border-base-300/60 p-5 sm:px-6 md:border-t-0 md:border-l"
				>
					<div class="flex min-w-0 flex-1 items-start gap-3">
						<Mail class="mt-0.5 size-4 shrink-0 text-base-content/45" aria-hidden="true" />
						<div>
							<h3 class="text-sm font-semibold">Academic follow-up</h3>
							<p class="mt-1 text-xs text-base-content/60">{gradeConcernSummary}</p>
							{#if gradeConcerns.failedCount && !followUpCompletedAt}
								<p class="mt-1 text-xs font-medium text-base-content/70">
									Complete the Registrar meeting before reenrolling.
								</p>
							{/if}
							{#if followUpCompletedAt}
								<p class="mt-1 text-xs text-base-content/50">
									Completed {formatter.format(followUpCompletedAt)}
								</p>
							{:else if meetingSentAt}
								<p class="mt-1 text-xs text-base-content/50">
									Request emailed {formatter.format(meetingSentAt)}
								</p>
							{/if}
						</div>
					</div>
					{#if followUpCompletedAt}
						<span class="flex items-center gap-1.5 text-xs font-medium text-base-content/65">
							<Check class="size-3.5 text-success" aria-hidden="true" />Follow-up completed
						</span>
					{:else if meetingSentAt}
						<div class="flex flex-wrap items-center gap-2">
							<span class="flex items-center gap-1.5 text-xs font-medium text-base-content/65">
								<Check class="size-3.5 text-success" aria-hidden="true" />Meeting request sent
							</span>
							<button
								type="button"
								class="btn gap-2 border-base-300 btn-outline btn-sm"
								disabled={busy}
								onclick={completeFollowUp}
							>
								<Check class="size-4" aria-hidden="true" />Complete follow-up
							</button>
						</div>
					{:else}
						<button
							type="button"
							class="btn gap-2 border-base-300 btn-outline btn-sm"
							disabled={busy}
							onclick={requestMeeting}
						>
							Send meeting request
						</button>
					{/if}
				</div>
			{/if}
		</div>
		{#if data.clearance && !data.enrollment.manualClearanceVerifiedAt}
			<details
				class="space-y-4 border-t border-base-300 p-5 sm:px-6"
				open={data.clearance.status === 'requested'}
			>
				<summary class="cursor-pointer text-sm font-semibold">
					Uploaded clearance review · {data.clearance.status}
				</summary>
				<div class="grid items-start gap-5 lg:grid-cols-2">
					<a
						href={resolve('/user/clearance-files/[id]', { id: data.clearance.id })}
						target="_blank"
						rel="noreferrer"
						class="block"
					>
						<img
							class="w-full rounded-lg border border-base-300"
							src={resolve('/user/clearance-files/[id]', { id: data.clearance.id })}
							alt={`${data.student.name}'s uploaded clearance`}
						/>
						<span class="mt-2 block link text-xs">Open original clearance</span>
					</a>
					<div class="space-y-3">
						<p class="text-sm font-semibold">{data.clearance.filename}</p>
						<ClearanceFindings
							report={data.clearance.report}
							showReference
							staffVerified={clearanceVerified}
						/>
						{#if data.clearance.reviewerName}
							<p class="text-xs text-base-content/65">Reviewed by {data.clearance.reviewerName}</p>
						{/if}
						{#if data.clearance.rejectionReason}
							<p class="text-sm text-error">{data.clearance.rejectionReason}</p>
						{/if}
						{#if data.automatedClearanceVerificationEnabled !== false && data.clearance.status === 'requested' && data.isCurrent && !dropped && !voided}
							{#if identityReviewNeeded}
								<div class="space-y-3 rounded-lg border border-warning/30 bg-warning/10 p-3">
									<p class="text-sm font-semibold">Manual identity verification required</p>
									<p class="text-xs">
										Compare the original clearance with the student record below. If you cannot
										confirm the name and student number, request another upload.
									</p>
									<p class="text-xs font-semibold">
										Student record: {data.student.name} · {data.student.studentId}
									</p>
									<label class="flex items-start gap-2 text-sm">
										<input
											type="checkbox"
											class="checkbox mt-0.5 checkbox-sm"
											bind:checked={identityConfirmed}
											disabled={busy}
										/>
										I checked the original clearance and confirm the student name and number match this
										record.
									</label>
								</div>
							{/if}
							<label class="block text-sm">
								Reason for correction
								<textarea
									class="textarea mt-1 w-full"
									rows="3"
									maxlength="1000"
									bind:value={rejectionReason}
									disabled={busy}></textarea>
							</label>
							<button
								type="button"
								class="btn btn-outline btn-sm"
								disabled={busy || rejectionReason.trim().length < 5}
								onclick={rejectUploadedClearance}
							>
								Request another upload
							</button>
						{/if}
					</div>
				</div>
			</details>
		{/if}
		{#if !voided && data.isCurrent && (dropped || (finalized && clearanceVerified))}
			<div
				class="flex flex-wrap items-center justify-between gap-4 border-t border-base-300 bg-base-200/35 px-5 py-4 sm:px-6"
			>
				<div>
					<p class="text-sm font-semibold">
						{dropped
							? 'Enrollment dropped'
							: enrollmentLockReason
								? 'Registrar meeting required'
								: 'Ready for the next term'}
					</p>
					<p class="mt-1 text-xs text-base-content/55">
						{dropped
							? 'Enroll again using the same term and subjects.'
							: enrollmentLockReason
								? enrollmentLockReason
								: hasGradeConcerns
									? 'Review grade concerns before enrolling.'
									: 'Grades and clearance are complete.'}
					</p>
				</div>
				{#if !enrollmentLockReason}
					<a
						class="btn gap-2 btn-primary btn-sm"
						href={resolve('/user/students/[userId]/enroll', { userId: data.student.id })}
					>
						{dropped ? 'Enroll again' : 'Enroll for next term'}<ArrowRight
							class="size-4"
							aria-hidden="true"
						/>
					</a>
				{/if}
			</div>
		{/if}
	</section>

	<section class="portal-panel overflow-hidden" aria-labelledby="enrollment-subjects-heading">
		<header
			class="flex flex-wrap items-center justify-between gap-4 border-b border-base-300 p-5 sm:p-6"
		>
			<div>
				<h2 id="enrollment-subjects-heading" class="flex items-center gap-2 font-bold">
					<BookOpen class="size-5 text-primary" aria-hidden="true" />Subjects and grades
				</h2>
				<p class="mt-1 text-sm text-base-content/60">
					{rows.length} subjects · {rows.reduce((sum, row) => sum + row.units, 0)} units
				</p>
				<p class="mt-2 text-sm">
					Semester GWA: <span class="font-semibold tabular-nums">
						{formatGrade(semesterGwa, 'Not available')}
					</span>
				</p>
				<p class="mt-1 text-xs text-base-content/50">
					Unit-weighted; excludes blank and INC grades.
				</p>
			</div>
			{#if canFinalize}
				<button
					type="button"
					class="btn btn-primary btn-sm"
					disabled={busy || !savedGradesValid}
					onclick={finalize}
				>
					<LockKeyhole class="size-4" aria-hidden="true" />
					{busy ? 'Finalizing?' : 'Finalize grades'}
				</button>
			{/if}
		</header>
		{#if canFinalize}
			<p class="border-b border-base-300 bg-base-200/40 px-5 py-3 text-sm text-base-content/70">
				Review the grades entered by teachers before finalizing.
				{#if incompleteCount > 0}
					Blank grades will be marked as INC (Incomplete).
				{/if}
			</p>
		{/if}
		{#if rows.length}
			<div class="overflow-x-auto">
				<table class="table w-full">
					<caption class="sr-only">Enrollment subjects and grades</caption>
					<thead>
						<tr>
							<th>Code</th>
							<th>Subject</th>
							<th>Teacher</th>
							<th>Source</th>
							<th>Units</th>
							<th>Grade</th>
						</tr>
					</thead>
					<tbody>
						{#each rows as subject (subject.id)}
							<tr>
								<td class="font-mono text-xs">{subject.subjectCode}</td>
								<td class="min-w-48 font-semibold">{subject.subjectName}</td>
								<td>{subject.teacherName ?? 'Unrecorded'}</td>
								<td>
									<span class="text-xs text-base-content/55">
										{subject.source === 'curriculum' ? 'Curriculum' : 'Extra'}
									</span>
								</td>
								<td>{subject.units}</td>
								<td>
									{formatSubjectGrade(subject, finalized ? 'INC (Incomplete)' : 'No grade')}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{:else}
			<p class="p-5 text-sm text-base-content/60">No subjects recorded for this enrollment.</p>
		{/if}
	</section>
</div>

<dialog
	bind:this={dropDialog}
	class="portal-dialog modal"
	aria-labelledby="drop-enrollment-title"
	aria-describedby="drop-enrollment-description"
	oncancel={(event) => {
		if (busy) event.preventDefault();
	}}
>
	<div class="popup-accent-panel portal-dialog-panel modal-box max-w-lg overflow-hidden p-0">
		<form class="portal-dialog-form" onsubmit={drop}>
			<header class="portal-dialog-header">
				<div>
					<h2 id="drop-enrollment-title" class="portal-dialog-title">Drop enrollment</h2>
					<p id="drop-enrollment-description" class="portal-dialog-description">
						Drop this enrollment for {data.student.name}. Their subjects and grades will stay in
						history, and the student will be notified.
					</p>
				</div>
			</header>
			<div class="portal-dialog-body">
				<fieldset disabled={busy} class="space-y-4">
					<label class="block space-y-2">
						<span class="text-sm font-semibold">Drop reason</span>
						<select class="select w-full bg-base-200" bind:value={dropReason} required>
							<option value="" disabled>Choose a reason</option>
							{#each Object.entries(dropReasonLabels) as [value, label] (value)}
								<option {value}>{label}</option>
							{/each}
						</select>
					</label>
					<label class="block space-y-2">
						<span class="text-sm font-semibold">Staff notes (optional)</span>
						<textarea
							class="textarea w-full bg-base-200"
							bind:value={dropNotes}
							maxlength="1000"
							rows="3"></textarea>
						<span class="block text-xs text-base-content/60">
							Visible to authorized staff only.
						</span>
					</label>
				</fieldset>
				{#if dropError}
					<p role="alert" class="mt-3 text-sm text-error">{dropError}</p>
				{/if}
			</div>
			<footer class="portal-dialog-footer">
				<button
					type="button"
					class="btn btn-outline"
					disabled={busy}
					onclick={() => dropDialog.close()}
				>
					Cancel
				</button>
				<button type="submit" class="btn btn-error" disabled={busy || !dropReason}>
					{busy ? 'Dropping…' : 'Drop enrollment'}
				</button>
			</footer>
		</form>
	</div>
</dialog>
