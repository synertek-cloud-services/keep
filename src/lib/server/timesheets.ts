import { and, eq, gte, lte } from 'drizzle-orm';
import type { Db } from './db';
import * as schema from './db/schema';
import { calculateBillableMinutes } from '$lib/timeEntryBilling';
import { periodStartFor, periodEndFor } from '$lib/timesheetPeriod';

export interface ResolvedTimeEntryBilling {
	workType: typeof schema.workTypes.$inferSelect;
	resourceRole: typeof schema.resourceRoles.$inferSelect;
	billingOffsetMinutes: number;
	billingRoundingMinutes: number;
	billable: boolean;
	billableMinutes: number;
}

// Shared by ticket-bound (tickets.ts's addTimeEntry) and internal
// (addInternalTimeEntry below) time entries — the Work Type / Resource Role /
// org-settings resolution and billable-minutes math is identical either way;
// only the ticket/contract snapshot differs, and that stays in tickets.ts.
export async function resolveTimeEntryBilling(
	db: Db,
	input: {
		resourceId: string;
		durationMinutes: number;
		billingOffsetMinutes?: number;
		billable?: boolean | null;
		workTypeId?: string | null;
		resourceRoleId?: string | null;
	}
): Promise<ResolvedTimeEntryBilling> {
	const workType = input.workTypeId
		? await db.select().from(schema.workTypes).where(eq(schema.workTypes.id, input.workTypeId)).get()
		: await db.select().from(schema.workTypes).where(eq(schema.workTypes.isDefault, true)).get();
	if (!workType || !workType.isActive) throw new Error('Choose an active Work Type.');

	const assignedRoles = await db
		.select({ role: schema.resourceRoles })
		.from(schema.userResourceRoles)
		.innerJoin(schema.resourceRoles, eq(schema.userResourceRoles.resourceRoleId, schema.resourceRoles.id))
		.where(eq(schema.userResourceRoles.userId, input.resourceId))
		.all();
	const resourceRole =
		assignedRoles.find(({ role }) => role.id === input.resourceRoleId)?.role ??
		assignedRoles.find(({ role }) => role.isDefault)?.role ??
		assignedRoles.find(({ role }) => role.isActive)?.role ??
		(await db.select().from(schema.resourceRoles).where(eq(schema.resourceRoles.isDefault, true)).get());
	if (!resourceRole || !resourceRole.isActive)
		throw new Error('Choose an active Resource Role assigned to this technician.');
	if (input.resourceRoleId && !assignedRoles.some(({ role }) => role.id === input.resourceRoleId))
		throw new Error('That Resource Role is not assigned to this technician.');

	const settings = await db
		.select()
		.from(schema.organizationSettings)
		.where(eq(schema.organizationSettings.id, 'organization-default'))
		.get();
	const billingOffsetMinutes = settings?.allowBillingOffset ? (input.billingOffsetMinutes ?? 0) : 0;
	const billable = input.billable ?? workType.billableByDefault;
	const billingRoundingMinutes = workType.roundingMinutes ?? settings?.billingRoundingMinutes ?? 0;
	const billableMinutes = billable
		? calculateBillableMinutes(input.durationMinutes, billingOffsetMinutes, {
				minimumBillableMinutes: workType.minimumBillableMinutes,
				roundingMinutes: billingRoundingMinutes
			})
		: 0;

	return { workType, resourceRole, billingOffsetMinutes, billingRoundingMinutes, billable, billableMinutes };
}

export async function getTimesheet(db: Db, resourceId: string, periodStart: number) {
	return db
		.select()
		.from(schema.timesheets)
		.where(and(eq(schema.timesheets.resourceId, resourceId), eq(schema.timesheets.periodStart, periodStart)))
		.get();
}

// A period is locked once its timesheet has been submitted or approved —
// rejected is deliberately not locked, since that's how a resource gets the
// week back to fix and resubmit. Called from tickets.ts's addTimeEntry and
// deleteTimeEntry too, so a submitted week can't be changed via the ticket
// workspace either.
export async function assertPeriodOpen(db: Db, resourceId: string, workDate: number): Promise<void> {
	const timesheet = await getTimesheet(db, resourceId, periodStartFor(workDate));
	if (timesheet && (timesheet.status === 'submitted' || timesheet.status === 'approved')) {
		throw new Error(
			`This week's timesheet is ${timesheet.status} and locked. Ask an admin to reopen it before making changes.`
		);
	}
}

