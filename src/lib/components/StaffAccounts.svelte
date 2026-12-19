<script lang="ts">
	import {
		showError,
		showLoading,
		showSuccess,
		showYesNo
	} from '#lib/components/Popup/Popup.svelte.js';

	import CatalogPage from '#lib/components/Catalog/CatalogPage.svelte';
	import CatalogToolbar from '#lib/components/Catalog/CatalogToolbar.svelte';
	import Dropdown from '#lib/components/Dropdown/Dropdown.svelte';
	import RevokeSessionsAction from '#lib/components/RevokeSessionsAction.svelte';
	import { filterUserSchema } from '#lib/schema.js';
	import { getErrorMessage } from '#lib/errors.js';
	import { refreshAll } from '$app/navigation';
	import { tick } from 'svelte';
	import {
		Ellipsis,
		Mail,
		MailCheck,
		Pencil,
		Plus,
		Trash2,
		UserPlus,
		UserCheck,
		UserRoundX,
		X
	} from '@lucide/svelte';
	import {
		createAdmin,
		createRegistrar,
		createTeacher,
		updateAdmin,
		updateRegistrar,
		updateTeacher,
		deleteAdmin,
		deleteRegistrar,
		deleteTeacher,
		resendMagicLink,
		setAdminDisabled,
		setRegistrarDisabled,
		setTeacherDisabled
	} from '#lib/actions/user.remote.js';

	import { Role, roleLabels } from '#lib/Roles.js';
	import type { loadStaffAccounts } from '#lib/server/staff-accounts.js';
	let { data }: { data: Awaited<ReturnType<typeof loadStaffAccounts>> } = $props();
	const actions = {
		[Role.ADMIN]: [createAdmin, updateAdmin, deleteAdmin, setAdminDisabled],
		[Role.REGISTRAR]: [createRegistrar, updateRegistrar, deleteRegistrar, setRegistrarDisabled],
		[Role.TEACHER]: [createTeacher, updateTeacher, deleteTeacher, setTeacherDisabled]
	} as const;
	const label = $derived(roleLabels[data.managedRole]);
	const noun = $derived(label.toLowerCase());
	const pluralLabel = $derived(`${label}s`);
	const [createStaff, updateStaff, deleteStaff, setStaffDisabled] = $derived(
		actions[data.managedRole]
	);

	const accounts = $derived(data.users);
	let staffDialog: HTMLDialogElement;
	type StaffInformation = {
		name: string;
		firstName: string;
		middleName: string;
		lastName: string;
		email: string;
	};
	let editingStaffId = $state<string | null>(null);
	let original = $state<StaffInformation | null>(null);
	let firstName = $state(''),
		middleName = $state(''),
		lastName = $state(''),
		email = $state('');
	let saved = $state(false);
	let createMessage = $state('');
	const dirty = $derived(
		!original ||
			firstName.trim() !== original.firstName.trim() ||
			middleName.trim() !== original.middleName.trim() ||
			lastName.trim() !== original.lastName.trim() ||
			email.trim().toLowerCase() !== original.email.trim().toLowerCase()
	);
	let creating = $state(false);
	let resendingEmail = $state<string | null>(null);
	let changingAccess = $state(false);
	let deleting = $state(false);

	async function removeStaff(staff: { id: string; name: string }) {
		if (deleting || changingAccess || resendingEmail) return;
		deleting = true;
		let deleted = false;
		try {
			if (
				!(await showYesNo({
					title: `Delete ${noun} account?`,
					message: `Permanently delete ${staff.name}'s account? They will be signed out and lose access. Student enrollments, subjects, grades, and notifications will be kept.`,
					warning: true,
					hintText: 'This cannot be undone. Use Disable account to suspend access temporarily.',
					yesText: 'Delete account',
					noText: 'Cancel'
				}))
			)
				return;
			showLoading(`Deleting ${noun}...`);
			await deleteStaff({ userId: staff.id });
			deleted = true;
			await refreshAll();
			showSuccess(`${label} account deleted.`);
		} catch (cause) {
			showError(
				getErrorMessage(
					cause,
					deleted
						? `${label} deleted. Refresh the list to continue.`
						: `Failed to delete ${noun}. Please try again.`
				)
			);
		} finally {
			deleting = false;
		}
	}

	async function changeAccess(staff: { id: string; name: string; banned: boolean | null }) {
		if (deleting || changingAccess || resendingEmail) return;
		changingAccess = true;
		const disabled = !staff.banned;
		let updated = false;
		try {
			if (
				!(await showYesNo({
					title: disabled ? `Disable ${noun} account?` : `Enable ${noun} account?`,
					message: disabled
						? `Disable ${staff.name}'s access? They will be signed out and cannot sign in until re-enabled. Their account and activity history will be kept.`
						: `Restore ${staff.name}'s access? They can sign in again.`,
					warning: disabled,
					hintText: disabled ? 'You can enable this account again at any time.' : '',
					yesText: disabled ? 'Disable account' : 'Enable account',
					noText: 'Cancel'
				}))
			)
				return;
			showLoading(disabled ? `Disabling ${noun}...` : `Enabling ${noun}...`);
			await setStaffDisabled({ userId: staff.id, disabled });
			updated = true;
			await refreshAll();
			showSuccess(disabled ? `${label} account disabled.` : `${label} account enabled.`);
		} catch (cause) {
			showError(
				getErrorMessage(
					cause,
					updated
						? `${label} access updated. Refresh the list to continue.`
						: `Failed to update ${noun} access. Please try again.`
				)
			);
		} finally {
			changingAccess = false;
		}
	}

	function openStaffPopup(staff?: StaffInformation & { id: string }) {
		if (creating || deleting || changingAccess || resendingEmail) return;
		editingStaffId = staff?.id ?? null;
		original = staff
			? {
					name: staff.name,
					firstName: staff.firstName,
					middleName: staff.middleName,
					lastName: staff.lastName,
					email: staff.email
				}
			: null;
		firstName = staff?.firstName ?? '';
		middleName = staff?.middleName ?? '';
		lastName = staff?.lastName ?? '';
		email = staff?.email ?? '';
		saved = false;
		createMessage = '';
		staffDialog.showModal();
	}

	async function saveStaff(event: SubmitEvent) {
		event.preventDefault();
		if (creating || saved) return;
		const form = event.currentTarget as HTMLFormElement;
		const formEmail = new FormData(form).get('email');
		if (typeof formEmail === 'string') email = formEmail;
		if (!dirty) return;
		creating = true;
		createMessage = '';
		const fields = { firstName, middleName, lastName, email };
		let invitationSent = true;
		const invitationWarning = {
			tone: 'warning' as const,
			title: `${label} account created; email not sent`,
			message: `The ${noun} account was created successfully, but the account setup email could not be sent.`,
			hintText:
				'Do not create the account again. Use Resend setup link from the account actions to try again.'
		};
		try {
			if (editingStaffId && original) {
				if (
					email.trim().toLowerCase() !== original.email.trim().toLowerCase() &&
					!(await showYesNo({
						title: `Change ${noun} email?`,
						message: `This changes the ${noun}’s sign-in email and signs them out of all sessions. Existing account setup and password reset links will stop working. Email verification will be reset. No new setup email will be sent automatically.`,
						warning: true,
						yesText: 'Save changes',
						noText: 'Cancel'
					}))
				)
					return;
				await updateStaff({ userId: editingStaffId, ...fields, original: { ...original } });
			} else {
				const result = await createStaff(fields);
				invitationSent = result.invitationSent;
				firstName = middleName = lastName = email = '';
			}
			saved = true;
			if (editingStaffId) staffDialog.close();
			await refreshAll();
			if (!invitationSent) {
				showError(invitationWarning);
				return;
			}
			if (editingStaffId) showSuccess(`${label} information updated successfully.`);
			else createMessage = `${label} account created successfully.`;
		} catch (cause) {
			if (saved && !invitationSent) {
				showError({
					...invitationWarning,
					hintText:
						'The list could not refresh. Reload the page to find the saved account, then use Resend setup link. Do not create the account again.'
				});
				return;
			}
			showError({
				title: saved
					? `${label} saved`
					: editingStaffId
						? `Unable to update ${noun}`
						: `Unable to create ${noun}`,
				message: saved
					? `${label} saved, but the list could not refresh. Reload the page to see the latest information.`
					: getErrorMessage(
							cause,
							editingStaffId
								? `Failed to update ${noun}. Please try again.`
								: `Failed to create ${noun}. Please try again.`
						)
			});
		} finally {
			creating = false;
			if (!editingStaffId && saved) {
				saved = false;
				await tick();
				form.querySelector<HTMLInputElement>('input[name="firstName"]')?.focus();
			}
		}
	}

	async function resend(email: string) {
		if (deleting || resendingEmail || changingAccess) return;
		resendingEmail = email;
		showLoading();

		await resendMagicLink({ email })
			.then(() => {
				showSuccess('Verification email sent successfully');
			})
			.catch((error) => {
				showError(getErrorMessage(error, 'Failed to send verification email'));
			})
			.finally(() => {
				resendingEmail = null;
			});
	}
