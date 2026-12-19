import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Link } from '../router';
import { QUEUED, useResource, useStudio, useWrite } from '../data';
import { api } from '../api';
import { Dialog, Empty, ErrorRetry, Icon, Loading, ProjectBadge, SaveError, TaskRow, formatDate, repeatText, useConfirm } from '../ui';
import { TaskForm } from '../forms';
import { EventForm, deviceZone, type EventEditMode } from '../calendarForms';
import { CalendarFiles } from './CalendarFiles';
import { addDays, addMonths, bucketTask, effectiveDue, eventLocalDates, isValidLocalDate, monthGrid, weekdayMondayFirst } from '../../../shared/dates';
import { instantFor, wallClock, zoneAbbreviation } from '../../../shared/zoned';
import { newId } from '../../../shared/ids';
import {
  EVENT_KINDS, EVENT_KIND_LABELS, PRIORITIES, REMINDER_LABELS,
  type CalendarEvent, type CalendarOccurrence, type CalendarRange, type EventKind, type Project, type Task,
} from '../../../shared/types';

export function CalendarPage() {
  const projects = useResource<Project[]>('/projects');
  return (
    <div className="page">
      <h1>Calendar</h1>
      <CalendarView projects={projects.data ?? []} />
    </div>
  );
}

type Mode = 'month' | 'week' | 'day' | 'agenda';
type Show = 'all' | 'tasks' | 'events';
interface DayEntry { tasks: Task[]; events: CalendarOccurrence[] }
const MODES: { key: Mode; label: string }[] = [
  { key: 'month', label: 'Month' }, { key: 'week', label: 'Week' }, { key: 'day', label: 'Day' }, { key: 'agenda', label: 'Agenda' },
];
const MODE_KEY = 'sas.calendarMode';

