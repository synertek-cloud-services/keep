// PURE — no DB. A time entry's workDate is already stored as the literal
// UTC-midnight instant for the organization-local calendar date the work was
// performed on (see the ticket time-entry action's
// `Date.parse(workDateStr + 'T00:00:00Z')`), so no further timezone
// conversion is needed here — the calendar date is already baked in.

const DAY_SECONDS = 86_400;

// Monday(0) .. Sunday(6), independent of getUTCDay()'s Sunday-first ordering.
function isoWeekday(workDate: number): number {
	return (new Date(workDate * 1000).getUTCDay() + 6) % 7;
}

/** The Monday 00:00 UTC instant of the calendar week containing workDate. */
export function periodStartFor(workDate: number): number {
	return workDate - isoWeekday(workDate) * DAY_SECONDS;
}

/** The Sunday 00:00 UTC instant of the same week — the period's last day. */
export function periodEndFor(periodStart: number): number {
	return periodStart + 6 * DAY_SECONDS;
}
