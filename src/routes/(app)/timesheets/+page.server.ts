import { fail } from '@sveltejs/kit';
import { and, desc, eq, gte, isNull, isNotNull, lte, sql } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '$lib/server/db';
import * as schema from '$lib/server/db/schema';
import { deleteTimeEntry } from '$lib/server/tickets';
import { utcDayStart } from '$lib/server/contracts';
import {
	addInternalTimeEntry,
	approveTimesheet,
	getTimesheet,
	rejectTimesheet,
	reopenTimesheet,
	submitTimesheet
} from '$lib/server/timesheets';
import { periodEndFor, periodStartFor } from '$lib/timesheetPeriod';
import { getListPageSize } from '$lib/listPreferences';
import { isPageSize, resolvePageSize } from '$lib/ticketPageSize';
import { updateListPageSize } from '$lib/server/users';

const LIST_KEY = 'timesheets';
const TIMESHEET_STATUSES = ['submitted', 'approved', 'rejected'] as const;
type TimesheetStatus = (typeof TIMESHEET_STATUSES)[number];

function parseWeekParam(value: string | null): number {
	if (value) {
		const parsed = Date.parse(`${value}T00:00:00Z`);
		if (!Number.isNaN(parsed)) return periodStartFor(Math.floor(parsed / 1000));
	}
	// periodStartFor expects a day-aligned (UTC-midnight) instant, same
	// precondition as every workDate elsewhere — Date.now() still carries a
	// time-of-day, so it must be floored first or a "this week" default
	// computed mid-day would land after entries logged earlier the same day.
	return periodStartFor(utcDayStart(Math.floor(Date.now() / 1000)));
}

export const load: PageServerLoad = async ({ url, locals, platform }) => {
	const db = getDb(platform!);
	const currentUser = locals.user!;
	const isAllView = url.searchParams.get('all') === '1' && currentUser.role === 'admin';

	if (isAllView) {
		const userPrefs = await db
			.select({ listPreferences: schema.users.listPreferences })
			.from(schema.users)
			.where(eq(schema.users.id, currentUser.id))
			.get();
		const pageSize = resolvePageSize(url.searchParams.get('pageSize'), getListPageSize(userPrefs?.listPreferences, LIST_KEY));

		const statusParam = url.searchParams.get('status');
		const status = (TIMESHEET_STATUSES as readonly string[]).includes(statusParam ?? '')
			? (statusParam as TimesheetStatus)
			: 'all';
		const requestedPage = Number(url.searchParams.get('page'));
		const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;

		const whereClause = status !== 'all' ? eq(schema.timesheets.status, status) : undefined;

		const countRow = await db.select({ n: sql<number>`count(*)` }).from(schema.timesheets).where(whereClause).get();
		const total = countRow?.n ?? 0;
		const totalPages = Math.max(1, Math.ceil(total / pageSize));
		const currentPage = Math.min(page, totalPages);

		const timesheets = await db
			.select({
				id: schema.timesheets.id,
				periodStart: schema.timesheets.periodStart,
				status: schema.timesheets.status,
				submittedAt: schema.timesheets.submittedAt,
				approvedAt: schema.timesheets.approvedAt,
				rejectedAt: schema.timesheets.rejectedAt,
				rejectionReason: schema.timesheets.rejectionReason,
				resourceName: schema.users.displayName,
				resourceEmail: schema.users.email
			})
			.from(schema.timesheets)
			.innerJoin(schema.users, eq(schema.users.id, schema.timesheets.resourceId))
			.where(whereClause)
			.orderBy(desc(schema.timesheets.submittedAt))
			.limit(pageSize)
			.offset((currentPage - 1) * pageSize)
			.all();

		return {
			view: 'all' as const,
			timesheets,
			filters: { status },
			page: currentPage,
			pageSize,
			total,
			totalPages
		};
	}

	const periodStart = parseWeekParam(url.searchParams.get('week'));
	const periodEnd = periodEndFor(periodStart);
	const resourceId = currentUser.id;

	const [ticketEntries, internalEntries, timesheet, workTypes, resourceRoles] = await Promise.all([
		db
			.select({
				id: schema.timeEntries.id,
				ticketId: schema.timeEntries.ticketId,
				ticketNumber: schema.tickets.ticketNumber,
				ticketTitle: schema.tickets.title,
				workDate: schema.timeEntries.workDate,
				durationMinutes: schema.timeEntries.durationMinutes,
				billableMinutes: schema.timeEntries.billableMinutes,
				notes: schema.timeEntries.notes
			})
			.from(schema.timeEntries)
			.innerJoin(schema.tickets, eq(schema.tickets.id, schema.timeEntries.ticketId))
			.where(
				and(
					eq(schema.timeEntries.resourceId, resourceId),
					isNotNull(schema.timeEntries.ticketId),
					gte(schema.timeEntries.workDate, periodStart),
					lte(schema.timeEntries.workDate, periodEnd)
				)
			)
			.orderBy(schema.timeEntries.workDate)
			.all(),

		db
			.select({
				id: schema.timeEntries.id,
				workDate: schema.timeEntries.workDate,
				durationMinutes: schema.timeEntries.durationMinutes,
				billableMinutes: schema.timeEntries.billableMinutes,
				notes: schema.timeEntries.notes,
				workTypeName: schema.timeEntries.workTypeName
			})
			.from(schema.timeEntries)
			.where(
				and(
					eq(schema.timeEntries.resourceId, resourceId),
					isNull(schema.timeEntries.ticketId),
					gte(schema.timeEntries.workDate, periodStart),
					lte(schema.timeEntries.workDate, periodEnd)
				)
			)
			.orderBy(schema.timeEntries.workDate)
			.all(),

		getTimesheet(db, resourceId, periodStart),

		db.select().from(schema.workTypes).where(eq(schema.workTypes.isActive, true)).orderBy(schema.workTypes.name).all(),

		db
			.select({ id: schema.resourceRoles.id, name: schema.resourceRoles.name, isDefault: schema.userResourceRoles.isDefault })
			.from(schema.userResourceRoles)
			.innerJoin(schema.resourceRoles, eq(schema.userResourceRoles.resourceRoleId, schema.resourceRoles.id))
			.where(and(eq(schema.userResourceRoles.userId, resourceId), eq(schema.resourceRoles.isActive, true)))
			.orderBy(desc(schema.userResourceRoles.isDefault), schema.resourceRoles.name)
			.all()
	]);

	const totalMinutes = [...ticketEntries, ...internalEntries].reduce((sum, e) => sum + e.durationMinutes, 0);
	const locked = timesheet?.status === 'submitted' || timesheet?.status === 'approved';

	return {
		view: 'own' as const,
		periodStart,
		periodEnd,
		ticketEntries,
		internalEntries,
		timesheet: timesheet ?? null,
		locked,
		totalMinutes,
		workTypes,
		resourceRoles,
		isAdmin: currentUser.role === 'admin'
	};
};

