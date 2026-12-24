<script lang="ts">
	import {
		getStudentClearance,
		requestEnrollment,
		sendClearanceForReview,
		uploadClearance
	} from '#lib/actions/clearance.remote.js';
	import { getStudentDocuments } from '#lib/actions/documents.remote.js';
	import BorderEditor from '#lib/clearance/BorderEditor.svelte';
	import { UNIT_CORNERS, validCorners, type Corners } from '#lib/clearance/clearance.js';
	import ClearanceFindings from '#lib/clearance/ClearanceFindings.svelte';
	import { CLEARANCE_CLIENT_TIMEOUT_MS, withDeadline } from '#lib/clearance/deadline.js';
	import { clearanceTermFromEnrollment, getTemplateSetupIssue } from '#lib/clearance/definition.js';
	import {
		clearanceCanSubmit,
		clearanceNeedsIdentityReview,
		hasCurrentClearanceChecks,
		type ClearanceReport
	} from '#lib/clearance/report.js';
	import { getErrorMessage } from '#lib/errors.js';
	import { resolve } from '$app/paths';
	import { ArrowRight, ClipboardCheck, Download, FileImage, Upload } from '@lucide/svelte';
	import { isHttpError } from '@sveltejs/kit';
	import { onDestroy } from 'svelte';
	const progress = getStudentClearance();
	const documents = getStudentDocuments();
	const documentBlock = $derived(documents.current?.uploadBlock);
	let image = $state(''),
		corners = $state<Corners>(structuredClone(UNIT_CORNERS));
	let aligning = $state(false);
	let detection = $state<'found' | 'missing' | null>(null);
	let loading = $state(false),
		busy = $state(false),
		drawing = $state(false),
		dragging = $state(false);
	let report = $state<ClearanceReport>(),
		message = $state('');
	let input = $state<HTMLInputElement>();
	let replacing = $state(false);
	let needsStatusRefresh = $state(false);
	const lifetime = new AbortController();
	onDestroy(() => lifetime.abort());
	const current = $derived(progress.current?.current);
	const enrollmentRequest = $derived(progress.current?.enrollmentRequest);
	const requested = $derived(!!enrollmentRequest?.request?.programCode);
	let programCode = $state('');
	const submission = $derived(progress.current?.submission);
	const template = $derived(progress.current?.template);
	const verified = $derived(
		current?.status === 'completed' && current.finalizedGrades && current.submittedClearance
	);
	const downloadUrl = $derived(
		current?.finalizedGrades &&
			!['dropped', 'voided'].includes(current.status) &&
			!current.submittedClearance &&
			template?.definition?.personalFields?.some((area) => area.field === 'studentNumber')
			? `${resolve('/user/clearance-template')}?${new URLSearchParams({
					enrollmentId: current.id,
					revision: template.revision
				})}`
			: null
	);
	const automatedClearanceVerificationEnabled = $derived(
		progress.current?.automatedClearanceVerificationEnabled !== false
	);
	const term = $derived(current ? clearanceTermFromEnrollment(current) : null);
	const templateSetupIssue = $derived(
		getTemplateSetupIssue(
			template?.definition,
			progress.current?.personalInfoVerificationEnabled !== false
		)
	);
	const templateReady = $derived(!templateSetupIssue);
	const currentChecks = $derived(!submission || hasCurrentClearanceChecks(submission.report));
	const allowed = $derived(
		!!current?.finalizedGrades &&
			!['dropped', 'voided'].includes(current.status) &&
			!current.submittedClearance &&
			(!['requested', 'verified'].includes(submission?.status ?? '') ||
				(submission?.status === 'requested' && !currentChecks))
	);
	const ready = $derived(submission?.status === 'ready' && clearanceCanSubmit(submission.report));
	const identityReviewNeeded = $derived(
		!!submission && clearanceNeedsIdentityReview(submission.report)
	);
	const statusLabel = $derived(
		requested
			? 'Enrollment requested'
			: current?.status === 'dropped'
				? 'Dropped'
				: current?.submittedClearance || submission?.status === 'verified'
					? 'Verified by staff'
					: submission?.status === 'requested' && currentChecks
						? 'Awaiting review'
						: !current?.finalizedGrades
							? 'Awaiting grades'
							: ready
								? identityReviewNeeded
									? 'Identity review needed'
									: 'Ready for review'
								: submission
									? 'Upload needed'
									: 'Not uploaded'
	);
	function cancelReplacement() {
		replacing = false;
		image = '';
		report = undefined;
		message = '';
		if (input) input.value = '';
	}
	async function open(event: Event) {
		const file = (event.currentTarget as HTMLInputElement).files?.[0];
		image = '';
		report = undefined;
		message = '';
		if (!file) return;
		loading = true;
		try {
			const p = await import('#lib/clearance/scan.client.js');
			const source = await p.loadUpload(file),
				found = p.detectBorder(source);
			image = source.toDataURL('image/jpeg', 0.95);
			corners = structuredClone(found ?? UNIT_CORNERS);
			drawing = !found;
			detection = found ? 'found' : 'missing';
		} catch (cause) {
			message = getErrorMessage(cause, 'Could not open clearance image.');
			if (input) input.value = '';
		} finally {
			loading = false;
		}
	}
	async function sendForReview() {
		if (
			!submission ||
			needsStatusRefresh ||
			busy ||
			loading ||
			aligning ||
			!documents.current ||
			documents.error ||
			documentBlock
		)
			return;
		busy = true;
		message = '';
		try {
			await sendClearanceForReview({ submissionId: submission.id });
		} catch (cause) {
			message = getErrorMessage(cause, 'Could not send clearance for review.');
		} finally {
			busy = false;
		}
	}
	async function enroll() {
		if (
			!enrollmentRequest?.eligible ||
			requested ||
			!programCode ||
			busy ||
			(verified && documentBlock)
		)
			return;
		busy = true;
		message = '';
		try {
			await requestEnrollment({ programCode });
		} catch (cause) {
			message = getErrorMessage(cause, 'Could not request enrollment.');
		} finally {
			busy = false;
		}
	}
