// Date-only values are local calendar dates ("YYYY-MM-DD"). They are compared as
// strings and never converted through UTC, so a task due "2026-12-15" stays on
// the 15th in every time zone.

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidLocalDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysInMonth(y, mo);
}

export function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

/** The user's local calendar date for an instant, in the given IANA zone (defaults to the runtime zone). */
export function localDateOf(instant: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Calendar arithmetic on a local date string; independent of time zones and DST. */
export function addDays(date: string, days: number): string {
  const m = DATE_RE.exec(date);
  if (!m) throw new Error('Invalid local date');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return d.toISOString().slice(0, 10);
}

export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Monday-first weekday index (0 = Monday) of a local date. */
export function weekdayMondayFirst(date: string): number {
  const m = DATE_RE.exec(date)!;
  const dow = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
  return (dow + 6) % 7;
}

/** The 6-week (42 day) grid that contains the month of `date`, starting on a Monday. */
export function monthGrid(date: string): string[] {
  const first = date.slice(0, 8) + '01';
  const start = addDays(first, -weekdayMondayFirst(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function addMonths(date: string, months: number): string {
  const m = DATE_RE.exec(date)!;
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + months;
  const y = Math.floor(total / 12), mo = (total % 12) + 1;
  const d = Math.min(Number(m[3]), daysInMonth(y, mo));
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export interface TaskDates { dueDate: string | null; completedAt: string | null; nextDue?: string | null; occurrenceDate?: string | null }

/** The date a task row stands for: a calendar occurrence, the next open occurrence of a repeating task, or the due date. */
export function effectiveDue(task: TaskDates): string | null {
  if (task.occurrenceDate) return task.occurrenceDate;
  return task.nextDue !== undefined ? task.nextDue : task.dueDate;
}

export type TaskBucket = 'overdue' | 'today' | 'upcoming' | 'later' | 'undated' | 'done';

/** Dashboard grouping. "upcoming" is the next seven days after today. */
export function bucketTask(task: TaskDates, today: string): TaskBucket {
  if (task.completedAt) return 'done';
  const due = effectiveDue(task);
  if (!due) return 'undated';
  const c = compareDates(due, today);
  if (c < 0) return 'overdue';
  if (c === 0) return 'today';
  return compareDates(due, addDays(today, 7)) <= 0 ? 'upcoming' : 'later';
}

/** Local date that a timed event starts on, in the viewer's zone. */
export function eventLocalDates(ev: { allDay: boolean; startAt: string | null; endAt: string | null; startDate: string | null; endDate: string | null }, timeZone?: string): string[] {
  if (ev.allDay && ev.startDate && ev.endDate) {
    const out: string[] = [];
    for (let d = ev.startDate; compareDates(d, ev.endDate) < 0 && out.length < 366; d = addDays(d, 1)) out.push(d);
    return out;
  }
  if (ev.startAt) return [localDateOf(new Date(ev.startAt), timeZone)];
  return [];
}
