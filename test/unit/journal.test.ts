import { describe, expect, it } from 'vitest';
import { byWorkDay, latestSession, workDay } from '../../shared/journal';

const j = (id: string, createdAt: string, workDate: string | null = null, kind: 'session' | 'entry' = 'session') => ({ id, createdAt, workDate, kind });

describe('journal order', () => {
  it('uses the work date, else the day it was saved where the person is', () => {
    expect(workDay(j('a', '2027-03-02T03:00:00.000Z', '2027-02-20'), 'UTC')).toBe('2027-02-20');
    // 3 am UTC is still the evening before in Denver, and already the next day in Tokyo at 4 pm UTC.
    expect(workDay(j('b', '2027-03-02T03:00:00.000Z'), 'America/Denver')).toBe('2027-03-01');
    expect(workDay(j('c', '2027-03-02T16:00:00.000Z'), 'Asia/Tokyo')).toBe('2027-03-03');
  });

  it('puts the newest work first, then the newest saved', () => {
    const list = [
      j('old-work-added-today', '2027-03-05T12:00:00.000Z', '2027-02-01'),
      j('first', '2027-03-04T12:00:00.000Z', '2027-03-04'),
      j('second', '2027-03-04T18:00:00.000Z', '2027-03-04'),
      j('undated', '2027-03-03T12:00:00.000Z'),
    ];
    expect([...list].sort(byWorkDay('UTC')).map((x) => x.id)).toEqual(['second', 'first', 'undated', 'old-work-added-today']);
    expect(latestSession([...list, j('entry', '2027-03-09T12:00:00.000Z', null, 'entry')], 'UTC')?.id).toBe('second');
    expect(latestSession([])).toBeNull();
  });
});
