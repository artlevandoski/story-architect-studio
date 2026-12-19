// Wall-clock time in an IANA zone. Timed events are stored as UTC instants plus
// a zone; recurrence repeats the original local wall-clock time, so a weekly
// 7 PM session stays at 7 PM on both sides of a daylight saving change.

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

export function isValidZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length > 64 || !zone) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

export interface WallClock { date: string; time: string; seconds: number }

/** The local date ("YYYY-MM-DD") and time ("HH:MM") of an instant in a zone. */
export function wallClock(instant: number | string | Date, zone: string): WallClock {
  const ms = typeof instant === 'number' ? instant : new Date(instant).getTime();
  const parts = formatter(zone).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  const hour = get('hour') === '24' ? '00' : get('hour');
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}`, seconds: Number(get('second')) };
}

/** Offset of a zone from UTC at an instant, in milliseconds (positive east of UTC). */
export function zoneOffsetMs(instant: number, zone: string): number {
  const w = wallClock(instant, zone);
  const asUtc = Date.UTC(Number(w.date.slice(0, 4)), Number(w.date.slice(5, 7)) - 1, Number(w.date.slice(8, 10)),
    Number(w.time.slice(0, 2)), Number(w.time.slice(3, 5)), w.seconds);
  return asUtc - Math.floor(instant / 1000) * 1000;
}

export type ResolvedTime =
  | { status: 'ok'; instant: string }
  /** The local time does not exist (clocks jumped forward). `instant` is the time shifted forward by the gap. */
  | { status: 'skipped'; instant: string; shiftedTo: string }
  /** The local time happens twice (clocks fell back). */
  | { status: 'ambiguous'; earlier: string; later: string };

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const isValidTime = (v: unknown): v is string => typeof v === 'string' && TIME_RE.test(v);

/** Converts a local date and time in a zone to a UTC instant, reporting skipped and repeated times. */
export function resolveWallTime(date: string, time: string, zone: string): ResolvedTime {
  const guess = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)),
    Number(time.slice(0, 2)), Number(time.slice(3, 5)));
  const H = 3_600_000;
  const before = zoneOffsetMs(guess - 14 * H, zone);
  const after = zoneOffsetMs(guess + 14 * H, zone);
  const hits = [...new Set([before, after, zoneOffsetMs(guess, zone)])]
    .map((o) => guess - o)
    .filter((t) => { const w = wallClock(t, zone); return w.date === date && w.time === time; })
    .sort((a, b) => a - b);
  const iso = (t: number) => new Date(t).toISOString();
  if (hits.length === 1) return { status: 'ok', instant: iso(hits[0]!) };
  if (hits.length > 1) return { status: 'ambiguous', earlier: iso(hits[0]!), later: iso(hits[hits.length - 1]!) };
  // In a gap: use the offset from before the change, which lands after the gap.
  const t = guess - before;
  return { status: 'skipped', instant: iso(t), shiftedTo: wallClock(t, zone).time };
}

/** The instant for a wall time, choosing the earlier time when repeated and shifting forward when skipped. */
export function instantFor(date: string, time: string, zone: string, prefer: 'earlier' | 'later' = 'earlier'): string {
  const r = resolveWallTime(date, time, zone);
  return r.status === 'ambiguous' ? (prefer === 'later' ? r.later : r.earlier) : r.instant;
}

/** Short zone name such as "EST" or "GMT+1" for an instant, used next to times in another zone. */
export function zoneAbbreviation(instant: string | number, zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'short' }).formatToParts(new Date(instant));
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? zone;
  } catch {
    return zone;
  }
}
