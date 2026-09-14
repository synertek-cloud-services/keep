<script lang="ts">
	import { enhance } from '$app/forms';

	let {
		open = $bindable(),
		defaultWorkDate,
		workTypes,
		resourceRoles
	}: {
		open: boolean;
		defaultWorkDate: string;
		workTypes: { id: string; name: string }[];
		resourceRoles: { id: string; name: string; isDefault: boolean | null }[];
	} = $props();

	let error = $state<string | null>(null);

	// Re-sync every time the modal opens, same reasoning as ColumnChooserModal:
	// this component is mounted once and only its {#if open} block toggles.
	$effect(() => {
		if (open) error = null;
	});

	const defaultResourceRoleId = $derived(resourceRoles.find((r) => r.isDefault)?.id ?? resourceRoles[0]?.id ?? '');
</script>

{#if open}
	<div class="modal-backdrop">
		<div class="modal" style="width: 480px;">
			<div class="modal-header">Add Internal Time</div>
			<form
				method="POST"
				action="?/addInternalTime"
				use:enhance={() => async ({ result, update }) => {
					if (result.type === 'failure') {
						error = (result.data?.error as string) ?? 'Failed to save the time entry.';
						await update({ reset: false });
					} else {
						await update();
						open = false;
					}
				}}
			>
				<div class="modal-body">
					{#if error}<div class="error-banner">{error}</div>{/if}
					<label>
						<span>Date</span>
						<input type="date" name="workDate" value={defaultWorkDate} required />
					</label>
					<label>
						<span>Duration (minutes)</span>
						<input type="number" name="durationMinutes" min="1" max="1440" step="1" value="30" required />
					</label>
					<label>
						<span>Work Type</span>
						<select name="workTypeId" required>
							{#each workTypes as workType (workType.id)}<option value={workType.id}>{workType.name}</option>{/each}
						</select>
					</label>
					<label>
						<span>Resource Role</span>
						<select name="resourceRoleId" value={defaultResourceRoleId} required>
							{#each resourceRoles as role (role.id)}<option value={role.id}>{role.name}</option>{/each}
						</select>
					</label>
					<label>
						<span>Notes</span>
						<textarea name="notes" rows="3" placeholder="What was this time for?" required></textarea>
					</label>
				</div>
				<div class="modal-footer">
					<button class="btn btn-ghost" type="button" onclick={() => (open = false)}>Cancel</button>
					<button class="btn btn-primary" type="submit">Save</button>
				</div>
			</form>
		</div>
	</div>
{/if}

<style>
	.modal-body { display: grid; gap: 12px; }
	.modal-body label { display: grid; gap: 4px; font-size: 12px; font-weight: 600; color: var(--color-text-muted); }
	.modal-body input, .modal-body select, .modal-body textarea { font: inherit; }
</style>
