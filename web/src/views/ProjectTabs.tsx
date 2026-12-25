import { useRef, useState, type FormEvent } from 'react';
import { useResource, useStudio, useWrite } from '../data';
import { Link } from '../router';
import { Dialog, Empty, ErrorRetry, Icon, Loading, SaveError, journalWhen } from '../ui';
import { ArtworkForm, EntryForm, JournalEditForm, LinkForm } from '../forms';
import { useMoveToTrash } from '../trash';
import { DownloadImage, EditButtons, ItemCard, Tags, Approval, useItemDialogs } from '../items';
import { Markdown } from '../markdown';
import { SessionReader, sessionMeta } from './Overview';
import { ArtworkUpload, AssetImage, checkImageFile, prepareImage, uploadErrorText } from '../media';
import { newId } from '../../../shared/ids';
import { APPROVAL_LABELS, type AssetInfo, type Item, type JournalEntry, type Pin, type Project, type ProjectDetail } from '../../../shared/types';

export function PinToggle({ project, item, pin }: { project: Project; item: Item; pin?: Pin }) {
  const w = useWrite();
  const { toast } = useStudio();
  const [pinId] = useState(newId);
  const toggle = async () => {
    const r = pin
      ? await w.run('DELETE', `/projects/${project.id}/pins/${pin.id}`, {})
      : await w.run('POST', `/projects/${project.id}/pins`, { id: pinId, itemId: item.id });
    if (r) toast(pin ? 'Unpinned. It stays in this project.' : 'Pinned to board');
  };
  return (
    <>
      <button type="button" className="btn small" onClick={toggle} disabled={w.pending} aria-pressed={!!pin}
        aria-label={(pin ? 'Unpin ' : 'Pin ') + item.title}>
        <Icon name="pin" size={16} /><span className="btn-label"> {pin ? 'Unpin' : 'Pin'}</span>
      </button>
      <SaveError error={w.error} onRetry={toggle} />
    </>
  );
}

// ---------- notes ----------

