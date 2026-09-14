<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import type { ActionData, PageData } from './$types';
	import { formatDateOnly } from '$lib/contracts';
	import { PAGE_SIZE_OPTIONS } from '$lib/ticketPageSize';
	import AddInternalTimeModal from '$lib/components/AddInternalTimeModal.svelte';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let addTimeOpen = $state(false);
	let rejectingId = $state<string | null>(null);
	let rejectReason = $state('');

	function formatDuration(minutes: number): string {
		const h = Math.floor(minutes / 60);
		const m = minutes % 60;
		if (h === 0) return `${m}m`;
		if (m === 0) return `${h}h`;
		return `${h}h ${m}m`;
	}

	function weekLink(periodStart: number, deltaDays: number): string {
		const url = new URL(page.url);
		url.searchParams.set('week', formatDateOnly(periodStart + deltaDays * 86_400));
		return `${url.pathname}${url.search}`;
	}

	function updateParams(changes: Record<string, string | null>) {
		const url = new URL(page.url);
		for (const [name, value] of Object.entries(changes)) {
			if (value) url.searchParams.set(name, value);
			else url.searchParams.delete(name);
		}
		url.searchParams.delete('page');
		goto(url, { keepFocus: true, noScroll: true });
	}

	function goToPage(pageNumber: number) {
		const url = new URL(page.url);
		url.searchParams.set('page', String(pageNumber));
		goto(url, { keepFocus: true, noScroll: true });
	}

	function setPageSize(pageSize: number) {
		const form = new FormData();
		form.set('pageSize', String(pageSize));
		fetch('?/savePageSize', { method: 'POST', body: form });
		updateParams({ pageSize: String(pageSize) });
	}

	const statusBadge: Record<string, string> = {
		submitted: 'badge-warning',
		approved: 'badge-success',
		rejected: 'badge-danger'
	};
</script>

<svelte:head><title>Timesheets — Keep</title></svelte:head>

