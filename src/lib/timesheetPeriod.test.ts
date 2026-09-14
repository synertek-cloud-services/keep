import { describe, it, expect } from 'vitest';
import { periodStartFor, periodEndFor } from './timesheetPeriod';

function utcDate(y: number, m: number, d: number): number {
	return Date.UTC(y, m - 1, d) / 1000;
}

describe('periodStartFor', () => {
	it('returns the same Monday for every day of that week', () => {
		const monday = utcDate(2026, 8, 3); // a Monday
		expect(periodStartFor(monday)).toBe(monday);
		expect(periodStartFor(utcDate(2026, 8, 4))).toBe(monday); // Tuesday
		expect(periodStartFor(utcDate(2026, 8, 6))).toBe(monday); // Thursday
		expect(periodStartFor(utcDate(2026, 8, 9))).toBe(monday); // Sunday
	});

	it('rolls a Sunday back to the preceding Monday, not forward', () => {
		const sunday = utcDate(2026, 8, 9);
		const monday = utcDate(2026, 8, 3);
		expect(periodStartFor(sunday)).toBe(monday);
	});

	it('crosses a month boundary correctly', () => {
		// 2026-08-31 is a Monday; 2026-09-01/02 fall in the same week.
		const monday = utcDate(2026, 8, 31);
		expect(periodStartFor(utcDate(2026, 9, 1))).toBe(monday);
		expect(periodStartFor(utcDate(2026, 9, 2))).toBe(monday);
	});
});

describe('periodEndFor', () => {
	it('is exactly 6 days after periodStart', () => {
		const monday = utcDate(2026, 8, 3);
		expect(periodEndFor(monday)).toBe(utcDate(2026, 8, 9));
	});
});