export function CalendarView({ projectId, projects }: { projectId?: string; projects: Project[] }) {
  const { today } = useStudio();
  const [mode, setModeState] = useState<Mode>(() => {
    const saved = localStorage.getItem(MODE_KEY) as Mode | null;
    if (saved && MODES.some((m) => m.key === saved)) return saved;
    return matchMedia('(max-width: 760px)').matches ? 'agenda' : 'month';
  });
  const setMode = (m: Mode) => { setModeState(m); localStorage.setItem(MODE_KEY, m); };
  const [selected, setSelected] = useState(today);
  const [filter, setFilter] = useState(projectId ?? '');
  const [show, setShow] = useState<Show>('all');
  const [kind, setKind] = useState<EventKind | ''>('');
  const [priority, setPriority] = useState('');
  const [adding, setAdding] = useState<'task' | 'event' | 'files' | null>(null);
  const [openEvent, setOpenEvent] = useState<CalendarOccurrence | null>(null);
  const [editing, setEditing] = useState<EventEditMode | null>(null);
  const [editTask, setEditTask] = useState<Task | null>(null);
  const project = projectId ?? filter;

  const grid = monthGrid(selected);
  const weekStart = addDays(selected, -weekdayMondayFirst(selected));
  const [from, to] = mode === 'month' ? [grid[0]!, grid[41]!]
    : mode === 'week' ? [weekStart, addDays(weekStart, 6)]
    : mode === 'day' ? [selected, selected] : [selected, addDays(selected, 13)];
  const qs = `/calendar?from=${from}&to=${to}${project && project !== 'none' ? `&project=${project}` : ''}`;
  const range = useResource<CalendarRange>(qs);
  const open = useResource<Task[]>('/tasks?status=open');

  const matchesProject = (pid: string | null) => !project || (project === 'none' ? !pid : pid === project);
  const tasks = show === 'events' ? [] : (range.data?.tasks ?? []).filter((t) => matchesProject(t.projectId) && (!priority || t.priority === priority));
  const events = show === 'tasks' ? [] : (range.data?.events ?? []).filter((e) => matchesProject(e.projectId) && (!kind || e.kind === kind));
  const overdue = show === 'events' ? [] : (open.data ?? []).filter((t) => bucketTask(t, today) === 'overdue' && matchesProject(t.projectId) && (!priority || t.priority === priority));

  const byDate = new Map<string, DayEntry>();
  const slot = (d: string) => byDate.get(d) ?? (byDate.set(d, { tasks: [], events: [] }), byDate.get(d)!);
  for (const t of tasks) { const d = effectiveDue(t); if (d) slot(d).tasks.push(t); }
  for (const e of events) for (const d of eventLocalDates(e)) if (d >= from && d <= to) slot(d).events.push(e);
  for (const e of byDate.values()) e.events.sort((a, b) => Number(!a.allDay) - Number(!b.allDay) || (a.startAt ?? '').localeCompare(b.startAt ?? ''));

  const step = (dir: number) => setSelected(
    mode === 'month' ? addMonths(selected, dir) : mode === 'week' ? addDays(selected, dir * 7) : mode === 'day' ? addDays(selected, dir) : addDays(selected, dir * 14),
  );
  const stepLabel = { month: 'month', week: 'week', day: 'day', agenda: 'two weeks' }[mode];
  const title = mode === 'month' ? formatDate(selected, { month: 'long', year: 'numeric' })
    : mode === 'day' ? formatDate(selected, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    : `${formatDate(from, { month: 'short', day: 'numeric' })} – ${formatDate(to, { month: 'short', day: 'numeric', year: 'numeric' })}`;
  const move = useMove();
  const defaultProject = projectId ?? (filter !== 'none' ? filter : '');

  return (
    <div className="calendar">
      <div className="cal-toolbar">
        <div className="row tight">
          <button type="button" className="btn icon-btn" onClick={() => step(-1)} aria-label={`Previous ${stepLabel}`}><Icon name="left" /></button>
          <button type="button" className="btn" onClick={() => setSelected(today)}>Today</button>
          <button type="button" className="btn icon-btn" onClick={() => step(1)} aria-label={`Next ${stepLabel}`}><Icon name="right" /></button>
          <h2 className="cal-title" aria-live="polite">{title}</h2>
        </div>
        <div className="row tight wrap">
          <label className="sr-only" htmlFor="cal-date">Go to date</label>
          <input id="cal-date" type="date" value={selected} onChange={(e) => isValidLocalDate(e.target.value) && setSelected(e.target.value)} />
          <div className="segmented" role="group" aria-label="Calendar view">
            {MODES.map((m) => <button key={m.key} type="button" aria-pressed={mode === m.key} onClick={() => setMode(m.key)}>{m.label}</button>)}
          </div>
          <button type="button" className="btn" onClick={() => setAdding('task')}><Icon name="plus" /> Task</button>
          <button type="button" className="btn primary" onClick={() => setAdding('event')}><Icon name="plus" /> Event</button>
        </div>
      </div>
      <div className="row tight wrap cal-filters" role="group" aria-label="Filters">
        {!projectId && (
          <label className="field inline"><span className="sr-only">Project</span>
            <select value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">All projects</option>
              <option value="none">Personal / unassigned</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <label className="field inline"><span className="sr-only">Show</span>
          <select value={show} onChange={(e) => setShow(e.target.value as Show)}>
            <option value="all">Tasks and events</option>
            <option value="tasks">Tasks only</option>
            <option value="events">Events only</option>
          </select>
        </label>
        <label className="field inline"><span className="sr-only">Event type</span>
          <select value={kind} onChange={(e) => setKind(e.target.value as EventKind | '')} disabled={show === 'tasks'}>
            <option value="">All event types</option>
            {EVENT_KINDS.map((k) => <option key={k} value={k}>{EVENT_KIND_LABELS[k]}</option>)}
          </select>
        </label>
        <label className="field inline"><span className="sr-only">Task priority</span>
          <select value={priority} onChange={(e) => setPriority(e.target.value)} disabled={show === 'events'}>
            <option value="">Any priority</option>
            {PRIORITIES.map((p) => <option key={p} value={p}>{p[0]!.toUpperCase() + p.slice(1)} priority</option>)}
          </select>
        </label>
        <button type="button" className="btn small" onClick={() => setAdding('files')}><Icon name="download" size={16} /> Calendar files</button>
      </div>

      {range.error ? <ErrorRetry error={range.error} onRetry={range.reload} what="the calendar" /> :
        !range.data ? <Loading /> : mode === 'month' ? (
          <>
            <MonthGrid grid={grid} selected={selected} today={today} byDate={byDate} projects={projects} onSelect={setSelected} onMove={move.run} />
            <DayPanel date={selected} today={today} entry={byDate.get(selected)} projects={projects} onOpen={setOpenEvent} onEditTask={setEditTask} />
          </>
        ) : mode === 'agenda' ? (
          <Agenda from={from} today={today} byDate={byDate} overdue={selected === today ? overdue : []} projects={projects} onOpen={setOpenEvent} onEditTask={setEditTask} />
        ) : (
          <TimeGrid days={mode === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)) : [selected]}
            today={today} byDate={byDate} projects={projects} onOpen={setOpenEvent} onEditTask={setEditTask}
            onPickDay={(d) => { setSelected(d); setMode('day'); }} />
        )}
      <SaveError error={move.error} />

      <Dialog open={adding === 'task'} title="Add dated task" onClose={() => setAdding(null)}>
        <TaskForm projects={projects} defaultProjectId={defaultProject} defaultDate={selected} onDone={() => setAdding(null)} />
      </Dialog>
      <Dialog open={adding === 'event'} title="Add calendar event" onClose={() => setAdding(null)}>
        {adding === 'event' && <EventForm projects={projects} defaultProjectId={defaultProject} defaultDate={selected} onDone={() => setAdding(null)} />}
      </Dialog>
      <Dialog open={adding === 'files'} title="Calendar files" onClose={() => setAdding(null)}>
        {adding === 'files' && <CalendarFiles projectId={projectId} projects={projects} />}
      </Dialog>
      <Dialog open={!!openEvent && !editing} title={openEvent?.title ?? 'Event'} onClose={() => setOpenEvent(null)}>
        {openEvent && <EventDetails occ={openEvent} projects={projects} onEdit={setEditing} onClose={() => setOpenEvent(null)} />}
      </Dialog>
      <Dialog open={!!editing} title={editing?.kind === 'occurrence' ? 'Edit this occurrence' : editing?.kind === 'series' ? 'Edit all occurrences' : 'Edit event'}
        onClose={() => setEditing(null)}>
        {editing && <EventForm projects={projects} defaultDate={selected} mode={editing} onDone={() => { setEditing(null); setOpenEvent(null); }} />}
      </Dialog>
      <Dialog open={!!editTask} title="Edit task" onClose={() => setEditTask(null)}>
        {editTask && <TaskForm projects={projects} task={editTask} onDone={() => setEditTask(null)} />}
      </Dialog>
    </div>
  );
}

// ---------- moving ----------

type Movable = { type: 'task'; task: Task } | { type: 'event'; event: CalendarOccurrence };

/** Whether something can be moved by dragging; series occurrences are edited instead. */
const movable = (m: Movable) => m.type === 'task' ? !m.task.recurrence && !m.task.completedAt : !m.event.recurrence;

/**
 * Moves a task's due date or an event's date, keeping an event's local start
 * time in its own zone. Undo restores the previous values.
 */
function useMove() {
  const { ws, toast, invalidate } = useStudio();
  const w = useWrite();
  const run = async (m: Movable, date: string) => {
    if (m.type === 'task') {
      const t = m.task;
      if (t.dueDate === date) return;
      const r = await w.runQueued<Task>('PATCH', `/tasks/${t.id}`, { dueDate: date, revision: t.revision }, `Move: ${t.title} to ${formatDate(date)}`);
      if (!r || r === QUEUED) return;
      toast(`Moved “${t.title}” to ${formatDate(date)}`, { label: 'Undo', run: () => undo(`/tasks/${t.id}`, { dueDate: t.dueDate, revision: r.revision }) });
      return;
    }
    const e = m.event;
    const viewerDate = eventLocalDates(e)[0]!;
    const delta = Math.round((Date.parse(date) - Date.parse(viewerDate)) / 86_400_000);
    if (!delta) return;
    let body: Record<string, unknown>, back: Record<string, unknown>;
    if (e.allDay) {
      body = { allDay: true, startDate: addDays(e.startDate!, delta), endDate: addDays(e.endDate!, delta) };
      back = { allDay: true, startDate: e.startDate, endDate: e.endDate };
    } else {
      const wc = wallClock(e.startAt!, e.zone);
      const startAt = instantFor(addDays(wc.date, delta), wc.time, e.zone);
      body = { allDay: false, startAt, endAt: new Date(Date.parse(startAt) + Date.parse(e.endAt!) - Date.parse(e.startAt!)).toISOString() };
      back = { allDay: false, startAt: e.startAt, endAt: e.endAt };
    }
    const r = await w.runQueued<CalendarEvent>('PATCH', `/events/${e.id}`, { ...body, revision: e.revision }, `Move: ${e.title} to ${formatDate(date)}`);
    if (r && r !== QUEUED) toast(`Moved “${e.title}” to ${formatDate(date)}`, { label: 'Undo', run: () => undo(`/events/${e.id}`, { ...back, revision: r.revision }) });
  };
  const undo = (path: string, body: Record<string, unknown>) => {
    api.write('PATCH', `/api/w/${ws}${path}`, body, newId())
      .then(() => { invalidate(); toast('Move undone'); }, (err: Error) => toast('Could not undo: ' + err.message));
  };
  return { run, error: w.error };
}

// ---------- month ----------

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DRAG_TYPE = 'application/x-studio-item';

function MonthGrid({ grid, selected, today, byDate, projects, onSelect, onMove }: {
  grid: string[]; selected: string; today: string; byDate: Map<string, DayEntry>;
  projects: Project[]; onSelect: (d: string) => void; onMove: (m: Movable, date: string) => void;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const moved = useRef(false);
  const dragging = useRef<Movable | null>(null);
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => {
    if (moved.current) refs.current.get(selected)?.focus();
    moved.current = false;
  }, [selected]);
  const month = selected.slice(0, 7);
  const onKey = (e: KeyboardEvent) => {
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    moved.current = true;
    onSelect(addDays(selected, delta));
  };
  const color = (pid: string | null) => projects.find((p) => p.id === pid)?.color ?? '#5E6E8C';
  const drop = (d: string) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const m = dragging.current;
    dragging.current = null;
    if (m) onMove(m, d);
  };
  return (
    <div className="month" role="grid" aria-label="Month" onKeyDown={onKey}>
      <div className="month-row head" role="row">{WEEKDAYS.map((d) => <span key={d} role="columnheader">{d}</span>)}</div>
      {Array.from({ length: 6 }, (_, w) => (
        <div className="month-row" role="row" key={w}>
          {grid.slice(w * 7, w * 7 + 7).map((d) => {
            const e = byDate.get(d);
            const entries: { key: string; label: string; done: boolean; pid: string | null; task: boolean; m: Movable }[] = [
              ...(e?.tasks ?? []).map((t) => ({ key: t.id + (t.occurrenceDate ?? ''), label: t.title, done: !!t.completedAt, pid: t.projectId, task: true, m: { type: 'task', task: t } as Movable })),
              ...(e?.events ?? []).map((ev) => ({ key: ev.key + d, label: ev.title, done: false, pid: ev.projectId, task: false, m: { type: 'event', event: ev } as Movable })),
            ];
            const nt = e?.tasks.length ?? 0, ne = e?.events.length ?? 0;
            const count = `${nt} ${nt === 1 ? 'task' : 'tasks'}, ${ne} ${ne === 1 ? 'event' : 'events'}`;
            return (
              <div key={d} role="gridcell" aria-selected={d === selected}
                className={'day' + (d.slice(0, 7) !== month ? ' other' : '') + (d === today ? ' is-today' : '') + (d === selected ? ' selected' : '') + (over === d ? ' drop' : '')}
                onClick={() => onSelect(d)}
                onDragOver={(ev) => { if (dragging.current) { ev.preventDefault(); setOver(d); } }}
                onDragLeave={() => setOver((o) => (o === d ? null : o))} onDrop={drop(d)}>
                <button type="button" className="day-num" ref={(el) => { if (el) refs.current.set(d, el); else refs.current.delete(d); }}
                  tabIndex={d === selected ? 0 : -1}
                  aria-label={`${formatDate(d, { weekday: 'long', month: 'long', day: 'numeric' })}${d === today ? ', today' : ''}, ${count}`}
                  onClick={(ev) => { ev.stopPropagation(); onSelect(d); }}>{Number(d.slice(8))}</button>
                <span className="chips" aria-hidden="true">
                  {entries.slice(0, 3).map((x) => (
                    <span key={x.key} className={'chip' + (x.done ? ' done' : '') + (x.task ? ' is-task' : '') + (movable(x.m) ? ' movable' : '')}
                      draggable={movable(x.m)}
                      onDragStart={(ev) => { dragging.current = x.m; ev.dataTransfer.setData(DRAG_TYPE, x.key); ev.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnd={() => { dragging.current = null; setOver(null); }}>
                      <span className="swatch" style={{ background: color(x.pid) }} />{x.task ? (x.done ? '✓ ' : '○ ') : ''}{x.label}
                    </span>
                  ))}
                  {entries.length > 3 && <span className="chip more">+{entries.length - 3} more</span>}
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ---------- week and day ----------

const HOUR = 44;
const minutesOf = (iso: string) => { const d = new Date(iso); return d.getHours() * 60 + d.getMinutes(); };
const timeText = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function TimeGrid({ days, today, byDate, projects, onOpen, onEditTask, onPickDay }: {
  days: string[]; today: string; byDate: Map<string, DayEntry>; projects: Project[];
  onOpen: (e: CalendarOccurrence) => void; onEditTask: (t: Task) => void; onPickDay: (d: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(t); }, []);
  const timed = (d: string) => (byDate.get(d)?.events ?? []).filter((e) => !e.allDay);
  const earliest = Math.min(...days.flatMap((d) => timed(d).map((e) => minutesOf(e.startAt!))), 7 * 60);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = Math.max(0, (earliest / 60 - 0.5) * HOUR);
  }, [days[0], days.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const color = (pid: string | null) => projects.find((p) => p.id === pid)?.color ?? '#5E6E8C';
  const single = days.length === 1;
  return (
    <div className={'timegrid' + (single ? ' single' : '')} style={{ ['--cols' as string]: days.length }} ref={scroller}>
      <div className="tg-top">
      <div className="tg-head">
        <span className="tg-gutter" />
        {days.map((d) => (
          <button key={d} type="button" className={'tg-day' + (d === today ? ' is-today' : '')} onClick={() => onPickDay(d)} disabled={single}
            aria-label={`Open ${formatDate(d, { weekday: 'long', month: 'long', day: 'numeric' })}`}>
            <span>{formatDate(d, { weekday: 'short' })}</span> <strong>{Number(d.slice(8))}</strong>
          </button>
        ))}
      </div>
      <div className="tg-allday">
        <span className="tg-gutter muted small">All day</span>
        {days.map((d) => {
          const e = byDate.get(d);
          const allDay = (e?.events ?? []).filter((x) => x.allDay);
          return (
            <div key={d} className="tg-allday-cell" aria-label={`All day, ${formatDate(d)}`}>
              {allDay.map((x) => (
                <button key={x.key} type="button" className="tg-chip" style={{ borderLeftColor: color(x.projectId) }} onClick={() => onOpen(x)}>{x.title}</button>
              ))}
              {(e?.tasks.length ?? 0) > 0 && (
                <ul className="tasks compact">
                  {e!.tasks.map((t) => <TaskRow key={t.id + (t.occurrenceDate ?? '')} task={t} projects={projects} showProject={single} onEdit={onEditTask} compact={!single} />)}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      </div>
      <div className="tg-body">
        <div className="tg-hours" aria-hidden="true">
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} style={{ top: h * HOUR }}>{new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' })}</span>
          ))}
        </div>
        {days.map((d) => {
          const list = timed(d).sort((a, b) => a.startAt!.localeCompare(b.startAt!));
          // Overlapping events share the column in lanes.
          const laneEnds: number[] = [];
          const placed = list.map((e) => {
            const start = minutesOf(e.startAt!);
            const length = Math.max(20, Math.min(1440 - start, (Date.parse(e.endAt!) - Date.parse(e.startAt!)) / 60_000));
            let lane = laneEnds.findIndex((end) => end <= start);
            if (lane < 0) { lane = laneEnds.length; laneEnds.push(0); }
            laneEnds[lane] = start + length;
            return { e, start, length, lane };
          });
          const lanes = Math.max(1, laneEnds.length);
          return (
            <div key={d} className={'tg-col' + (d === today ? ' is-today' : '')} role="group" aria-label={formatDate(d, { weekday: 'long', month: 'long', day: 'numeric' })}>
              {placed.map(({ e, start, length, lane }) => (
                <button key={e.key} type="button" className="tg-event"
                  style={{ top: (start / 60) * HOUR, height: (length / 60) * HOUR - 2, left: `${(lane / lanes) * 100}%`, width: `${100 / lanes}%`, borderLeftColor: color(e.projectId) }}
                  aria-label={`${e.title}, ${timeText(e.startAt!)} to ${timeText(e.endAt!)}, ${EVENT_KIND_LABELS[e.kind]}${e.projectId ? ', ' + (projects.find((p) => p.id === e.projectId)?.name ?? '') : ', personal'}`}
                  onClick={() => onOpen(e)}>
                  <span className="tg-time">{timeText(e.startAt!)}</span> <span className="tg-title">{e.title}</span>
                  {e.recurrence || e.seriesId ? <Icon name="repeat" size={12} /> : null}
                </button>
              ))}
              {d === today && <span className="tg-now" style={{ top: ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR }} aria-hidden="true" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- lists ----------

function eventTime(ev: CalendarOccurrence): string {
  if (ev.allDay) {
    const days = Math.round((Date.parse(ev.endDate!) - Date.parse(ev.startDate!)) / 86_400_000);
    return days > 1 ? `All day · ${days} days` : 'All day';
  }
  return `${timeText(ev.startAt!)} – ${timeText(ev.endAt!)}`;
}

function EventRow({ ev, projects, onOpen }: { ev: CalendarOccurrence; projects: Project[]; onOpen: (e: CalendarOccurrence) => void }) {
  return (
    <li className="event">
      <span className="event-time">{eventTime(ev)}</span>
      <button type="button" className="event-title link-btn" onClick={() => onOpen(ev)}>{ev.title}</button>
      <span className="task-meta"><span className="pill">{EVENT_KIND_LABELS[ev.kind]}</span>
        {(ev.recurrence || ev.seriesId) && <span className="pill repeat"><Icon name="repeat" size={14} /> Repeats</span>}
        {ev.reminders.length > 0 && <span className="muted small" title="Has reminders"><Icon name="bell" size={14} /><span className="sr-only">Has reminders</span></span>}
        {ev.projectId ? <ProjectBadge project={projects.find((p) => p.id === ev.projectId)} /> : <span className="badge muted">Personal</span>}
      </span>
    </li>
  );
}

/** Rescheduling a task changes its single due field. Undo restores the previous date. */
function Reschedule({ task }: { task: Task }) {
  const move = useMove();
  const [date, setDate] = useState(task.dueDate ?? '');
  return (
    <div className="reschedule">
      <label className="sr-only" htmlFor={'mv-' + task.id}>New date for {task.title}</label>
      <input id={'mv-' + task.id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      <button type="button" className="btn small" onClick={async () => {
        if (!isValidLocalDate(date)) return;
        await move.run({ type: 'task', task }, date);
        // The row leaves this day's list, so keep the keyboard on the calendar.
        document.querySelector<HTMLElement>('.month .day-num[tabindex="0"]')?.focus();
      }} disabled={!date || date === task.dueDate}>Move</button>
      <SaveError error={move.error} />
    </div>
  );
}

function DayList({ entry, projects, onOpen, onEditTask, reschedule = false }: {
  entry: DayEntry; projects: Project[]; onOpen: (e: CalendarOccurrence) => void; onEditTask: (t: Task) => void; reschedule?: boolean;
}) {
  return (
    <>
      {entry.events.length > 0 && <ul className="events">{entry.events.map((e) => <EventRow key={e.key} ev={e} projects={projects} onOpen={onOpen} />)}</ul>}
      {entry.tasks.length > 0 && (
        <ul className="tasks">
          {entry.tasks.map((t) => (
            <TaskRow key={t.id + (t.occurrenceDate ?? '')} task={t} projects={projects} onEdit={onEditTask}>
              {reschedule && !t.completedAt && !t.recurrence && <Reschedule task={t} />}
            </TaskRow>
          ))}
        </ul>
      )}
    </>
  );
}

function DayPanel({ date, today, entry, projects, onOpen, onEditTask }: {
  date: string; today: string; entry?: DayEntry; projects: Project[]; onOpen: (e: CalendarOccurrence) => void; onEditTask: (t: Task) => void;
}) {
  return (
    <section className="card day-panel" aria-label={'Schedule for ' + formatDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}>
      <h3>{formatDate(date, { weekday: 'long', month: 'long', day: 'numeric' })}{date === today && ' · Today'}</h3>
      {!entry || (!entry.tasks.length && !entry.events.length)
        ? <p className="muted">Nothing scheduled. Use + Task or + Event to add something on this day.</p>
        : <DayList entry={entry} projects={projects} onOpen={onOpen} onEditTask={onEditTask} reschedule />}
      <p className="muted small drag-hint">Tip: on a larger screen you can drag a task or a single event to another day. Repeating items are changed from their edit form.</p>
    </section>
  );
}

function Agenda({ from, today, byDate, overdue, projects, onOpen, onEditTask }: {
  from: string; today: string; byDate: Map<string, DayEntry>; overdue: Task[]; projects: Project[];
  onOpen: (e: CalendarOccurrence) => void; onEditTask: (t: Task) => void;
}) {
  const days = Array.from({ length: 14 }, (_, i) => addDays(from, i)).filter((d) => byDate.has(d));
  return (
    <div className="agenda">
      {overdue.length > 0 && (
        <section className="card" aria-labelledby="ag-overdue">
          <h3 id="ag-overdue" className="group overdue">Overdue</h3>
          <ul className="tasks">{overdue.map((t) => <TaskRow key={t.id} task={t} projects={projects} onEdit={onEditTask} />)}</ul>
        </section>
      )}
      {days.length === 0 && overdue.length === 0 ? <Empty>Nothing scheduled in these two weeks.</Empty> : days.map((d) => (
        <section key={d} className="card" aria-labelledby={'ag-' + d}>
          <h3 id={'ag-' + d}>{formatDate(d, { weekday: 'long', month: 'long', day: 'numeric' })}{d === today && ' · Today'}</h3>
          <DayList entry={byDate.get(d)!} projects={projects} onOpen={onOpen} onEditTask={onEditTask} />
        </section>
      ))}
    </div>
  );
}

// ---------- event details ----------

function EventDetails({ occ, projects, onEdit, onClose }: {
  occ: CalendarOccurrence; projects: Project[]; onEdit: (m: EventEditMode) => void; onClose: () => void;
}) {
  const { toast } = useStudio();
  const w = useWrite();
  const confirm = useConfirm();
  const project = projects.find((p) => p.id === occ.projectId);
  const inSeries = !!occ.recurrence && !!occ.occurrenceDate;
  const isEdited = !!occ.seriesId;
  const here = deviceZone();
  const repeats = repeatText(occ.recurrence, occ.allDay ? occ.startDate : wallClock(occ.startAt!, occ.zone).date);
  const cancelOne = async () => {
    if (!(await confirm.ask(`Cancel only the occurrence on ${formatDate(occ.occurrenceDate!, { weekday: 'long', month: 'long', day: 'numeric' })}? The rest of the series stays.`))) return;
    const r = isEdited
      ? await w.run('POST', `/events/${occ.id}/delete`, { revision: occ.revision })
      : await w.run('POST', `/events/${occ.id}/cancel`, { date: occ.occurrenceDate, revision: occ.revision });
    if (r) { toast('Occurrence cancelled'); onClose(); }
  };
  const remove = async () => {
    const msg = occ.recurrence
      ? 'Move every occurrence of this repeating event, including ones you edited, to the trash? You can restore the series for 30 days.'
      : 'Move this event to the trash? You can restore it for 30 days.';
    if (!(await confirm.ask(msg))) return;
    const r = await w.run('POST', `/events/${occ.id}/delete`, { revision: occ.revision });
    if (r) { toast('Moved to the trash'); onClose(); }
  };
  return (
    <div className="stack event-details">
      <p className="event-when">
        <strong>{occ.allDay
          ? formatDate(occ.startDate!, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) + (eventTime(occ) !== 'All day' ? ` · ${eventTime(occ)}` : ' · All day')
          : `${new Date(occ.startAt!).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}, ${eventTime(occ)}`}</strong>
        {!occ.allDay && occ.zone !== here && (
          <span className="muted small"> · {wallClock(occ.startAt!, occ.zone).time} {zoneAbbreviation(occ.startAt!, occ.zone)} in {occ.zone.replaceAll('_', ' ')}</span>
        )}
      </p>
      <p className="row tight wrap">
        <span className="pill">{EVENT_KIND_LABELS[occ.kind]}</span>
        {project ? <ProjectBadge project={project} /> : <span className="badge muted">Personal</span>}
        {(repeats || isEdited) && <span className="pill repeat"><Icon name="repeat" size={14} /> {isEdited ? 'Edited occurrence of a series' : repeats}</span>}
      </p>
      {occ.reminders.length > 0 && (
        <p className="muted small"><Icon name="bell" size={14} /> {occ.reminders.map((m) => REMINDER_LABELS[m] ?? `${m} minutes before`).join(', ')}</p>
      )}
      {occ.notes && <p className="pre-wrap">{occ.notes}</p>}
      {project && (
        <Link className="btn" to={`/projects/${project.id}?tab=Overview`}>
          {occ.kind === 'work_session' ? 'Open project summary to start the session' : 'Open project'}
        </Link>
      )}
      <div className="row tight wrap">
        {inSeries || isEdited ? (
          <>
            <button type="button" className="btn" onClick={() => onEdit(isEdited ? { kind: 'edit', event: occ } : { kind: 'occurrence', series: occ, occurrence: occ })}>
              <Icon name="edit" size={16} /> Edit this occurrence
            </button>
            <button type="button" className="btn" onClick={() => onEdit({ kind: 'series', seriesId: occ.seriesId ?? occ.id })}>
              <Icon name="repeat" size={16} /> Edit all occurrences
            </button>
            <button type="button" className="btn" onClick={cancelOne} disabled={w.pending}>Cancel this occurrence</button>
          </>
        ) : (
          <button type="button" className="btn" onClick={() => onEdit({ kind: 'edit', event: occ })}><Icon name="edit" size={16} /> Edit</button>
        )}
        {!isEdited && (
          <button type="button" className="btn danger" onClick={remove} disabled={w.pending}>
            <Icon name="trash" size={16} /> {occ.recurrence ? 'Delete series' : 'Delete'}
          </button>
        )}
      </div>
      <SaveError error={w.error} />
      {confirm.element}
    </div>
  );
}