{#if form?.error}<div class="error-banner">{form.error}</div>{/if}

{#if data.view === 'own'}
	<div class="pf-topbar">
		<h1>My Timesheet</h1>
		<div class="week-nav">
			<a class="btn btn-ghost btn-sm" href={weekLink(data.periodStart, -7)}>&larr; Prev Week</a>
			<span class="week-range">{formatDateOnly(data.periodStart)} – {formatDateOnly(data.periodEnd)}</span>
			<a class="btn btn-ghost btn-sm" href={weekLink(data.periodStart, 7)}>Next Week &rarr;</a>
		</div>
	</div>

	<div class="status-banner status-{data.timesheet?.status ?? 'draft'}">
		{#if !data.timesheet}
			<span>Draft — not yet submitted.</span>
		{:else if data.timesheet.status === 'submitted'}
			<span>Submitted {formatDateOnly(data.timesheet.submittedAt)}, awaiting approval.</span>
		{:else if data.timesheet.status === 'approved'}
			<span>Approved on {formatDateOnly(data.timesheet.approvedAt)}.</span>
		{:else if data.timesheet.status === 'rejected'}
			<span>Rejected: {data.timesheet.rejectionReason}</span>
		{/if}
		{#if !data.locked}
			<form
				method="POST"
				action="?/submit"
				use:enhance
			>
				<input type="hidden" name="periodStart" value={data.periodStart} />
				<button class="btn btn-primary btn-sm" type="submit">
					{data.timesheet?.status === 'rejected' ? 'Resubmit for Approval' : 'Submit for Approval'}
				</button>
			</form>
		{/if}
	</div>

	<div class="section-card">
		<div class="section-card-head"><span class="section-card-title">Ticket Time <span class="row-count-badge">{data.ticketEntries.length}</span></span></div>
		<div class="table-scroll">
			<table>
				<thead><tr><th>Date</th><th>Ticket</th><th>Notes</th><th>Duration</th><th>Billable</th></tr></thead>
				<tbody>
					{#each data.ticketEntries as entry (entry.id)}
						<tr>
							<td>{formatDateOnly(entry.workDate)}</td>
							<td><a href={`/tickets/${entry.ticketId}`} target="_blank" rel="noopener">{entry.ticketNumber}</a> — {entry.ticketTitle}</td>
							<td>{entry.notes}</td>
							<td>{formatDuration(entry.durationMinutes)}</td>
							<td>{formatDuration(entry.billableMinutes ?? 0)}</td>
						</tr>
					{:else}
						<tr><td colspan="5" class="empty">No ticket time logged this week.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>

	<div class="section-card">
		<div class="section-card-head">
			<span class="section-card-title">Internal Time <span class="row-count-badge">{data.internalEntries.length}</span></span>
			{#if !data.locked}<button class="btn btn-primary btn-sm" type="button" onclick={() => (addTimeOpen = true)}>+ Add Internal Time</button>{/if}
		</div>
		<div class="table-scroll">
			<table>
				<thead><tr><th>Date</th><th>Work Type</th><th>Notes</th><th>Duration</th>{#if !data.locked}<th></th>{/if}</tr></thead>
				<tbody>
					{#each data.internalEntries as entry (entry.id)}
						<tr>
							<td>{formatDateOnly(entry.workDate)}</td>
							<td>{entry.workTypeName}</td>
							<td>{entry.notes}</td>
							<td>{formatDuration(entry.durationMinutes)}</td>
							{#if !data.locked}
								<td>
									<form method="POST" action="?/deleteInternalTime" use:enhance>
										<input type="hidden" name="entryId" value={entry.id} />
										<button class="btn btn-ghost btn-sm" type="submit">Delete</button>
									</form>
								</td>
							{/if}
						</tr>
					{:else}
						<tr><td colspan={data.locked ? 4 : 5} class="empty">No internal time logged this week.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
		<div class="week-total">Week total: <strong>{formatDuration(data.totalMinutes)}</strong></div>
	</div>

	<AddInternalTimeModal
		bind:open={addTimeOpen}
		defaultWorkDate={formatDateOnly(data.periodStart)}
		workTypes={data.workTypes}
		resourceRoles={data.resourceRoles}
	/>
{:else}
	<div class="pf-topbar">
		<h1>All Timesheets</h1>
	</div>

	<div class="contract-controls">
		<div class="contract-filters">
			<label>
				<span>Status</span>
				<select value={data.filters.status} onchange={(e) => updateParams({ status: (e.currentTarget as HTMLSelectElement).value === 'all' ? null : (e.currentTarget as HTMLSelectElement).value })}>
					<option value="all">All</option>
					<option value="submitted">Submitted</option>
					<option value="approved">Approved</option>
					<option value="rejected">Rejected</option>
				</select>
			</label>
		</div>
	</div>

	<div class="section-card">
		<div class="section-card-head"><span class="section-card-title">Timesheets <span class="row-count-badge">{data.total}</span></span></div>
		<div class="table-scroll">
			<table>
				<thead><tr><th>Resource</th><th>Week</th><th>Status</th><th>Submitted</th><th></th></tr></thead>
				<tbody>
					{#each data.timesheets as timesheet (timesheet.id)}
						<tr>
							<td>{timesheet.resourceName ?? timesheet.resourceEmail}</td>
							<td>{formatDateOnly(timesheet.periodStart)}</td>
							<td><span class="badge {statusBadge[timesheet.status]}">{timesheet.status}</span></td>
							<td>{timesheet.submittedAt ? formatDateOnly(timesheet.submittedAt) : ''}</td>
							<td class="row-actions">
								{#if timesheet.status === 'submitted'}
									<form method="POST" action="?/approve" use:enhance style="display:inline">
										<input type="hidden" name="timesheetId" value={timesheet.id} />
										<button class="btn btn-primary btn-sm" type="submit">Approve</button>
									</form>
									{#if rejectingId === timesheet.id}
										<form method="POST" action="?/reject" use:enhance style="display:inline-flex; gap:6px;">
											<input type="hidden" name="timesheetId" value={timesheet.id} />
											<input type="text" name="reason" placeholder="Reason" bind:value={rejectReason} required />
											<button class="btn btn-danger btn-sm" type="submit">Confirm Reject</button>
										</form>
									{:else}
										<button class="btn btn-ghost btn-sm" type="button" onclick={() => { rejectingId = timesheet.id; rejectReason = ''; }}>Reject</button>
									{/if}
								{:else}
									<form method="POST" action="?/reopen" use:enhance style="display:inline">
										<input type="hidden" name="timesheetId" value={timesheet.id} />
										<button class="btn btn-ghost btn-sm" type="submit">Reopen</button>
									</form>
								{/if}
							</td>
						</tr>
					{:else}
						<tr><td colspan="5" class="empty">No timesheets match this filter.</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
		<div class="pagination">
			<div class="pagination-left">
				<span class="pagination-info">
					{#if data.total === 0}No timesheets{:else}Showing {(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.total)} of {data.total}{/if}
				</span>
				<label class="pagination-info rows-per-page">
					Rows per page
					<select value={data.pageSize} onchange={(e) => setPageSize(Number((e.currentTarget as HTMLSelectElement).value))}>
						{#each PAGE_SIZE_OPTIONS as size (size)}<option value={size}>{size}</option>{/each}
					</select>
				</label>
			</div>
			<div class="pagination-right">
				<button class="btn btn-ghost btn-sm" disabled={data.page <= 1} onclick={() => goToPage(data.page - 1)}>Prev</button>
				<span class="pagination-info">Page {data.page} of {data.totalPages}</span>
				<button class="btn btn-ghost btn-sm" disabled={data.page >= data.totalPages} onclick={() => goToPage(data.page + 1)}>Next</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.week-nav { display: flex; align-items: center; gap: 12px; }
	.week-range { font-weight: 600; font-size: 13px; }
	.status-banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 14px; border-radius: var(--r-btn); border: 1px solid var(--color-border-strong); margin-bottom: 16px; }
	.status-banner.status-approved { border-color: var(--color-success); }
	.status-banner.status-rejected { border-color: var(--color-danger); }
	.week-total { padding: 10px 14px; text-align: right; border-top: 1px solid var(--color-border); }
	.table-scroll { overflow-x: auto; }
	.empty { text-align: center; color: var(--color-text-muted); padding: 24px; }
	.row-actions { display: flex; gap: 6px; align-items: center; }
	.contract-controls { display: flex; justify-content: space-between; align-items: end; gap: 16px; margin-bottom: 16px; flex-wrap: wrap; }
	.contract-filters { display: flex; align-items: end; gap: 10px; flex-wrap: wrap; }
	.contract-filters label { display: grid; gap: 4px; color: var(--color-text-muted); font-size: 11px; font-weight: 600; }
	.pagination-left, .pagination-right, .rows-per-page { display: flex; align-items: center; }
	.pagination-left { gap: 14px; }
	.pagination-right { gap: 8px; }
	.rows-per-page { gap: 6px; }
</style>