export const actions: Actions = {
	addInternalTime: async ({ request, locals, platform }) => {
		const form = await request.formData();
		const workDateStr = String(form.get('workDate') ?? '');
		const durationMinutes = Number(form.get('durationMinutes'));
		const notes = String(form.get('notes') ?? '').trim();
		const workTypeId = String(form.get('workTypeId') ?? '');
		const resourceRoleId = String(form.get('resourceRoleId') ?? '');

		if (!workDateStr || !notes || !workTypeId || !resourceRoleId || !Number.isFinite(durationMinutes) || durationMinutes <= 0)
			return fail(400, { error: 'Date, duration, Work Type, Resource Role, and notes are required.' });
		if (durationMinutes > 24 * 60) return fail(400, { error: 'Duration cannot exceed 24 hours.' });

		const db = getDb(platform!);
		try {
			await addInternalTimeEntry(db, {
				resourceId: locals.user!.id,
				durationMinutes,
				notes,
				workDate: Date.parse(`${workDateStr}T00:00:00Z`) / 1000,
				workTypeId,
				resourceRoleId
			});
		} catch (e) {
			return fail(400, { error: e instanceof Error ? e.message : 'Failed to save the time entry.' });
		}
		return { success: true };
	},

	deleteInternalTime: async ({ request, platform }) => {
		const form = await request.formData();
		const entryId = String(form.get('entryId') ?? '');
		const db = getDb(platform!);
		try {
			await deleteTimeEntry(db, entryId);
		} catch (e) {
			return fail(400, { error: e instanceof Error ? e.message : 'Failed to delete the time entry.' });
		}
		return { success: true };
	},

	submit: async ({ request, locals, platform }) => {
		const form = await request.formData();
		const periodStart = Number(form.get('periodStart'));
		if (!Number.isInteger(periodStart)) return fail(400, { error: 'Invalid period.' });

		const db = getDb(platform!);
		try {
			await submitTimesheet(db, locals.user!.id, periodStart);
		} catch (e) {
			return fail(400, { error: e instanceof Error ? e.message : 'Failed to submit the timesheet.' });
		}
		return { success: true };
	},

	approve: async ({ request, locals, platform }) => {
		if (locals.user!.role !== 'admin') return fail(403, { error: 'Admins only.' });
		const form = await request.formData();
		const timesheetId = String(form.get('timesheetId') ?? '');

		const db = getDb(platform!);
		try {
			await approveTimesheet(db, timesheetId, locals.user!.id);
		} catch (e) {
			return fail(400, { error: e instanceof Error ? e.message : 'Failed to approve the timesheet.' });
		}
		return { success: true };
	},

	reject: async ({ request, locals, platform }) => {
		if (locals.user!.role !== 'admin') return fail(403, { error: 'Admins only.' });
		const form = await request.formData();
		const timesheetId = String(form.get('timesheetId') ?? '');
		const reason = String(form.get('reason') ?? '').trim();
		if (!reason) return fail(400, { error: 'A rejection reason is required.' });

		const db = getDb(platform!);
		try {
			await rejectTimesheet(db, timesheetId, reason);
		} catch (e) {
			return fail(400, { error: e instanceof Error ? e.message : 'Failed to reject the timesheet.' });
		}
		return { success: true };
	},

	reopen: async ({ request, locals, platform }) => {
		if (locals.user!.role !== 'admin') return fail(403, { error: 'Admins only.' });
		const form = await request.formData();
		const timesheetId = String(form.get('timesheetId') ?? '');

		const db = getDb(platform!);
		await reopenTimesheet(db, timesheetId);
		return { success: true };
	},

	savePageSize: async ({ request, locals, platform }) => {
		const form = await request.formData();
		const pageSize = Number(form.get('pageSize'));
		if (!Number.isInteger(pageSize) || !isPageSize(pageSize)) return { success: false };
		await updateListPageSize(getDb(platform!), locals.user!.id, LIST_KEY, pageSize);
		return { success: true };
	}
};
