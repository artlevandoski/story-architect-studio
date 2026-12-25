import { useId, useState } from 'react';

const MAX_MINUTES = 1440;
const part = (t: string) => (/^\d{1,4}$/.test(t.trim()) ? Number(t) : t.trim() ? NaN : 0);

/** Hours and minutes as typed. `minutes` is null when both are empty; `bad` when they cannot be saved. */
export function useTimeSpent(start: number | null) {
  const [hours, setHours] = useState(start !== null && start >= 60 ? String(Math.floor(start / 60)) : '');
  const [rest, setRest] = useState(start === null ? '' : String(start % 60));
  const empty = !hours.trim() && !rest.trim();
  const total = part(hours) * 60 + part(rest);
  const bad = !empty && !(total <= MAX_MINUTES);
  return { hours, setHours, rest, setRest, minutes: empty || bad ? null : total, bad };
}

export function TimeSpent({ time, help }: { time: ReturnType<typeof useTimeSpent>; help: string }) {
  const id = useId();
  const box = (label: string, value: string, onChange: (v: string) => void) => (
    <label className="time-part"><input value={value} onChange={(e) => onChange(e.target.value)} inputMode="numeric" maxLength={4} aria-invalid={time.bad} aria-describedby={id} /> {label}</label>
  );
  return (
    <fieldset className="field time-spent">
      <legend>Time spent <span className="muted">(optional)</span></legend>
      <div className="row tight">{box('hours', time.hours, time.setHours)}{box('minutes', time.rest, time.setRest)}</div>
      <span id={id} className={time.bad ? 'save-error small' : 'muted small'} role="status">{time.bad ? 'Use whole numbers, at most 24 hours, or leave both empty.' : help}</span>
    </fieldset>
  );
}