export async function addInternalTimeEntry(
	db: Db,
	input: {
		resourceId: string;
		durationMinutes: number;
		notes?: string | null;
		internalNotes?: string | null;
		workDate: number;
		startAt?: number | null;
		endAt?: number | null;
		billingOffsetMinutes?: number;
		billable?: boolean | null;
		workTypeId?: string | null;
		resourceRoleId?: string | null;
	}
): Promise<void> {
	await assertPeriodOpen(db, input.resourceId, input.workDate);
	const resolved = await resolveTimeEntryBilling(db, input);

	await db.insert(schema.timeEntries).values({
		id: crypto.randomUUID(),
		ticketId: null,
		resourceId: input.resourceId,
		contractId: null,
		contractBillingModel: null,
		contractRateCents: null,
		durationMinutes: input.durationMinutes,
		notes: input.notes ?? null,
		internalNotes: input.internalNotes ?? null,
		workDate: input.workDate,
		startAt: input.startAt ?? null,
		endAt: input.endAt ?? null,
		billingOffsetMinutes: resolved.billingOffsetMinutes,
		workTypeId: resolved.workType.id,
		resourceRoleId: resolved.resourceRole.id,
		workTypeName: resolved.workType.name,
		resourceRoleName: resolved.resourceRole.name,
		resourceRoleRateCents: resolved.resourceRole.hourlyRateCents,
		minimumBillableMinutes: resolved.workType.minimumBillableMinutes,
		billingRoundingMinutes: resolved.billingRoundingMinutes,
		billableMinutes: resolved.billableMinutes,
		billable: resolved.billable,
		createdAt: Math.floor(Date.now() / 1000)
	});
}

export async function submitTimesheet(db: Db, resourceId: string, periodStart: number): Promise<void> {
	const hasEntries = await db
		.select({ id: schema.timeEntries.id })
		.from(schema.timeEntries)
		.where(
			and(
				eq(schema.timeEntries.resourceId, resourceId),
				gte(schema.timeEntries.workDate, periodStart),
				lte(schema.timeEntries.workDate, periodEndFor(periodStart))
			)
		)
		.get();
	if (!hasEntries) throw new Error('Log at least one time entry before submitting this week.');

	const existing = await getTimesheet(db, resourceId, periodStart);
	if (existing && existing.status !== 'rejected')
		throw new Error(`This week's timesheet is already ${existing.status}.`);

	const now = Math.floor(Date.now() / 1000);
	if (existing) {
		await db
			.update(schema.timesheets)
			.set({ status: 'submitted', submittedAt: now, rejectedAt: null, rejectionReason: null, updatedAt: now })
			.where(eq(schema.timesheets.id, existing.id));
	} else {
		await db.insert(schema.timesheets).values({
			id: crypto.randomUUID(),
			resourceId,
			periodStart,
			status: 'submitted',
			submittedAt: now,
			createdAt: now,
			updatedAt: now
		});
	}
}

export async function approveTimesheet(db: Db, timesheetId: string, approverId: string): Promise<void> {
	const timesheet = await db.select().from(schema.timesheets).where(eq(schema.timesheets.id, timesheetId)).get();
	if (!timesheet) throw new Error('Timesheet not found.');
	if (timesheet.status !== 'submitted') throw new Error('Only a submitted timesheet can be approved.');

	const now = Math.floor(Date.now() / 1000);
	await db
		.update(schema.timesheets)
		.set({ status: 'approved', approvedAt: now, approvedBy: approverId, updatedAt: now })
		.where(eq(schema.timesheets.id, timesheetId));
}

export async function rejectTimesheet(db: Db, timesheetId: string, reason: string): Promise<void> {
	if (!reason.trim()) throw new Error('A rejection reason is required.');
	const timesheet = await db.select().from(schema.timesheets).where(eq(schema.timesheets.id, timesheetId)).get();
	if (!timesheet) throw new Error('Timesheet not found.');
	if (timesheet.status !== 'submitted') throw new Error('Only a submitted timesheet can be rejected.');

	const now = Math.floor(Date.now() / 1000);
	await db
		.update(schema.timesheets)
		.set({ status: 'rejected', rejectedAt: now, rejectionReason: reason.trim(), updatedAt: now })
		.where(eq(schema.timesheets.id, timesheetId));
}

// Admin-only escape hatch for correcting an already-approved (or wrongly
// submitted) week without a full reject/resubmit cycle — deletes the row
// outright, returning the period to fully open (no timesheet = unlocked).
export async function reopenTimesheet(db: Db, timesheetId: string): Promise<void> {
	await db.delete(schema.timesheets).where(eq(schema.timesheets.id, timesheetId));
}
