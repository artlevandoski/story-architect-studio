import { useState } from 'react';
import { useResource, useStudio, useWrite } from '../data';
import { Link } from '../router';
import { Empty, ErrorRetry, Loading, SaveError } from '../ui';
import { CaptureForm } from '../forms';
import { LinkOut } from '../items';
import { AssetImage } from '../media';
import { ITEM_KIND_LABELS } from '../../../shared/types';
import { newId } from '../../../shared/ids';
import type { Item, Project } from '../../../shared/types';

export function InboxView() {
  const inbox = useResource<Item[]>('/inbox');
  const projects = useResource<Project[]>('/projects');
  const list = projects.data ?? [];
  return (
    <div className="page">
      <h1>Idea inbox</h1>
      <div className="card"><CaptureForm projects={list} /></div>
      <h2 className="spaced">Unfiled</h2>
      {inbox.error ? <ErrorRetry error={inbox.error} onRetry={inbox.reload} what="the inbox" /> :
        !inbox.data ? <Loading /> : inbox.data.length === 0 ? (
          <Empty>Inbox zero. Ideas you capture without choosing a project land here.</Empty>
        ) : (
          <ul className="idea-list">{inbox.data.map((i) => <InboxRow key={i.id} item={i} projects={list} />)}</ul>
        )}
    </div>
  );
}

function InboxRow({ item, projects }: { item: Item; projects: Project[] }) {
  const { toast } = useStudio();
  const file = useWrite();
  const pin = useWrite();
  const [dest, setDest] = useState('');
  const [pinId] = useState(newId);
  const selectId = 'dest-' + item.id;

  const go = async (andPin: boolean) => {
    if (!dest) return;
    const filed = await file.run<Item>('POST', `/items/${item.id}/file`, { projectId: dest, revision: item.revision });
    if (!filed) return;
    if (andPin) await pin.run('POST', `/projects/${dest}/pins`, { id: pinId, itemId: item.id });
    const name = projects.find((p) => p.id === dest)?.name ?? 'project';
    toast(andPin ? `Filed and pinned to ${name}` : `Filed to ${name}`);
  };

  return (
    <li className="card idea">
      <div>
        {item.kind === 'artwork' && <AssetImage assetId={item.asset?.id} alt={item.title} className="inbox-thumb" />}
        {item.kind !== 'idea' && <span className="tag">{ITEM_KIND_LABELS[item.kind]}</span>}
        <h3>{item.title}</h3>
        <LinkOut item={item} />
        <p className="muted small">Captured {new Date(item.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>
      </div>
      {projects.length === 0 ? (
        <p className="small"><Link to="/projects?new=1">Create a project</Link> to file this idea.</p>
      ) : (
        <div className="file-row">
          <label htmlFor={selectId} className="sr-only">Project for “{item.title}”</label>
          <select id={selectId} value={dest} onChange={(e) => setDest(e.target.value)}>
            <option value="">Choose a project…</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button type="button" className="btn" disabled={!dest || file.pending || pin.pending} onClick={() => go(false)}>File</button>
          <button type="button" className="btn primary" disabled={!dest || file.pending || pin.pending} onClick={() => go(true)}>File and pin</button>
        </div>
      )}
      <SaveError error={file.error ?? pin.error} />
    </li>
  );
}
