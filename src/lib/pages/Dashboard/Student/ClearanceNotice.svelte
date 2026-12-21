<script lang="ts">
	import { ArrowRight, ClipboardCheck } from '@lucide/svelte';
	import { resolve } from '$app/paths';
	import { getStudentClearance } from '#lib/actions/clearance.remote.js';
	import {
		clearanceCanSubmit,
		clearanceNeedsIdentityReview,
		hasCurrentClearanceChecks
	} from '#lib/clearance/report.js';

	import { hasIdentityAreas } from '#lib/clearance/definition.js';
	const progress = getStudentClearance();
	const current = $derived(progress.current?.current);
	const submission = $derived(progress.current?.submission);
	const notice = $derived.by(() => {
		const enrollmentRequest = progress.current?.enrollmentRequest;
		if (enrollmentRequest?.eligible)
			return enrollmentRequest.request?.programCode
				? {
						title: 'Enrollment request sent',
						detail: 'The Registrar will review your requested program.',
						action: 'View enrollment',
						waiting: true
					}
				: {
						title: current?.submittedClearance ? 'Clearance verified' : 'Choose your program',
						detail: 'Open Enrollment to choose a program and send your request.',
						action: 'Go to enrollment',
						waiting: false
					};
		if (!current?.finalizedGrades || ['dropped', 'voided'].includes(current.status)) return null;
		if (current.submittedClearance) return null;
		if (progress.current?.automatedClearanceVerificationEnabled === false)
			return {
				title: 'Submit your paper clearance',
				detail:
					'Bring your completed clearance to the Registrar. Staff must verify it before your next enrollment.',
				action: 'View clearance status',
				waiting: false
			};
		const currentChecks = !submission || hasCurrentClearanceChecks(submission.report);
		if (submission?.status === 'requested' && currentChecks)
			return {
				title: 'Clearance sent for review',
				detail:
					'The Registrar is reviewing your clearance. Check back to enroll once it is verified.',
				action: 'View clearance status',
				waiting: true
			};
		if (
			!progress.current?.template?.definition ||
			(progress.current?.personalInfoVerificationEnabled !== false &&
				!hasIdentityAreas(progress.current.template.definition))
		)
			return {
				title: 'Clearance upload is not available yet',
				detail:
					'Your grades are finalized. Contact the Registrar about the clearance form before requesting your next enrollment.',
				action: 'View clearance status',
				waiting: true
			};
		if (submission?.status === 'ready' && clearanceCanSubmit(submission.report)) {
			if (clearanceNeedsIdentityReview(submission.report))
				return {
					title: 'Identity review needed',
					detail: 'Send your clearance so the Registrar can verify your name and student number.',
					action: 'Request review',
					waiting: false
				};
			return {
				title: 'Your clearance is ready',
				detail:
					'Your upload passed the checks. Send your clearance to the Registrar for verification.',
				action: 'Send for review',
				waiting: false
			};
		}
		if (submission)
			return {
				title: 'Upload your clearance again',
				detail:
					'Your clearance needs an update before your next enrollment. Open Enrollment to review the feedback and upload a completed, clear copy.',
				action: 'Review clearance',
				waiting: false
			};
		return {
			title: 'Complete your clearance for next enrollment',
			detail: 'Download your form, complete the office requirements, and upload it for review.',
			action: 'Open clearance',
			waiting: false
		};
	});
</script>

{#if notice && !progress.error}
	<section
		class="portal-panel border-primary/25 bg-primary/5 p-5 sm:p-6"
		aria-label="Clearance reminder"
	>
		<div class="flex flex-col gap-4 sm:flex-row sm:items-center">
			<div class="flex min-w-0 flex-1 items-start gap-3">
				<span
					class="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
				>
					<ClipboardCheck size={21} aria-hidden="true" />
				</span>
				<div class="min-w-0">
					<p class="text-xs font-semibold text-primary">
						{notice.waiting ? 'CLEARANCE UPDATE' : 'NEXT ENROLLMENT'}
					</p>
					<h2 class="mt-1 text-base font-bold">{notice.title}</h2>
					<p class="mt-1 max-w-2xl text-sm leading-relaxed text-base-content/70">{notice.detail}</p>
				</div>
			</div>
			<a href={`${resolve('/user/enrollment')}#clearance`} class="btn shrink-0 btn-primary btn-sm">
				{notice.action}<ArrowRight size={15} aria-hidden="true" />
			</a>
		</div>
	</section>
{/if}
