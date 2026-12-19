import { useState } from 'react';
import { useResource, useStudio } from '../data';
import { Dialog, Empty, ErrorRetry, Icon, Loading, TaskRow } from '../ui';
import { TaskForm } from '../forms';
import { bucketTask, type TaskBucket } from '../../../shared/dates';
import type { Project, Task } from '../../../shared/types';

const GROUPS: { key: TaskBucket; label: string }[] = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Next 7 days' },
  { key: 'later', label: 'Later' },
  { key: 'undated', label: 'No date' },
  { key: 'done', label: 'Completed' },
];

export function TasksView() {
  const { today } = useStudio();
  const [showDone, setShowDone] = useState(false);
  const [projectFilter, setProjectFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [groupBy, setGroupBy] = useState<'date' | 'project'>(() => (localStorage.getItem('sas.taskGroup') === 'project' ? 'project' : 'date'));
  const chooseGroup = (g: 'date' | 'project') => { setGroupBy(g); localStorage.setItem('sas.taskGroup', g); };
  const tasks = useResource<Task[]>(showDone ? '/tasks?status=all' : '/tasks?status=open');
  const projects = useResource<Project[]>('/projects');
  const list = projects.data ?? [];
  const visible = (tasks.data ?? []).filter((t) => !projectFilter || (projectFilter === 'none' ? !t.projectId : t.projectId === projectFilter));

  return (
    <div className="page">
      <div className="row">
        <h1>All tasks</h1>
        <button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" /> Task</button>
      </div>
      <div className="toolbar">
        <label className="field inline">Project
          <select value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
            <option value="">All</option>
            <option value="none">Unassigned</option>
            {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        <div className="segmented" role="group" aria-label="Group tasks by">
          <button type="button" aria-pressed={groupBy === 'date'} onClick={() => chooseGroup('date')}>By date</button>
          <button type="button" aria-pressed={groupBy === 'project'} onClick={() => chooseGroup('project')}>By project</button>
        </div>
        <label className="check"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} /> Show completed</label>
      </div>
      {tasks.error ? <ErrorRetry error={tasks.error} onRetry={tasks.reload} what="tasks" /> :
        !tasks.data ? <Loading /> : visible.length === 0 ? <Empty>No tasks here yet.</Empty> : groupBy === 'date' ? (
          GROUPS.map((g) => {
            const rows = visible.filter((t) => bucketTask(t, today) === g.key);
            if (!rows.length) return null;
            return (
              <section key={g.key} aria-labelledby={'g-' + g.key}>
                <h2 id={'g-' + g.key} className={'group ' + g.key}>{g.label} <span className="muted small">{rows.length}</span></h2>
                <ul className="tasks card">{rows.map((t) => <TaskRow key={t.id} task={t} projects={list} onEdit={setEditing} />)}</ul>
              </section>
            );
          })
        ) : (
          [...list.map((p) => ({ id: p.id, name: p.name })), { id: '', name: 'Unassigned' }].map((g) => {
            const rows = visible.filter((t) => (t.projectId ?? '') === g.id);
            if (!rows.length) return null;
            return (
              <section key={g.id || 'none'} aria-labelledby={'p-' + (g.id || 'none')}>
                <h2 id={'p-' + (g.id || 'none')} className="group">{g.name} <span className="muted small">{rows.length}</span></h2>
                <ul className="tasks card">{rows.map((t) => <TaskRow key={t.id} task={t} projects={list} showProject={false} onEdit={setEditing} />)}</ul>
              </section>
            );
          })
        )}
      <Dialog open={adding} title="Add task" onClose={() => setAdding(false)}>
        <TaskForm projects={list} onDone={() => setAdding(false)} />
      </Dialog>
      <Dialog open={!!editing} title="Edit task" onClose={() => setEditing(null)}>
        {editing && <TaskForm projects={list} task={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </div>
  );
}
