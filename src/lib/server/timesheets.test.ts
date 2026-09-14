import { describe, it, expect, beforeAll } from 'vitest';
import { env } from 'cloudflare:test';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import { applyMigrationsForTest } from './db/testMigrate';
import * as schema from './db/schema';
import { createTicket, addTimeEntry, deleteTimeEntry } from './tickets';
import {
	addInternalTimeEntry,
	submitTimesheet,
	approveTimesheet,
	rejectTimesheet,
	reopenTimesheet,
	getTimesheet
} from './timesheets';
import { periodStartFor } from '$lib/timesheetPeriod';

const db = drizzle(env.DB, { schema });
let companyId: string;
let resourceId: string;
let adminId: string;

beforeAll(async () => {
	await applyMigrationsForTest(env.DB);
	const now = Math.floor(Date.now() / 1000);
	companyId = crypto.randomUUID();
	resourceId = crypto.randomUUID();
	adminId = crypto.randomUUID();
	await db.insert(schema.companies).values({
		id: companyId,
		name: 'Timesheet Test Co',
		slaPolicyId: 'sla-standard',
		createdAt: now,
		updatedAt: now
	});
	await db.insert(schema.users).values([
		{ id: resourceId, email: 'timesheet-tech@test.local', role: 'tech', authSource: 'local', createdAt: now, updatedAt: now },
		{ id: adminId, email: 'timesheet-admin@test.local', role: 'admin', authSource: 'local', createdAt: now, updatedAt: now }
	]);
});

describe('addInternalTimeEntry', () => {
	it('inserts a ticketless entry with no contract snapshot, using the shared billing resolution', async () => {
		const workDate = Date.UTC(2026, 8, 1) / 1000;
		await addInternalTimeEntry(db, {
			resourceId,
			durationMinutes: 45,
			notes: 'Team standup',
			workDate,
			billable: false
		});
		const entry = await db
			.select()
			.from(schema.timeEntries)
			.where(eq(schema.timeEntries.notes, 'Team standup'))
			.get();
		expect(entry?.ticketId).toBeNull();
		expect(entry?.contractId).toBeNull();
		expect(entry?.contractBillingModel).toBeNull();
		expect(entry?.workTypeName).toBe('Standard Support');
		expect(entry?.resourceRoleName).toBe('Technician');
		expect(entry?.billable).toBe(false);
		expect(entry?.billableMinutes).toBe(0);
	});
});

describe('timesheet submit/approve/reject/reopen', () => {
	const workDate = Date.UTC(2026, 8, 8) / 1000;
	const periodStart = periodStartFor(workDate);

	it('refuses to submit a period with no time entries', async () => {
		await expect(submitTimesheet(db, resourceId, periodStart)).rejects.toThrow('at least one time entry');
	});

	it('submits once a time entry exists, and locks the period', async () => {
		await addInternalTimeEntry(db, { resourceId, durationMinutes: 30, notes: 'Prep', workDate });
		await submitTimesheet(db, resourceId, periodStart);
		const timesheet = await getTimesheet(db, resourceId, periodStart);
		expect(timesheet?.status).toBe('submitted');

		await expect(
			addInternalTimeEntry(db, { resourceId, durationMinutes: 15, notes: 'Late add', workDate })
		).rejects.toThrow('locked');

		const ticket = await createTicket(db, { title: 'Locked week', companyId, source: 'manual' });
		await expect(
			addTimeEntry(db, { ticketId: ticket.id, resourceId, durationMinutes: 15, workDate })
		).rejects.toThrow('locked');

		const entry = await db.select().from(schema.timeEntries).where(eq(schema.timeEntries.notes, 'Prep')).get();
		await expect(deleteTimeEntry(db, entry!.id)).rejects.toThrow('locked');
	});

	it('approves a submitted timesheet; approving or rejecting it again is refused', async () => {
		const submitted = await getTimesheet(db, resourceId, periodStart);
		await approveTimesheet(db, submitted!.id, adminId);
		const approved = await getTimesheet(db, resourceId, periodStart);
		expect(approved?.status).toBe('approved');
		expect(approved?.approvedBy).toBe(adminId);

		await expect(approveTimesheet(db, approved!.id, adminId)).rejects.toThrow('Only a submitted timesheet');
		await expect(rejectTimesheet(db, approved!.id, 'too late')).rejects.toThrow('Only a submitted timesheet');

		// Still locked while approved.
		await expect(
			addInternalTimeEntry(db, { resourceId, durationMinutes: 5, notes: 'Still locked', workDate })
		).rejects.toThrow('locked');
	});

	it('reopen unlocks an approved period entirely', async () => {
		const approved = await getTimesheet(db, resourceId, periodStart);
		await reopenTimesheet(db, approved!.id);
		expect(await getTimesheet(db, resourceId, periodStart)).toBeUndefined();

		await addInternalTimeEntry(db, { resourceId, durationMinutes: 5, notes: 'Reopened', workDate });
		const entry = await db.select().from(schema.timeEntries).where(eq(schema.timeEntries.notes, 'Reopened')).get();
		expect(entry).toBeDefined();
	});

	it('rejecting unlocks the period for edits, and resubmitting reuses the same row', async () => {
		await submitTimesheet(db, resourceId, periodStart);
		const submitted = await getTimesheet(db, resourceId, periodStart);
		await rejectTimesheet(db, submitted!.id, 'Missing detail on the standup entry');

		const rejected = await getTimesheet(db, resourceId, periodStart);
		expect(rejected?.status).toBe('rejected');
		expect(rejected?.id).toBe(submitted!.id);
		expect(rejected?.rejectionReason).toBe('Missing detail on the standup entry');

		// Not locked while rejected.
		await addInternalTimeEntry(db, { resourceId, durationMinutes: 10, notes: 'Fixed detail', workDate });

		await submitTimesheet(db, resourceId, periodStart);
		const resubmitted = await getTimesheet(db, resourceId, periodStart);
		expect(resubmitted?.id).toBe(submitted!.id); // same row, not a duplicate
		expect(resubmitted?.status).toBe('submitted');
		expect(resubmitted?.rejectionReason).toBeNull();
	});
});