export function NotesTab({ project, items, pins }: { project: Project; items: Item[]; pins: Pin[] }) {
  const notes = items.filter((i) => i.kind === 'note');
  const [adding, setAdding] = useState(false);
  const [reading, setReading] = useState<Item | null>(null);
  const [tag, setTag] = useState('');
  const dialogs = useItemDialogs();
  const allTags = [...new Set(notes.flatMap((n) => n.tags))].sort((a, b) => a.localeCompare(b));
  const shown = notes.filter((n) => !tag || n.tags.includes(tag));
  const current = reading && notes.find((n) => n.id === reading.id);
  return (
    <>
      <div className="row"><h2>Notes</h2><button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" /> Note</button></div>
      {allTags.length > 0 && (
        <div className="segmented wrap" role="group" aria-label="Filter by tag">
          <button type="button" aria-pressed={!tag} onClick={() => setTag('')}>All</button>
          {allTags.map((t) => <button key={t} type="button" aria-pressed={tag === t} onClick={() => setTag(tag === t ? '' : t)}>#{t}</button>)}
        </div>
      )}
      {shown.length === 0 ? <Empty>No notes yet. Notes support Markdown, tags and a full edit history.</Empty> : (
        <ul className="board">
          {shown.map((n) => (
            <li key={n.id}>
              <ItemCard item={n} onOpen={() => setReading(n)}>
                <PinToggle project={project} item={n} pin={pins.find((p) => p.itemId === n.id)} />
                <EditButtons item={n} dialogs={dialogs} />
              </ItemCard>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={adding} title="New note" onClose={() => setAdding(false)}>
        <EntryForm kind="note" projectId={project.id} onDone={() => setAdding(false)} />
      </Dialog>
      <Dialog open={!!current} title={current?.title ?? ''} onClose={() => setReading(null)}>
        {current && (
          <div className="stack">
            <Tags tags={current.tags} />
            {current.body ? <Markdown text={current.body} /> : <p className="muted">This note is empty.</p>}
            <p className="muted small">Updated {new Date(current.updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</p>
            <div className="row end"><EditButtons item={current} dialogs={dialogs} /></div>
          </div>
        )}
      </Dialog>
      {dialogs.element}
    </>
  );
}

// ---------- artwork ----------

export function ArtworkTab({ project, items, pins, projects }: { project: Project; items: Item[]; pins: Pin[]; projects: Project[] }) {
  const art = items.filter((i) => i.kind === 'artwork' && !i.artRole);
  const kept = items.filter((i) => i.artRole).length;
  const [adding, setAdding] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const dialogs = useItemDialogs();
  const current = art.find((a) => a.id === viewing);
  return (
    <>
      <div className="row"><h2>Artwork</h2><button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="upload" /> Upload</button></div>
      {art.length === 0 ? <Empty>No artwork yet. Upload concepts and approved pieces; every replacement keeps the earlier versions.</Empty> : (
        <ul className="board">
          {art.map((a) => (
            <li key={a.id}>
              <ItemCard item={a} onOpen={() => setViewing(a.id)}>
                {project.coverItemId === a.id && <span className="pill">Cover</span>}
                {project.logoItemId === a.id && <span className="pill">Logo</span>}
                <PinToggle project={project} item={a} pin={pins.find((p) => p.itemId === a.id)} />
                <EditButtons item={a} dialogs={dialogs} />
              </ItemCard>
            </li>
          ))}
        </ul>
      )}
      {kept > 0 && <p className="muted small spaced">Uploaded logos and covers are in <Link to={`/projects/${project.id}?tab=Artwork&edit=images`}>Edit project</Link>.</p>}
      <Dialog open={adding} title="Upload artwork" onClose={() => setAdding(false)}>
        <ArtworkForm projects={projects} defaultProjectId={project.id} onDone={() => setAdding(false)} />
      </Dialog>
      <Dialog open={!!current} title={current?.title ?? ''} onClose={() => setViewing(null)}>
        {current && <ArtworkViewer project={project} item={current} onEdit={() => dialogs.edit(current)} />}
      </Dialog>
      {dialogs.element}
    </>
  );
}

function ArtworkViewer({ project, item, onEdit }: { project: Project; item: Item; onEdit: () => void }) {
  const { ws, invalidate, toast } = useStudio();
  const versions = useResource<AssetInfo[]>(`/items/${item.id}/versions`);
  const cover = useWrite();
  const show = useWrite();
  const [phase, setPhase] = useState<'idle' | 'busy' | 'failed'>('idle');
  const [problem, setProblem] = useState('');
  const job = useRef<ArtworkUpload | null>(null);
  const isCover = project.coverItemId === item.id;
  const isLogo = project.logoItemId === item.id;

  const replace = async (file?: File) => {
    if (file) {
      const bad = checkImageFile(file);
      if (bad) { setProblem(bad); setPhase('failed'); return; }
      job.current = null;
    }
    setPhase('busy');
    setProblem('');
    try {
      if (!job.current) job.current = new ArtworkUpload(ws, await prepareImage(file!), { replaceItemId: item.id });
      await job.current.run();
      job.current = null;
      setPhase('idle');
      invalidate();
      toast('New version saved. Earlier versions are kept.');
    } catch (e) {
      setPhase('failed');
      setProblem(uploadErrorText(e));
    }
  };
  const setCover = async () => {
    const r = await cover.run('PATCH', `/projects/${project.id}`, { coverItemId: isCover ? null : item.id, revision: project.revision });
    if (r) toast(isCover ? 'Cover removed' : 'Set as project cover');
  };
  const keepOut = async () => {
    const r = await show.run('PATCH', `/items/${item.id}`, { artRole: isLogo ? 'logo' : 'cover', revision: item.revision });
    if (r) toast('Kept out of the Artwork tab. It is in Edit project.');
  };
  const showVersion = async (a: AssetInfo) => {
    const r = await show.run('POST', `/items/${item.id}/show-version`, { assetId: a.id, revision: item.revision });
    if (r) toast(`Showing version ${a.version}`);
  };
  return (
    <div className="stack">
      <AssetImage assetId={item.asset?.id} alt={item.title} part="original" className="viewer-img" />
      <div className="row tight wrap"><Approval value={item.approval} />{item.asset && <span className="muted small">Version {item.asset.version}{item.asset.width ? ` · ${item.asset.width} × ${item.asset.height}` : ''} · {Math.max(1, Math.round(item.asset.bytes / 1024))} KB</span>}</div>
      {item.body && <Markdown text={item.body} />}
      <Tags tags={item.tags} />
      <div className="row wrap">
        <button type="button" className="btn small" onClick={onEdit}><Icon name="edit" size={16} /> Edit details</button>
        <DownloadImage title={item.title} asset={item.asset} />
        <button type="button" className="btn small" onClick={setCover} disabled={cover.pending} aria-pressed={isCover}>{isCover ? 'Remove as cover' : 'Use as cover'}</button>
        {(isCover || isLogo) && <button type="button" className="btn small" onClick={keepOut} disabled={show.pending}>Keep out of Artwork</button>}
        <label className="btn small file-btn">
          <Icon name="upload" size={16} /> Replace image
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={phase === 'busy'}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void replace(f); }} />
        </label>
      </div>
      {phase === 'busy' && <p className="capture-status" aria-live="polite">Uploading new version…</p>}
      {phase === 'failed' && (
        <p className="save-error" role="alert">Not saved: {problem} {job.current && <button type="button" className="btn small" onClick={() => replace()}>Retry</button>}</p>
      )}
      <SaveError error={cover.error ?? show.error} />
      <h3>Versions</h3>
      {versions.error ? <ErrorRetry error={versions.error} onRetry={versions.reload} what="versions" /> : !versions.data ? <Loading /> : (
        <ul className="versions">
          {versions.data.map((v) => (
            <li key={v.id}>
              <AssetImage assetId={v.status === 'ready' ? v.id : null} alt={`Version ${v.version}`} />
              <span>Version {v.version}<br /><span className="muted small">{new Date(v.createdAt).toLocaleDateString()}{v.status === 'pending' ? ' · upload not finished' : ''}</span></span>
              <div className="row tight wrap">
                {item.asset?.id === v.id ? <span className="pill">Shown</span>
                  : v.status === 'ready' && <button type="button" className="btn small" onClick={() => showVersion(v)} disabled={show.pending}>Show this version</button>}
                <DownloadImage title={item.title} asset={v} version />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------- links ----------

export function LinksTab({ project, items, pins, projects }: { project: Project; items: Item[]; pins: Pin[]; projects: Project[] }) {
  const links = items.filter((i) => i.kind === 'link');
  const [adding, setAdding] = useState(false);
  const dialogs = useItemDialogs();
  return (
    <>
      <div className="row"><h2>Links and resources</h2><button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="link" /> Link</button></div>
      {links.length === 0 ? <Empty>Save links to Dropbox files, Suno tracks, GitHub repositories, AI conversations or any web page.</Empty> : (
        <ul className="board">
          {links.map((l) => (
            <li key={l.id}>
              <ItemCard item={l}>
                <PinToggle project={project} item={l} pin={pins.find((p) => p.itemId === l.id)} />
                <EditButtons item={l} dialogs={dialogs} />
              </ItemCard>
            </li>
          ))}
        </ul>
      )}
      <section className="card spaced stack" aria-labelledby="folders-h">
        <h3 id="folders-h">Folder shortcuts</h3>
        <p className="muted small">Shortcuts that open project folders in File Explorer need the optional Studio Companion on a paired Windows PC. It is off on this device, and the web app never sees or stores folder paths.</p>
      </section>
      <Dialog open={adding} title="Save a link" onClose={() => setAdding(false)}>
        <LinkForm projects={projects} defaultProjectId={project.id} onDone={() => setAdding(false)} />
      </Dialog>
      {dialogs.element}
    </>
  );
}

// ---------- decisions ----------

export function DecisionsTab({ project, items }: { project: Project; items: Item[] }) {
  const decisions = items.filter((i) => i.kind === 'decision');
  const [adding, setAdding] = useState(false);
  const dialogs = useItemDialogs();
  const groups = (['approved', 'proposed', 'superseded'] as const).map((s) => ({ s, list: decisions.filter((d) => d.approval === s) }));
  return (
    <>
      <div className="row"><h2>Decisions</h2><button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" /> Decision</button></div>
      {decisions.length === 0 ? <Empty>Record decisions so you and your AI handoffs do not reopen them. Approved decisions go into AI handoffs.</Empty> :
        groups.map(({ s, list }) => list.length > 0 && (
          <section key={s} aria-labelledby={'dec-' + s}>
            <h3 id={'dec-' + s} className="group">{APPROVAL_LABELS[s]} <span className="muted small">{list.length}</span></h3>
            <ul className="idea-list">
              {list.map((d) => (
                <li key={d.id}><ItemCard item={d} full><EditButtons item={d} dialogs={dialogs} /></ItemCard></li>
              ))}
            </ul>
          </section>
        ))}
      <Dialog open={adding} title="Record a decision" onClose={() => setAdding(false)}>
        <EntryForm kind="decision" projectId={project.id} onDone={() => setAdding(false)} />
      </Dialog>
      {dialogs.element}
    </>
  );
}

// ---------- journal ----------

/** Edit and Delete for one journal entry. Delete moves it to the trash, with Undo. */
export function JournalEntryActions({ entry, label }: { entry: JournalEntry; label: string }) {
  const [editing, setEditing] = useState(false);
  const [reading, setReading] = useState(false);
  const trash = useMoveToTrash();
  const name = entry.kind === 'session' ? 'session summary' : 'journal entry';
  return (
    <div className="row tight journal-actions">
      {entry.hasFullNote && <button type="button" className="btn small" onClick={() => setReading(true)} aria-label={`Open the full note of ${label}`}><Icon name="note" size={16} /> Open full note</button>}
      <button type="button" className="btn small" onClick={() => setEditing(true)} aria-label={`Edit ${label}`}><Icon name="edit" size={16} /> Edit</button>
      <button type="button" className="btn small danger" disabled={trash.pending} aria-label={`Delete ${label}`}
        onClick={() => void trash.move('journal', entry.id, entry.kind === 'session' ? 'Session summary' : 'Journal entry')}>
        <Icon name="trash" size={16} /> Delete
      </button>
      {trash.error && <p className="save-error" role="alert">{trash.error.message}</p>}
      <Dialog open={reading} title="Session" onClose={() => setReading(false)}><SessionReader entry={entry} /></Dialog>
      <Dialog open={editing} title={`Edit ${name}`} onClose={() => setEditing(false)}>
        <JournalEditForm entry={entry} onDone={() => setEditing(false)} />
      </Dialog>
    </div>
  );
}

export function JournalTab({ project, journal, onLog }: { project: Project; journal: ProjectDetail['journal']; onLog: () => void }) {
  const w = useWrite();
  const [text, setText] = useState('');
  const [id, setId] = useState(newId);
  const add = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim()) return;
    const r = await w.run('POST', `/projects/${project.id}/journal`, { id, kind: 'entry', body: text });
    if (r) { setText(''); setId(newId()); }
  };
  return (
    <>
      <div className="row"><h2>Journal</h2>
        <button type="button" className="btn primary" onClick={onLog}><Icon name="journal" /> Log work</button>
      </div>
      <form className="inline-add" onSubmit={add}>
        <label className="sr-only" htmlFor="journal-entry">New journal entry</label>
        <input id="journal-entry" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a journal entry" maxLength={10000} />
        <button className="btn" disabled={w.pending || !text.trim()}>{w.pending ? 'Saving…' : 'Add entry'}</button>
      </form>
      <SaveError error={w.error} onRetry={add} />
      {journal.length === 0 ? <Empty>No entries yet. Log work to record what you did and what comes next.</Empty> : (
        <ol className="timeline">
          {journal.map((j) => (
            <li key={j.id} className="card">
              <p className="muted small">
                {j.kind === 'session' && <><strong>Session summary</strong> · </>}{sessionMeta(j)}
              </p>
              {j.body && <p className="pre">{j.body}</p>}
              {j.nextAction && <p className="pre"><strong>Next:</strong> {j.nextAction}</p>}
              {j.blockers && <p><strong>Blockers:</strong> <span className="pre">{j.blockers}</span></p>}
              {j.refs && <p><strong>References:</strong> <span className="pre">{j.refs}</span></p>}
              <JournalEntryActions entry={j} label={`${j.kind === 'session' ? 'session summary' : 'journal entry'} from ${journalWhen(j)}`} />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
