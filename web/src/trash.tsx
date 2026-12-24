import { useState } from 'react';
import { api, ApiFailure } from './api';
import { useResource, useStudio, useWrite } from './data';
import { Link } from './router';
import { Empty, ErrorRetry, Icon, Loading, formatDate, useConfirm } from './ui';
import { newId } from '../../shared/ids';
import { localDateOf } from '../../shared/dates';
import type { TrashEntry } from '../../shared/types';

/**
 * Moving to the trash is reversible for 30 days, so it needs no confirmation;
 * the toast offers Undo right away.
 */
export function useMoveToTrash() {
  const { ws, toast, invalidate } = useStudio();
  const w = useWrite();
  const undo = async (entityId: string) => {
    try {
      const list = await api.get<TrashEntry[]>(`/api/w/${ws}/trash`, { fresh: true });
      const entry = list.find((e) => e.entityId === entityId);
      if (!entry) throw new ApiFailure(404, 'not_found', 'It is no longer in the trash.');
      await api.write(`POST`, `/api/w/${ws}/trash/${entry.id}/restore`, {}, newId());
      invalidate();
      toast('Restored');
    } catch (e) {
      toast('Could not restore: ' + (e instanceof Error ? e.message : 'try the Trash page.'));
    }
  };
  const move = async (what: 'project' | 'item' | 'journal' | 'question', id: string, title: string): Promise<boolean> => {
    const r = await w.run(`POST`, `/${{ project: 'projects', item: 'items', journal: 'journal', question: 'questions' }[what]}/${id}/trash`, {});
    if (!r) return false;
    toast(`Moved “${title}” to the trash`, { label: 'Undo', run: () => void undo(id) });
    return true;
  };
  return { move, pending: w.pending, error: w.error };
}

/** A quiet button at the end of an edit form. */
export function TrashButton({ what, id, title, onDone }: { what: 'project' | 'item'; id: string; title: string; onDone: () => void }) {
  const t = useMoveToTrash();
  return (
    <div className="trash-action">
      <button type="button" className="btn small danger" disabled={t.pending} onClick={async () => { if (await t.move(what, id, title)) onDone(); }}>
        <Icon name="trash" size={16} /> Move to trash
      </button>
      <span className="muted small">
        {what === 'project' ? 'Its ideas, tasks, artwork, journal, questions and events go with it. ' : ''}You can restore it from Trash for 30 days.
      </span>
      {t.error && <p className="save-error" role="alert">{t.error.message}</p>}
    </div>
  );
}

const ENTITY_LABEL: Record<TrashEntry['entity'], string> = { project: 'Project', item: 'Item', event: 'Event', journal: 'Journal', question: 'Question' };
const KIND_LABEL: Record<string, string> = {
  idea: 'Idea', note: 'Note', task: 'Task', artwork: 'Artwork', link: 'Link', decision: 'Decision',
  session: 'Session summary', entry: 'Entry', open: 'Open', answered: 'Answered', dismissed: 'Dismissed',
  appointment: 'Appointment', meeting: 'Meeting', milestone: 'Milestone', release: 'Release', work_session: 'Work session', reminder: 'Reminder',
};
// Shown in this device's time zone (the stored instants are UTC).
const day = (iso: string) => formatDate(localDateOf(new Date(iso)), { month: 'short', day: 'numeric', year: 'numeric' });

export function TrashView() {
  const list = useResource<TrashEntry[]>('/trash');
  return (
    <div className="page">
      <h1>Trash</h1>
      <p className="muted">Deleted projects, items, events, journal entries and questions stay here for 30 days and can be restored with everything that went with them. After that they are removed for good.</p>
      {list.error ? <ErrorRetry error={list.error} onRetry={list.reload} what="the trash" />
        : !list.data ? <Loading />
        : !list.data.length ? <Empty><p><strong>The trash is empty.</strong> Things you delete appear here for 30 days.</p></Empty>
        : <ul className="trash-list">{list.data.map((e) => <TrashRow key={e.id} entry={e} />)}</ul>}
    </div>
  );
}

function TrashRow({ entry }: { entry: TrashEntry }) {
  const w = useWrite();
  const { toast } = useStudio();
  const confirm = useConfirm();
  const [gone, setGone] = useState(false);
  if (gone) return null;
  const restore = async () => {
    if (await w.run('POST', `/trash/${entry.id}/restore`, {})) { toast(`Restored “${entry.title}”`); setGone(true); }
  };
  const purge = async () => {
    const extra = entry.entity === 'project' ? ' and everything in it' : '';
    if (!await confirm.ask(`Delete “${entry.title}”${extra} forever? This cannot be undone, and its artwork files are removed too.`)) return;
    if (await w.run('POST', `/trash/${entry.id}/purge`, {})) { toast(`Deleted “${entry.title}” forever`); setGone(true); }
  };
  const kind = entry.entity === 'project' ? entry.kind : (KIND_LABEL[entry.kind] ?? entry.kind);
  return (
    <li className="card trash-entry">
      <div className="trash-main">
        <p className="trash-title"><strong>{entry.title}</strong></p>
        <p className="muted small">
          {ENTITY_LABEL[entry.entity]} · {kind}
          {entry.entity === 'project' && entry.contents > 0 && ` · with ${entry.contents} item${entry.contents === 1 ? '' : 's'}`}
          {entry.projectName && <> · from <Link to={`/projects/${entry.projectId}`}>{entry.projectName}</Link></>}
        </p>
        <p className="muted small">Deleted {day(entry.deletedAt)}{entry.deletedBy && ` by ${entry.deletedBy}`} · removed for good {day(entry.purgeAfter)}</p>
      </div>
      <div className="row wrap trash-buttons">
        <button type="button" className="btn small primary" onClick={restore} disabled={w.pending}>Restore</button>
        <button type="button" className="btn small danger" onClick={purge} disabled={w.pending}>Delete forever</button>
      </div>
      {w.error && <p className="save-error" role="alert">{w.error.message}</p>}
      {confirm.element}
    </li>
  );
}
