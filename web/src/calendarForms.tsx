import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useStudio, useWrite } from './data';
import { api } from './api';
import { newId } from '../../shared/ids';
import { addDays, addMonths, isValidLocalDate, weekdayMondayFirst } from '../../shared/dates';
import { DAY_CODES, DAY_NAMES, FREQUENCIES, describeRule, formatRule, parseRule, type Frequency } from '../../shared/recurrence';
import { resolveWallTime, wallClock, zoneAbbreviation, isValidTime } from '../../shared/zoned';
import {
  EVENT_KINDS, EVENT_KIND_LABELS, REMINDER_LABELS, REMINDER_OFFSETS,
  type CalendarEvent, type CalendarOccurrence, type Project,
} from '../../shared/types';
import { Loading, SaveError, formatDate } from './ui';

export const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const FREQ_LABELS: Record<Frequency, string> = { DAILY: 'Daily', WEEKLY: 'Weekly', MONTHLY: 'Monthly', YEARLY: 'Yearly' };
const UNIT: Record<Frequency, string> = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };

/** Repeat controls. Emits RRULE text, or null for "does not repeat". */
export function RepeatFields({ value, startDate, onChange, idPrefix }: {
  value: string | null; startDate: string; onChange: (rule: string | null) => void; idPrefix: string;
}) {
  const parsed = value ? parseRule(value) : null;
  const r = parsed?.ok ? parsed.rule : null;
  const [freq, setFreq] = useState<Frequency | ''>(r?.freq ?? '');
  const [interval, setIntervalN] = useState(r?.interval ?? 1);
  const [days, setDays] = useState<number[]>(r?.byDay ?? []);
  const [end, setEnd] = useState<'never' | 'count' | 'until'>(r?.count ? 'count' : r?.until ? 'until' : 'never');
  const [count, setCount] = useState(r?.count ?? 10);
  const [until, setUntil] = useState(r?.until ?? addMonths(startDate, 3));
  const startDay = isValidLocalDate(startDate) ? weekdayMondayFirst(startDate) : 0;
  const rule = freq ? {
    freq, interval: Math.min(99, Math.max(1, interval || 1)),
    byDay: freq === 'WEEKLY' && days.length ? days : [], count: end === 'count' ? Math.min(1000, Math.max(1, count || 1)) : null,
    until: end === 'until' && isValidLocalDate(until) ? until : null,
  } : null;
  const text = rule ? formatRule(rule) : null;
  useEffect(() => { if (!parsed || parsed.ok) onChange(text); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  if (parsed && !parsed.ok) {
    return <p className="muted small">This repeats in a way the studio cannot edit ({parsed.reason}). It is kept as it is.</p>;
  }
  const toggleDay = (d: number) => setDays((cur) => {
    const base = cur.length ? cur : [startDay];
    const next = base.includes(d) ? base.filter((x) => x !== d) : [...base, d].sort((a, b) => a - b);
    return next.length ? next : [d];
  });
  const shownDays = days.length ? days : [startDay];
  return (
    <fieldset className="repeat">
      <legend>Repeat</legend>
      <div className="row tight wrap">
        <label className="field inline"><span className="sr-only">How often</span>
          <select id={idPrefix + '-freq'} value={freq} onChange={(e) => setFreq(e.target.value as Frequency | '')}>
            <option value="">Does not repeat</option>
            {FREQUENCIES.map((f) => <option key={f} value={f}>{FREQ_LABELS[f]}</option>)}
          </select>
        </label>
        {freq && (
          <label className="field inline">Every
            <input type="number" min={1} max={99} value={interval} onChange={(e) => setIntervalN(Number(e.target.value))} className="narrow" />
            <span>{UNIT[freq]}{interval === 1 ? '' : 's'}</span>
          </label>
        )}
      </div>
      {freq === 'WEEKLY' && (
        <div className="weekdays" role="group" aria-label="Repeat on">
          {DAY_CODES.map((code, d) => (
            <button key={code} type="button" className="day-toggle" aria-pressed={shownDays.includes(d)} onClick={() => toggleDay(d)}
              aria-label={DAY_NAMES[d]}>{DAY_NAMES[d]!.slice(0, 2)}</button>
          ))}
        </div>
      )}
      {freq && (
        <div className="row tight wrap">
          <label className="field inline"><span className="sr-only">Ends</span>
            <select value={end} onChange={(e) => setEnd(e.target.value as typeof end)}>
              <option value="never">Never ends</option>
              <option value="count">Ends after</option>
              <option value="until">Ends on</option>
            </select>
          </label>
          {end === 'count' && (
            <label className="field inline"><input type="number" min={1} max={1000} value={count} onChange={(e) => setCount(Number(e.target.value))} className="narrow" aria-label="Number of times" /> times</label>
          )}
          {end === 'until' && <label className="field inline"><span className="sr-only">Last date</span><input type="date" value={until} min={startDate} onChange={(e) => setUntil(e.target.value)} /></label>}
        </div>
      )}
      {rule && isValidLocalDate(startDate) && <p className="muted small">{describeRule(rule, startDate)}.</p>}
    </fieldset>
  );
}

function ReminderFields({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  const options = [...new Set([...REMINDER_OFFSETS, ...value])].sort((a, b) => a - b);
  const label = (m: number) => REMINDER_LABELS[m] ?? (m % 1440 === 0 ? `${m / 1440} days before` : m % 60 === 0 ? `${m / 60} hours before` : `${m} minutes before`);
  return (
    <fieldset className="reminders">
      <legend>Reminders</legend>
      <div className="row tight wrap">
        {options.map((m) => (
          <label key={m} className="check">
            <input type="checkbox" checked={value.includes(m)} disabled={!value.includes(m) && value.length >= 5}
              onChange={(e) => onChange(e.target.checked ? [...value, m].sort((a, b) => a - b) : value.filter((x) => x !== m))} />
            {label(m)}
          </label>
        ))}
      </div>
      <p className="muted small">Reminders appear in the studio while it is open. All-day reminders count from 9:00 AM.</p>
    </fieldset>
  );
}

function ZoneSelect({ value, onChange }: { value: string; onChange: (z: string) => void }) {
  const zones = useMemo(() => {
    const list = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    return [...new Set([deviceZone(), value, 'UTC', ...list])];
  }, [value]);
  return (
    <label className="field">Time zone
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {zones.map((z) => <option key={z} value={z}>{z.replaceAll('_', ' ')}{z === deviceZone() ? ' (this device)' : ''}</option>)}
      </select>
    </label>
  );
}

/** How the form was opened: a new event, one event or occurrence, or a whole series. */
export type EventEditMode =
  | { kind: 'create' }
  | { kind: 'edit'; event: CalendarEvent }
  | { kind: 'occurrence'; series: CalendarEvent; occurrence: CalendarOccurrence }
  | { kind: 'series'; seriesId: string };

export function EventForm(props: {
  projects: Project[]; defaultDate: string; defaultProjectId?: string; onDone: (e: CalendarEvent) => void; mode?: EventEditMode;
}) {
  const mode = props.mode ?? { kind: 'create' };
  const [series, setSeries] = useState<CalendarEvent | null>(null);
  const [loadError, setLoadError] = useState('');
  const { ws } = useStudio();
  useEffect(() => {
    if (mode.kind !== 'series') return;
    api.get<CalendarEvent>(`/api/w/${ws}/events/${mode.seriesId}`).then(setSeries, () => setLoadError('This series could not be loaded.'));
  }, [mode.kind === 'series' ? mode.seriesId : '']); // eslint-disable-line react-hooks/exhaustive-deps
  if (mode.kind === 'series') {
    if (loadError) return <p className="save-error" role="alert">{loadError}</p>;
    if (!series) return <Loading />;
    return <EventFormBody {...props} mode={{ kind: 'edit', event: series }} seriesEdit />;
  }
  return <EventFormBody {...props} mode={mode} />;
}

function EventFormBody({ projects, defaultDate, defaultProjectId = '', onDone, mode, seriesEdit = false }: {
  projects: Project[]; defaultDate: string; defaultProjectId?: string; onDone: (e: CalendarEvent) => void;
  mode: Exclude<EventEditMode, { kind: 'series' }>; seriesEdit?: boolean;
}) {
  const w = useWrite();
  const [id] = useState(newId);
  const source: CalendarEvent | null = mode.kind === 'edit' ? mode.event : mode.kind === 'occurrence' ? mode.occurrence : null;
  const isOccurrence = mode.kind === 'occurrence' || !!source?.seriesId;
  const canRepeat = mode.kind === 'create' || (mode.kind === 'edit' && !source?.seriesId);
  const initialZone = source?.zone ?? deviceZone();
  const startWall = source && !source.allDay ? wallClock(source.startAt!, initialZone) : null;
  const endWall = source && !source.allDay ? wallClock(source.endAt!, initialZone) : null;

  const [title, setTitle] = useState(source?.title ?? '');
  const [kind, setKind] = useState<string>(source?.kind ?? 'work_session');
  const [projectId, setProjectId] = useState(source ? source.projectId ?? '' : defaultProjectId);
  const [allDay, setAllDay] = useState(source?.allDay ?? false);
  const [date, setDate] = useState(source ? (source.allDay ? source.startDate! : startWall!.date) : defaultDate);
  const [lastDay, setLastDay] = useState(source?.allDay ? addDays(source.endDate!, -1) : defaultDate);
  const [start, setStart] = useState(startWall?.time ?? '19:00');
  const [end, setEnd] = useState(endWall?.time ?? '21:00');
  const [zone, setZone] = useState(initialZone);
  const [recurrence, setRecurrence] = useState<string | null>(canRepeat ? source?.recurrence ?? null : null);
  const [reminders, setReminders] = useState<number[]>(source?.reminders ?? []);
  const [notes, setNotes] = useState(source?.notes ?? '');
  const [choice, setChoice] = useState<'earlier' | 'later'>('earlier');
  const [gapOk, setGapOk] = useState(false);
  const [problem, setProblem] = useState('');

  // Daylight saving: a local time can be skipped (spring) or happen twice (autumn). Ask, never guess silently.
  const resolvedStart = !allDay && isValidLocalDate(date) && isValidTime(start) ? resolveWallTime(date, start, zone) : null;
  const endDate = !allDay && isValidTime(end) && isValidTime(start) && end < start ? addDays(date, 1) : date;
  const resolvedEnd = !allDay && isValidLocalDate(endDate) && isValidTime(end) ? resolveWallTime(endDate, end, zone) : null;
  const pick = (r: typeof resolvedStart) => (!r ? null : r.status === 'ambiguous' ? (choice === 'later' ? r.later : r.earlier) : r.instant);
  const skipped = [resolvedStart, resolvedEnd].find((r) => r?.status === 'skipped') as Extract<NonNullable<typeof resolvedStart>, { status: 'skipped' }> | undefined;
  const ambiguous = [resolvedStart, resolvedEnd].find((r) => r?.status === 'ambiguous') as Extract<NonNullable<typeof resolvedStart>, { status: 'ambiguous' }> | undefined;
  useEffect(() => setGapOk(false), [date, start, end, zone]);

  const submit = async (e?: FormEvent, revision?: number) => {
    e?.preventDefault();
    setProblem('');
    if (!title.trim()) return;
    if (skipped && !gapOk) return setProblem('Confirm the adjusted time first.');
    const body: Record<string, unknown> = { title, kind, zone, notes, reminders, allDay };
    if (allDay) {
      if (lastDay < date) return setProblem('The last day must be on or after the first day.');
      body.startDate = date;
      body.endDate = addDays(lastDay, 1); // stored exclusive
    } else {
      body.startAt = pick(resolvedStart);
      body.endAt = pick(resolvedEnd);
      if (!body.startAt || !body.endAt) return setProblem('Enter a valid date and times.');
    }
    if (!isOccurrence) body.projectId = projectId || null;
    if (canRepeat) body.recurrence = recurrence;
    let saved: CalendarEvent | undefined;
    if (mode.kind === 'create') saved = await w.run<CalendarEvent>('POST', '/events', { id, ...body });
    else if (mode.kind === 'occurrence') saved = await w.run<CalendarEvent>('POST', `/events/${mode.series.id}/override`, { id, date: mode.occurrence.occurrenceDate, ...body });
    else saved = await w.run<CalendarEvent>('PATCH', `/events/${mode.event.id}`, { ...body, revision: revision ?? mode.event.revision });
    if (saved) onDone(saved);
  };

  const conflict = w.error?.code === 'conflict' ? (w.error.current as CalendarEvent | undefined) : undefined;
  return (
    <form className="stack" onSubmit={submit}>
      {mode.kind === 'occurrence' && <p className="muted small">Changes apply only to {formatDate(mode.occurrence.occurrenceDate!, { weekday: 'long', month: 'long', day: 'numeric' })}. The rest of the series stays as it is.</p>}
      {seriesEdit && <p className="muted small">Changes apply to every occurrence. Occurrences you edited on their own keep their changes.</p>}
      <label className="field">Title<input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={300} autoFocus /></label>
      <div className="two">
        <label className="field">Type
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {EVENT_KINDS.map((k) => <option key={k} value={k}>{EVENT_KIND_LABELS[k]}</option>)}
          </select>
        </label>
        <label className="field">Project
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={isOccurrence}>
            <option value="">Personal / unassigned</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      </div>
      <label className="check"><input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> All day</label>
      {allDay ? (
        <div className="two">
          <label className="field">First day<input type="date" value={date} required onChange={(e) => setDate(e.target.value)} /></label>
          <label className="field">Last day<input type="date" value={lastDay} min={date} required onChange={(e) => setLastDay(e.target.value)} /></label>
        </div>
      ) : (
        <>
          <div className="three">
            <label className="field">Date<input type="date" value={date} required onChange={(e) => setDate(e.target.value)} /></label>
            <label className="field">Starts<input type="time" value={start} required onChange={(e) => setStart(e.target.value)} /></label>
            <label className="field">Ends<input type="time" value={end} required onChange={(e) => setEnd(e.target.value)} /></label>
          </div>
          {endDate !== date && <p className="muted small">Ends the next day, {formatDate(endDate)}.</p>}
          <ZoneSelect value={zone} onChange={setZone} />
          {skipped && (
            <div className="conflict" role="alert">
              <p>That time does not exist in {zone.replaceAll('_', ' ')} on {formatDate(date)}: the clocks move forward. It will be saved as <strong>{skipped.shiftedTo}</strong>.</p>
              <label className="check"><input type="checkbox" checked={gapOk} onChange={(e) => setGapOk(e.target.checked)} /> Use {skipped.shiftedTo}</label>
            </div>
          )}
          {ambiguous && (
            <fieldset className="conflict" role="group" aria-label="Choose which time">
              <legend>That time happens twice in {zone.replaceAll('_', ' ')} when the clocks go back. Which one?</legend>
              <label className="check"><input type="radio" name="dst" checked={choice === 'earlier'} onChange={() => setChoice('earlier')} /> The first ({zoneAbbreviation(ambiguous.earlier, zone)})</label>
              <label className="check"><input type="radio" name="dst" checked={choice === 'later'} onChange={() => setChoice('later')} /> The second ({zoneAbbreviation(ambiguous.later, zone)})</label>
            </fieldset>
          )}
        </>
      )}
      {canRepeat && <RepeatFields value={recurrence} startDate={date} onChange={setRecurrence} idPrefix={'ev-' + id} />}
      {canRepeat && recurrence && !allDay && <p className="muted small">Each occurrence keeps {start} local time in {zone.replaceAll('_', ' ')}, also after daylight saving changes.</p>}
      <ReminderFields value={reminders} onChange={setReminders} />
      <label className="field">Notes <span className="muted">(optional)</span><textarea rows={3} value={notes} maxLength={5000} onChange={(e) => setNotes(e.target.value)} /></label>
      {problem && <p className="save-error" role="alert">{problem}</p>}
      {conflict ? (
        <div className="conflict" role="alert">
          <p><strong>This event changed elsewhere.</strong> Saved now: “{conflict.title}”{conflict.allDay ? `, ${conflict.startDate}` : `, ${new Date(conflict.startAt!).toLocaleString()}`}. Your changes are still in the form.</p>
          {mode.kind === 'edit' && <button type="button" className="btn primary" onClick={() => submit(undefined, conflict.revision)}>Save my changes over it</button>}
        </div>
      ) : <SaveError error={w.error} onRetry={submit} />}
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : mode.kind === 'create' ? 'Add to calendar' : 'Save changes'}</button>
    </form>
  );
}