</script>

<CatalogPage
	title={pluralLabel}
	description={`Manage and maintain ${noun} accounts and access`}
	total={data.total}
	itemLabel={noun + 's'}
>
	{#snippet toolbar()}
		<CatalogToolbar
			search={data.search}
			placeholder="Search by name, account ID or email..."
			searchLabel={`Search ${noun}s`}
			filterSchema={filterUserSchema}
			filters={data.filters}
		>
			<button
				type="button"
				class="btn gap-2 bg-primary text-primary-content btn-sm hover:bg-primary/80"
				onclick={() => openStaffPopup()}
			>
				<Plus class="h-4 w-4" />
				New {label}
			</button>
		</CatalogToolbar>
	{/snippet}
	{#snippet header()}
		<tr
			class="border-b border-base-300 bg-base-200 text-[11px] font-extrabold tracking-wider text-base-content/60 uppercase"
		>
			<th class="py-4 pl-5">{label}</th>
			<th>Verification</th>
			<th>Access</th>
			<th class="pr-5 text-right">Actions</th>
		</tr>
	{/snippet}

	{#each accounts as staff (staff.id)}
		<tr class="border-b border-base-200 transition-colors last:border-0 hover:bg-base-200/80">
			<!-- Staff -->
			<td class="py-4 pl-5">
				<div class="flex items-center gap-3">
					<div
						class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 font-bold text-primary"
					>
						{staff.name.charAt(0)}
					</div>

					<div class="min-w-0">
						<p class="truncate font-bold text-base-content">
							{staff.name}
							{#if staff.id === data.currentUserId}
								<span class="ml-2 badge badge-outline badge-xs">You</span>
							{/if}
						</p>

						<p class="mt-0.5 text-xs text-base-content/50">
							{staff.email}
						</p>
					</div>
				</div>
			</td>

			<!-- Verification -->
			<td>
				<span
					class={`badge gap-1.5 border-none px-3 font-bold ${
						staff.setupComplete ? 'badge-success' : 'badge-warning'
					}`}
				>
					<span class="h-1.5 w-1.5 rounded-full bg-current"></span>

					{staff.setupComplete ? 'Verified' : 'Setup required'}
				</span>
			</td>

			<!-- Actions -->
			<td>
				<span class={`badge badge-sm ${staff.banned ? 'badge-error' : 'badge-success'}`}>
					{staff.banned ? 'Disabled' : 'Enabled'}
				</span>
			</td>
			<td class="pr-5">
				<div class="flex justify-end pr-2">
					<Dropdown id={`staff-${staff.id}`} label={`Actions for ${staff.name}`}>
						{#snippet trigger()}
							<Ellipsis class="size-4" aria-hidden="true" />
						{/snippet}
						<ul class="menu w-full p-0">
							<li>
								<button
									type="button"
									disabled={creating || deleting || changingAccess || !!resendingEmail}
									onclick={() => openStaffPopup(staff)}
								>
									<Pencil class="size-4" aria-hidden="true" />Edit {noun}
								</button>
							</li>
							{#if !staff.setupComplete && !staff.banned}
								<li>
									<button
										type="button"
										disabled={deleting || changingAccess || !!resendingEmail}
										onclick={() => resend(staff.email)}
									>
										<MailCheck class="size-4" aria-hidden="true" />{resendingEmail === staff.email
											? 'Sending…'
											: 'Resend setup link'}
									</button>
								</li>
							{/if}
							<li>
								<RevokeSessionsAction
									userId={staff.id}
									name={staff.name}
									disabled={deleting || changingAccess || !!resendingEmail}
								/>
							</li>
							<li class={staff.banned ? 'text-success' : 'text-error'}>
								<button
									type="button"
									disabled={staff.id === data.currentUserId ||
										deleting ||
										changingAccess ||
										!!resendingEmail}
									onclick={() => changeAccess(staff)}
									title={staff.id === data.currentUserId
										? 'You cannot disable your own account.'
										: undefined}
								>
									{#if staff.banned}
										<UserCheck class="size-4" aria-hidden="true" />Enable account
									{:else}
										<UserRoundX class="size-4" aria-hidden="true" />Disable account
									{/if}
								</button>
							</li>
							<li class="text-error">
								<button
									type="button"
									disabled={staff.id === data.currentUserId ||
										deleting ||
										changingAccess ||
										!!resendingEmail}
									onclick={() => removeStaff(staff)}
									title={staff.id === data.currentUserId
										? 'You cannot delete your own account.'
										: undefined}
								>
									<Trash2 class="size-4" aria-hidden="true" />Delete account
								</button>
							</li>
						</ul>
					</Dropdown>
				</div>
			</td>
		</tr>
	{/each}
</CatalogPage>

<dialog
	bind:this={staffDialog}
	class="portal-dialog modal"
	oncancel={(event) => {
		if (creating) event.preventDefault();
	}}
	aria-labelledby="new-staff-title"
	aria-describedby="new-staff-description"
>
	<div
		class="popup-accent-panel portal-dialog-panel modal-box flex max-h-[calc(100dvh-2rem)] max-w-lg flex-col overflow-hidden p-0"
	>
		<form class="portal-dialog-form" aria-busy={creating} onsubmit={saveStaff}>
			<div class="portal-dialog-header">
				<div class="portal-dialog-icon bg-primary/10 text-primary">
					{#if editingStaffId}
						<Pencil class="size-6" aria-hidden="true" />
					{:else}
						<UserPlus class="size-6" aria-hidden="true" />
					{/if}
				</div>
				<div class="min-w-0 flex-1">
					<h2 id="new-staff-title" class="portal-dialog-title">
						{editingStaffId ? `Edit ${noun}` : `New ${noun}`}
					</h2>
					<p id="new-staff-description" class="portal-dialog-description">
						{editingStaffId
							? `Update the ${noun}’s personal details and sign-in email.`
							: `Enter the ${noun}’s name and email address.`}
					</p>
				</div>
				<button
					type="button"
					class="btn btn-square shrink-0 btn-ghost btn-sm"
					aria-label={`Close ${noun} dialog`}
					disabled={creating}
					onclick={() => staffDialog.close()}
				>
					<X class="size-4" aria-hidden="true" />
				</button>
			</div>

			<div class="portal-dialog-body">
				{#if createMessage}
					<p role="status" class="mb-4 text-sm text-success">{createMessage}</p>
				{/if}
				<fieldset class="grid gap-4 sm:grid-cols-2" disabled={creating || saved}>
					<label class="space-y-2">
						<span class="text-sm font-semibold">First name</span>
						<input
							class="input w-full bg-base-200"
							name="firstName"
							bind:value={firstName}
							required
							maxlength="100"
							autocomplete="given-name"
							placeholder="First name"
						/>
					</label>
					<label class="space-y-2">
						<span class="text-sm font-semibold">
							Middle name <span class="font-normal text-base-content/50">(optional)</span>
						</span>
						<input
							class="input w-full bg-base-200"
							name="middleName"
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
							name="lastName"
							bind:value={lastName}
							required
							maxlength="100"
							autocomplete="family-name"
							placeholder="Last name"
						/>
					</label>
					<div class="space-y-2 sm:col-span-2">
						<label for="staff-email" class="text-sm font-semibold">Email</label>
						<div class="input-bordered input flex w-full items-center gap-3 bg-base-200">
							<Mail class="size-4 shrink-0 text-base-content/50" aria-hidden="true" />
							<input
								id="staff-email"
								name="email"
								bind:value={email}
								type="email"
								placeholder={`${data.managedRole}@example.com`}
								autocomplete="email"
								required
								class="min-w-0 grow text-sm"
							/>
						</div>
					</div>
				</fieldset>
				{#if !editingStaffId}
					<p class="text-xs leading-relaxed text-base-content/55">
						An account setup link will be sent to this email. The {noun} chooses their own password.
					</p>
				{/if}
			</div>
			<div class="portal-dialog-footer">
				<button
					type="button"
					class="btn border-base-300 btn-outline"
					disabled={creating}
					onclick={() => staffDialog.close()}
				>
					Cancel
				</button>
				<button type="submit" disabled={creating || saved || !dirty} class="btn btn-primary">
					{#if creating}
						<span class="loading loading-xs loading-spinner" aria-hidden="true"></span>
					{:else if !editingStaffId}
						<Plus class="size-4" aria-hidden="true" />
					{/if}
					{creating
						? editingStaffId
							? 'Saving…'
							: 'Creating…'
						: editingStaffId
							? 'Save changes'
							: `Create ${noun}`}
				</button>
			</div>
		</form>
	</div>
</dialog>