</script>

{#snippet downloadForm()}
	{#if downloadUrl}
		<div class="flex flex-wrap items-center gap-3">
			<a class="btn btn-outline btn-sm" href={downloadUrl} download>
				<Download size={16} aria-hidden="true" />
				Download clearance
			</a>
			<p class="text-sm text-base-content/65">
				Print the form with your student number and current term filled in. Complete the office
				requirements.
			</p>
		</div>
	{/if}
{/snippet}

{#snippet enrollmentAction()}
	{#if enrollmentRequest?.eligible}
		{#if requested}
			<p role="status" class="text-sm text-success">
				Enrollment request sent for {enrollmentRequest.request?.programCode}. The Registrar will
				review it.
			</p>
		{:else}
			{#if verified}
				<p class="text-sm text-success">
					Clearance verified. Choose a program for your next enrollment.
				</p>
			{/if}
			{#if verified && documentBlock}
				<p role="alert" class="text-sm">
					{documentBlock}
					<a class="link font-semibold" href="#required-documents">Upload required documents</a>
				</p>
			{:else if verified && documents.error}
				<p role="alert" class="text-sm text-error">
					Could not check required documents. Refresh before requesting enrollment.
				</p>
			{/if}
			<div class="block max-w-md space-y-2 text-sm font-semibold">
				<label for="request-program" class="block">Program</label>
				<select id="request-program" class="select w-full" bind:value={programCode} disabled={busy}>
					<option value="" disabled>Choose a program</option>
					{#each enrollmentRequest.programs as program (program.code)}
						<option value={program.code}>{program.code} — {program.name}</option>
					{/each}
				</select>
			</div>
			{#if !enrollmentRequest.programs.length}
				<p class="text-sm text-base-content/65">
					No programs are available for requests. Contact the Registrar.
				</p>
			{/if}
			<button
				type="button"
				class="btn btn-primary btn-sm"
				disabled={busy ||
					!programCode ||
					(verified && (!documents.current || !!documents.error || !!documentBlock))}
				onclick={enroll}
			>
				Request enrollment
				<ArrowRight size={15} aria-hidden="true" />
			</button>
		{/if}
	{/if}
{/snippet}

{#if !automatedClearanceVerificationEnabled}
	<section
		id="clearance"
		class="portal-panel space-y-3 p-5 sm:p-6"
		aria-label="Clearance and enrollment request"
	>
		<h2 class="text-lg font-bold">
			{!current || current.status === 'dropped' || verified
				? 'Enrollment request'
				: 'Paper clearance'}
		</h2>
		{#if enrollmentRequest?.eligible}
			{@render enrollmentAction()}
		{:else if current && current.status !== 'dropped'}
			{@render downloadForm()}
			<p class="text-sm text-base-content/65">
				Bring your completed paper clearance to the Registrar for verification.
			</p>
		{/if}
		{#if message}
			<p role="status" class="text-sm">{message}</p>
		{/if}
	</section>
{:else}
	<section
		id="clearance"
		class="portal-panel scroll-mt-6 overflow-hidden"
		aria-label="Clearance and enrollment request"
		aria-busy={busy || loading || aligning}
	>
		<header class="flex flex-wrap items-start gap-3 border-b border-base-300 p-5 sm:p-6">
			<span class="rounded-xl bg-primary/10 p-2.5 text-primary">
				<ClipboardCheck size={23} aria-hidden="true" />
			</span>
			<div class="min-w-0 flex-1 basis-52">
				<h2 class="text-lg font-bold">
					{!current || current.status === 'dropped'
						? 'Enrollment request'
						: 'Clearance and next enrollment'}
				</h2>
				{#if current && current.status !== 'dropped'}
					<p class="mt-1 text-sm text-base-content/65">
						Get your clearance verified by the Registrar before enrolling.
					</p>
				{/if}
			</div>
			{#if current}
				<span class="badge badge-outline text-xs">{statusLabel}</span>
			{/if}
		</header>
		<div class="space-y-5 p-5 sm:p-6">
			{#if progress.error}
				<p role="alert" class="text-sm text-error">
					Could not load clearance status. Refresh and try again.
				</p>
			{:else if !progress.current}
				<p role="status" class="text-sm">Loading clearance status…</p>
			{:else if !current || current.status === 'dropped'}
				{@render enrollmentAction()}
			{:else}
				<ol class="grid gap-2 sm:grid-cols-3" aria-label="Enrollment progress">
					{#each [{ title: 'Download and upload', detail: 'Complete all office requirements', done: !!submission && currentChecks && ['ready', 'requested', 'verified'].includes(submission.status) }, { title: 'Registrar review', detail: 'Send your clearance for verification', done: verified }, { title: 'Request enrollment', detail: 'Choose your program', done: requested }] as step, i (step.title)}
						<li
							class={`flex items-start gap-3 rounded-xl border p-3 ${step.done ? 'border-primary/20 bg-primary/5' : 'border-base-300'}`}
						>
							<span
								class={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold ${step.done ? 'bg-primary text-primary-content' : 'bg-base-200 text-base-content/60'}`}
							>
								{step.done ? '✓' : i + 1}
							</span>
							<div>
								<p class="text-xs font-semibold">{step.title}</p>
								<p class="mt-1 text-xs text-base-content/60">{step.detail}</p>
							</div>
						</li>
					{/each}
				</ol>
				{@render downloadForm()}
				{#if !current.finalizedGrades}
					<p class="rounded-xl bg-base-200/60 p-4 text-sm text-base-content/65">
						Wait for staff to finalize your grades before uploading clearance.
					</p>
				{/if}

				{#if submission}
					<div class="space-y-2 rounded-xl border border-base-300 p-4">
						<p class="flex items-center gap-2 text-xs font-semibold text-base-content/60">
							<FileImage size={16} aria-hidden="true" />SAVED CLEARANCE
						</p>
						<p class="text-sm font-semibold break-all">{submission.filename}</p>
						<a
							class="link text-sm"
							href={resolve('/user/clearance-files/[id]', { id: submission.id })}
							target="_blank"
							rel="noreferrer"
						>
							View saved clearance
						</a>
						{#if ready && allowed && !replacing}
							<button
								type="button"
								class="btn btn-ghost btn-sm"
								disabled={busy || loading || aligning}
								onclick={() => (replacing = true)}
							>
								Replace saved clearance
							</button>
						{/if}
						{#if submission.rejectionReason}
							<p role="alert" class="text-sm text-error">
								Correction requested: {submission.rejectionReason}
							</p>
						{/if}
						{#if submission.status === 'invalidated'}
							<p class="text-sm text-warning">
								Grades or enrollment changed. Upload clearance again after grades are finalized.
							</p>
						{/if}
						{#if submission.status === 'requested' && currentChecks}
							<p role="status" class="text-sm">Your clearance is awaiting Registrar review.</p>
						{/if}
					</div>
				{/if}
				{#if allowed && templateReady && template && (!ready || replacing)}
					<form
						{...uploadClearance.enhance(async (form) => {
							if (
								busy ||
								needsStatusRefresh ||
								loading ||
								aligning ||
								drawing ||
								dragging ||
								!image ||
								!validCorners(corners)
							)
								return;
							busy = true;
							message = '';
							report = undefined;
							try {
								if (
									await withDeadline(
										() => form.submit(),
										CLEARANCE_CLIENT_TIMEOUT_MS,
										lifetime.signal
									)
								) {
									report = form.result?.report ?? undefined;
									if (form.result?.success) {
										image = '';
										replacing = false;
										form.element.reset();
										message =
											report && clearanceNeedsIdentityReview(report)
												? 'Clearance saved. Send it for review so the Registrar can verify your name or number.'
												: 'Clearance checks passed. Send your saved clearance for Registrar review.';
									} else if (form.result && 'failure' in form.result) {
										const failure = form.result.failure;
										message = `${failure.message} Reference: ${failure.code}.`;
										needsStatusRefresh = failure.refreshRequired;
									} else
										message =
											'Clearance did not pass all checks. Review the findings and upload a clearer or completed form.';
								} else message = 'Check the selected image and outline.';
							} catch (cause) {
								if (lifetime.signal.aborted) return;
								if (
									(cause instanceof Error && cause.name === 'TimeoutError') ||
									isHttpError(cause, 408)
								) {
									needsStatusRefresh = true;
									message =
										'Clearance checking is taking too long. Its saved status is unknown. Refresh clearance status before uploading again.';
								} else if (isHttpError(cause, 413)) {
									message =
										'The server rejected the upload size. Try a smaller JPG, PNG or WebP image, or contact the Registrar. Reference: CLR-SIZE.';
								} else if (isHttpError(cause) && cause.status < 500) {
									message = getErrorMessage(cause, 'Check your image and try again.');
								} else {
									needsStatusRefresh = true;
									message =
										'No clearance result was received. Check your connection and refresh clearance status before uploading again. Reference: CLR-CONNECTION.';
								}
							} finally {
								busy = false;
							}
						})}
						enctype="multipart/form-data"
						class="space-y-4 rounded-xl border border-base-300 p-4 sm:p-5"
					>
						<input {...uploadClearance.fields.enrollmentId.as('hidden', current.id)} />
						<input {...uploadClearance.fields.revision.as('hidden', String(current.revision))} />
						<input {...uploadClearance.fields.templateRevision.as('hidden', template.revision)} />
						<input {...uploadClearance.fields.corners.as('hidden', JSON.stringify(corners))} />
						<div class="flex items-start gap-3">
							<Upload size={20} class="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
							<div>
								<h3 class="text-sm font-bold">
									{replacing ? 'Replace your clearance' : 'Upload your completed clearance'}
								</h3>
								<p class="mt-1 text-xs leading-relaxed text-base-content/65">
									Use the clearance form for Semester {term?.semester}, SY {term?.schoolYear}. Make
									sure every required office has checked Cleared and signed or stamped your form.
								</p>
							</div>
						</div>
						<label class="block space-y-2 text-sm font-semibold">
							Upload clearance
							<input
								{...uploadClearance.fields.file.as('file')}
								bind:this={input}
								accept="image/jpeg,image/png,image/webp"
								class="file-input w-full"
								aria-describedby="student-clearance-file-help"
								disabled={busy || loading || aligning}
								onchange={open}
							/>
						</label>
						<p id="student-clearance-file-help" class="text-xs text-base-content/65">
							JPG, PNG or WebP up to 10 MiB. Include all office marks and keep the form border
							visible. Only the name and student-number crops are sent to the configured AI provider
							for recognition; they are compared with your student record.
						</p>
						{#if loading}
							<p role="status" class="flex items-center gap-2 text-sm">
								<span class="loading loading-xs loading-spinner" aria-hidden="true"></span>
								Preparing image…
							</p>
						{/if}
						{#if image}
							<div class="space-y-3">
								<p class="text-xs font-semibold">
									Check the outline covers your complete clearance. Adjust only if needed.
								</p>
								<BorderEditor
									src={image}
									{template}
									{detection}
									bind:detecting={aligning}
									bind:corners
									bind:drawing
									bind:dragging
									onchange={() => {
										report = undefined;
										detection = null;
									}}
									disabled={busy || loading || aligning}
								/>
							</div>
						{/if}
						<div class="flex flex-wrap items-center gap-3 border-t border-base-300 pt-4">
							{#if replacing}
								<button
									type="button"
									class="btn btn-ghost btn-sm"
									disabled={busy || loading || aligning}
									onclick={cancelReplacement}
								>
									Cancel replacement
								</button>
							{/if}
							<button
								type="submit"
								class="btn btn-primary btn-sm"
								disabled={busy ||
									needsStatusRefresh ||
									loading ||
									aligning ||
									!image ||
									drawing ||
									dragging ||
									!validCorners(corners)}
							>
								{#if busy}
									<span class="loading loading-xs loading-spinner" aria-hidden="true"></span>
								{/if}
								{busy ? 'Checking clearance…' : 'Check and save clearance'}
							</button>
						</div>
					</form>
				{:else if allowed && !templateReady}
					<p class="text-sm text-warning" role="status">
						{templateSetupIssue?.message} Reference: {templateSetupIssue?.code}.
					</p>
				{/if}
				{#if ready}
					{#if documentBlock}
						<p role="alert" class="rounded-xl bg-warning/10 p-4 text-sm">
							{documentBlock}
							<a class="link font-semibold" href="#required-documents">Upload required documents</a>
						</p>
					{:else if documents.error}
						<p role="alert" class="text-sm text-error">
							Could not check required documents. Refresh before sending your clearance for review.
						</p>
					{/if}
					<div
						class="flex flex-col gap-4 rounded-xl border border-primary/20 bg-primary/5 p-4 sm:flex-row sm:items-center sm:justify-between"
					>
						<div>
							<h3 class="text-sm font-bold">
								{identityReviewNeeded
									? 'Manual identity review needed'
									: 'Ready for Registrar review'}
							</h3>
							<p class="mt-1 text-xs text-base-content/70">
								{identityReviewNeeded
									? 'Send your clearance so the Registrar can check your name and student number.'
									: 'Send your clearance for verification to unlock enrollment.'}
							</p>
						</div>
						<button
							type="button"
							class="btn shrink-0 btn-primary btn-sm"
							disabled={busy ||
								needsStatusRefresh ||
								!documents.current ||
								!!documents.error ||
								!!documentBlock ||
								loading ||
								aligning ||
								!!image ||
								(!!report && !clearanceCanSubmit(report))}
							onclick={sendForReview}
						>
							Send for review
							<ArrowRight size={15} aria-hidden="true" />
						</button>
					</div>
				{/if}
				{@render enrollmentAction()}
				{#if report}
					<ClearanceFindings {report} staffVerified={submission?.status === 'verified'} />
				{:else if submission && !image && !loading}
					<details class="rounded-xl border border-base-300 p-4" open>
						<summary class="cursor-pointer text-sm font-semibold">
							Saved clearance check results
						</summary>
						<p class="mt-3 text-xs text-base-content/65">
							These results belong to your previously saved clearance, not a new upload.
						</p>
						<div class="mt-3">
							<ClearanceFindings
								report={submission.report}
								staffVerified={submission.status === 'verified'}
							/>
						</div>
					</details>
				{:else if image && !loading}
					<p class="text-xs text-base-content/65">
						No check results for this selected image yet. Choose Check and save clearance to
						validate it.
					</p>
				{/if}
			{/if}
			{#if message}
				<p role="status" class="rounded-xl bg-base-200/60 p-4 text-sm">{message}</p>
			{/if}
			{#if needsStatusRefresh}
				<button
					type="button"
					class="btn btn-outline btn-sm"
					onclick={() => window.location.reload()}
				>
					Refresh clearance status
				</button>
			{/if}
		</div>
	</section>
{/if}
