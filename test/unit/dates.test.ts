import { describe, expect, it } from 'vitest';
import { addDays, addMonths, bucketTask, eventLocalDates, isValidLocalDate, localDateOf, monthGrid } from '../../shared/dates';

describe('local dates', () => {
  it('validates real calendar dates including leap days', () => {
    expect(isValidLocalDate('2028-02-29')).toBe(true);
    expect(isValidLocalDate('2027-02-29')).toBe(false);
    expect(isValidLocalDate('2026-13-01')).toBe(false);
    expect(isValidLocalDate('2026-12-15T00:00')).toBe(false);
  });

  it('adds days across month, year and DST boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-03-14', 1)).toBe('2027-03-15'); // US DST start
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2026-12-15', -12)).toBe('2025-12-15');
  });

  it('derives the local date of an instant in the viewer\'s zone (midnight boundary)', () => {
    const instant = new Date('2026-12-16T04:30:00Z'); // 11:30 PM on the 15th in New York
    expect(localDateOf(instant, 'America/New_York')).toBe('2026-12-15');
    expect(localDateOf(instant, 'Europe/London')).toBe('2026-12-16');
    expect(localDateOf(new Date('2026-12-16T05:00:00Z'), 'America/New_York')).toBe('2026-12-16');
  });

  it('buckets tasks for Today using the local date, not UTC', () => {
    const today = '2026-12-15';
    expect(bucketTask({ dueDate: '2026-12-14', completedAt: null }, today)).toBe('overdue');
    expect(bucketTask({ dueDate: '2026-12-15', completedAt: null }, today)).toBe('today');
    expect(bucketTask({ dueDate: '2026-12-22', completedAt: null }, today)).toBe('upcoming');
    expect(bucketTask({ dueDate: '2026-12-23', completedAt: null }, today)).toBe('later');
    expect(bucketTask({ dueDate: null, completedAt: null }, today)).toBe('undated');
    expect(bucketTask({ dueDate: '2026-12-14', completedAt: '2026-12-15T01:00:00Z' }, today)).toBe('done');
  });

  it('builds a Monday-first six week month grid', () => {
    const g = monthGrid('2026-12-15');
    expect(g).toHaveLength(42);
    expect(g[0]).toBe('2026-11-30');
    expect(g).toContain('2026-12-31');
  });

  it('expands all-day ranges with an exclusive end', () => {
    expect(eventLocalDates({ allDay: true, startDate: '2026-12-20', endDate: '2026-12-22', startAt: null, endAt: null }))
      .toEqual(['2026-12-20', '2026-12-21']);
  });
});
