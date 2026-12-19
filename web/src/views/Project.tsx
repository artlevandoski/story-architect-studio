import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useResource, useStudio, useWrite } from '../data';
import { api } from '../api';
import { Link, useRoute } from '../router';
import { Dialog, Empty, ErrorRetry, Icon, Loading, SaveError, TaskRow } from '../ui';
import { ArtworkUpload, AssetImage, checkImageFile, prepareImage, uploadErrorText } from '../media';
import { checkProjectLink, MAX_DESCRIPTION_LENGTH } from '../../../shared/links';
import { SessionForm, TaskForm, TypeField, formatMinutes, useElapsed } from '../forms';
import { EditButtons, ItemCard, TAB_FOR_KIND, useItemDialogs } from '../items';
import { TrashButton } from '../trash';
import { Markdown } from '../markdown';
import { CalendarView } from './Calendar';
import { ArtworkTab, DecisionsTab, JournalEntryActions, JournalTab, LinksTab, NotesTab, PinToggle } from './ProjectTabs';
import { newId } from '../../../shared/ids';
import {
  ITEM_KIND_LABELS, MAX_LAST_ACTION_LENGTH, MAX_NEXT_ACTION_LENGTH, PROJECT_STATES, PROJECT_STATE_LABELS,
  type Item, type Pin, type Project, type ProjectDetail, type Task, type TrashEntry,
} from '../../../shared/types';

const TABS = ['Overview', 'Board', 'Tasks', 'Calendar', 'Ideas', 'Notes', 'Artwork', 'Links', 'Decisions', 'Journal'] as const;
const ALL: readonly string[] = TABS;

export function ProjectView({ id }: { id: string }) {
  const { search, navigate } = useRoute();
  const detail = useResource<ProjectDetail>(`/projects/${id}`);
  const all = useResource<Project[]>('/projects');
  const tabBar = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [ending, setEnding] = useState(false);
  const fav = useWrite();
  const tab = ALL.includes(search.get('tab') ?? '') ? search.get('tab')! : 'Overview';
  const setTab = (t: string) => navigate(`/projects/${id}?tab=${t}`, { replace: true });
  const loaded = !!detail.data;
  // On narrow screens the tab bar scrolls sideways: keep the open section in view, without moving the page.
  useEffect(() => {
    const bar = tabBar.current;
    const active = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!bar || !active) return;
    if (active.offsetLeft < bar.scrollLeft || active.offsetLeft + active.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollLeft = active.offsetLeft - (bar.clientWidth - active.offsetWidth) / 2;
    }
  }, [tab, loaded]);

  if (detail.error) {
    return (
      <div className="page">
        <Link to="/projects" className="back"><Icon name="left" /> Projects</Link>
        {detail.error.status === 404 ? <Empty>This project does not exist or you do not have access.</Empty>
          : <ErrorRetry error={detail.error} onRetry={detail.reload} what="the project" />}
      </div>
    );
  }
  if (!detail.data) return <div className="page"><Loading /></div>;
  const { project, items, pins, tasks, journal } = detail.data;
  const projects = all.data ?? [project];
  const count = items.length;
  const toggleFavorite = () => fav.run('PATCH', `/projects/${project.id}`, { favorite: !project.favorite, revision: project.revision });

  return (
    <div className="page">
      <Link to="/projects" className="back"><Icon name="left" /> Projects</Link>
      <header className={'banner' + (project.logoAssetId ? ' has-logo' : '')} style={{ ['--pc' as string]: project.color }}>
        <div className="banner-body">
        <div className="banner-main">
          <div className="banner-title">
            <h1>{project.name}</h1>
            <p className="banner-meta"><span className="pill">{PROJECT_STATE_LABELS[project.state]}</span> {project.type} · {count} {count === 1 ? 'item' : 'items'}</p>
          </div>
          {project.description && <p className="banner-description pre">{project.description}</p>}
          <div className="banner-left-off">
            <span className="banner-label">Where you left off</span>
            {project.lastAction ? <p className="pre clamp">{project.lastAction}</p>
              : project.nextAction ? <p className="pre clamp"><strong>Next:</strong> {project.nextAction}</p> : (
              <p className="muted">Nothing recorded yet.{' '}
                {tab !== 'Overview' && <button type="button" className="link-btn" onClick={() => setTab('Overview')}>Add it in Overview</button>}
              </p>
            )}
          </div>
        </div>
        {(project.githubUrl || project.websiteUrl) && (
          <div className="row tight wrap banner-links">
            {project.githubUrl && (
              <a className="btn small" href={project.githubUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="github" size={16} /> GitHub<span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
            {project.websiteUrl && (
              <a className="btn small" href={project.websiteUrl} target="_blank" rel="noopener noreferrer">
                <Icon name="globe" size={16} /> Website<span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
          </div>
        )}
        <div className="row tight wrap banner-actions">
          <SessionButtons project={project} onEnd={() => setEnding(true)} />
          <button type="button" className="btn small" onClick={() => setEditing(true)}><Icon name="edit" size={16} /> Edit project</button>
          <button type="button" className="btn small" onClick={toggleFavorite} disabled={fav.pending} aria-pressed={project.favorite}>
            <Icon name="star" size={16} /> {project.favorite ? 'Favorite' : 'Add to favorites'}
          </button>
        </div>
        <SaveError error={fav.error} />
        </div>
        {project.logoAssetId && <AssetImage assetId={project.logoAssetId} alt="" className="banner-logo" />}
      </header>

      <div className="tabs-wrap">
        <div className="tabs" role="tablist" aria-label="Project sections" ref={tabBar}>
          {TABS.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>
          ))}
        </div>
      </div>

      <div role="tabpanel" aria-label={tab}>
        {tab === 'Overview' && <Overview project={project} pins={pins} tasks={tasks} projects={projects} items={items} journal={journal} onEnd={() => setEnding(true)} />}
        {tab === 'Board' && <Board project={project} pins={pins} items={items} />}
        {tab === 'Tasks' && <ProjectTasks project={project} projects={projects} tasks={tasks} />}
        {tab === 'Calendar' && <CalendarView projectId={project.id} projects={projects} />}
        {tab === 'Ideas' && <Ideas project={project} items={items} pins={pins} />}
        {tab === 'Notes' && <NotesTab project={project} items={items} pins={pins} />}
        {tab === 'Artwork' && <ArtworkTab project={project} items={items} pins={pins} projects={projects} />}
        {tab === 'Links' && <LinksTab project={project} items={items} pins={pins} projects={projects} />}
        {tab === 'Decisions' && <DecisionsTab project={project} items={items} />}
        {tab === 'Journal' && <JournalTab project={project} journal={journal} />}
      </div>

      <Dialog open={editing} title="Edit project" onClose={() => setEditing(false)}>
        <ProjectEditForm project={project} items={items} onDone={() => setEditing(false)} />
      </Dialog>
      <Dialog open={ending} title="End session" onClose={() => setEnding(false)}>
        <SessionForm project={project} onDone={() => setEnding(false)} />
      </Dialog>
    </div>
  );
}

function ProjectEditForm({ project, items, onDone }: { project: Project; items: Item[]; onDone: () => void }) {
  const w = useWrite();
  const { navigate } = useRoute();
  const { toast } = useStudio();
  const [name, setName] = useState(project.name);
  const [type, setType] = useState(project.type);
  const [state, setState] = useState(project.state);
  const [cover, setCover] = useState(project.coverItemId ?? '');
  const [logo, setLogo] = useState(project.logoItemId ?? '');
  const [description, setDescription] = useState(project.description ?? '');
  const [github, setGithub] = useState(project.githubUrl ?? '');
  const [website, setWebsite] = useState(project.websiteUrl ?? '');
  const [shown, setShown] = useState(false);
  const artwork = items.filter((i) => i.kind === 'artwork' && i.asset);
  const conflict = w.error?.code === 'conflict' ? (w.error.current as Project | undefined) : undefined;
  const linkProblem = (kind: 'github' | 'website', v: string) => {
    if (!v.trim()) return null;
    const c = checkProjectLink(kind, v);
    return c.ok ? null : c.reason;
  };
  const githubProblem = linkProblem('github', github);
  const websiteProblem = linkProblem('website', website);
  const save = async (e?: FormEvent, revision = project.revision) => {
    e?.preventDefault();
    setShown(true);
    if (githubProblem || websiteProblem) {
      document.getElementById(githubProblem ? 'edit-github' : 'edit-website')?.focus();
      return;
    }
    const r = await w.run('PATCH', `/projects/${project.id}`, {
      name, type: type.trim() || project.type, state, coverItemId: cover || null, logoItemId: logo || null,
      description, githubUrl: github.trim() || null, websiteUrl: website.trim() || null, revision,
    });
    if (r) { toast('Project saved'); onDone(); }
  };
  return (
    <form className="stack" onSubmit={save}>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} /></label>
      <div className="two">
        <TypeField id="edit-type" value={type} onChange={setType} />
        <label className="field">Status
          <select value={state} onChange={(e) => setState(e.target.value as Project['state'])}>
            {PROJECT_STATES.map((s) => <option key={s} value={s}>{PROJECT_STATE_LABELS[s]}</option>)}
          </select>
        </label>
      </div>
      <label className="field">Cover
        <select value={cover} onChange={(e) => setCover(e.target.value)}>
          <option value="">Color and type icon</option>
          {artwork.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
        </select>
      </label>
      {!artwork.length && <p className="muted small">Upload artwork in the Artwork tab to use it as the cover.</p>}
      <label className="field">Description
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={MAX_DESCRIPTION_LENGTH}
          placeholder="What is this project, in a sentence or two?" />
      </label>
      <LogoField project={project} name={name} artwork={artwork} value={logo} onChange={setLogo} />
      <label className="field">GitHub repository
        <input id="edit-github" type="url" inputMode="url" value={github} onChange={(e) => setGithub(e.target.value)} placeholder="https://github.com/you/project"
          aria-invalid={shown && !!githubProblem} aria-describedby="edit-github-help" />
        <span id="edit-github-help" className={shown && githubProblem ? 'save-error small' : 'muted small'}>
          {shown && githubProblem ? githubProblem : 'Shows a GitHub button on the project banner.'}
        </span>
      </label>
      <label className="field">Website
        <input id="edit-website" type="url" inputMode="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://"
          aria-invalid={shown && !!websiteProblem} aria-describedby="edit-website-help" />
        <span id="edit-website-help" className={shown && websiteProblem ? 'save-error small' : 'muted small'}>
          {shown && websiteProblem ? websiteProblem : 'The finished project on the web. Shows a Website button on the banner.'}
        </span>
      </label>
      {conflict && (
        <div className="conflict" role="alert">
          <p><strong>This project changed elsewhere</strong> (now “{conflict.name}”, {PROJECT_STATE_LABELS[conflict.state]}). Your changes are still in the form.</p>
          <button type="button" className="btn primary" onClick={() => save(undefined, conflict.revision)}>Save my changes over it</button>
        </div>
      )}
      <SaveError error={conflict ? null : w.error} onRetry={save} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : 'Save project'}</button>
      <TrashButton what="project" id={project.id} title={project.name} onDone={() => { onDone(); navigate('/projects'); }} />
    </form>
  );
}

/** Choose the logo from the project's artwork, or upload one here. */
function LogoField({ project, name, artwork, value, onChange }: {
  project: Project; name: string; artwork: Item[]; value: string; onChange: (id: string) => void;
}) {
  const { ws, invalidate, toast } = useStudio();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const upload = async (file: File | undefined) => {
    if (!file) return;
    const bad = checkImageFile(file);
    if (bad) { setProblem(bad); return; }
    setBusy(true);
    setProblem('');
    try {
      const job = new ArtworkUpload(ws, await prepareImage(file), {
        art: { projectId: project.id, title: `${name.trim() || project.name} logo`, label: 'approved', logo: true },
      });
      await job.run();
      onChange(job.itemId);
      invalidate();
      toast('Logo uploaded');
    } catch (e) {
      setProblem(uploadErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="field">
      <label htmlFor="edit-logo">Logo</label>
      <div className="row tight wrap">
        <select id="edit-logo" value={value} onChange={(e) => onChange(e.target.value)} className="logo-select">
          <option value="">No logo</option>
          {artwork.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
        </select>
        <label className={'btn small file-btn' + (busy ? ' disabled' : '')}>
          <Icon name="upload" size={16} /> {busy ? 'Uploading…' : 'Upload a logo'}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy}
            onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </div>
      <span className="muted small">Shown beside the project name. A square PNG with a transparent background works best.</span>
      {problem && <span className="save-error small" role="alert">{problem}</span>}
    </div>
  );
}

function Overview({ project, pins, tasks, projects, items, journal, onEnd }: {
  project: Project; pins: Pin[]; tasks: Task[]; projects: Project[]; items: Item[]; journal: ProjectDetail['journal']; onEnd: () => void;
}) {
  const w = useWrite();
  const { toast } = useStudio();
  const { navigate } = useRoute();
  const showTab = (t: string) => navigate(`/projects/${project.id}?tab=${t}`, { replace: true });
  const dialogs = useItemDialogs({ onShowTab: (i) => showTab(TAB_FOR_KIND[i.kind]) });
  const [lastAction, setLastAction] = useState(project.lastAction ?? '');
  const [next, setNext] = useState(project.nextAction ?? '');
  const [state, setState] = useState(project.state);
  // Ending a session or an edit elsewhere changes these: follow along, but keep anything typed here.
  const saved = useRef(project);
  useEffect(() => {
    const was = saved.current;
    saved.current = project;
    setLastAction((v) => (v === (was.lastAction ?? '') ? project.lastAction ?? '' : v));
    setNext((v) => (v === (was.nextAction ?? '') ? project.nextAction ?? '' : v));
    setState((v) => (v === was.state ? project.state : v));
  }, [project]);
  const dirty = lastAction.trim() !== (project.lastAction ?? '') || next.trim() !== (project.nextAction ?? '') || state !== project.state;
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = await w.run('PATCH', `/projects/${project.id}`, { lastAction, nextAction: next, state, revision: project.revision });
    if (r) {
      setLastAction(lastAction.trim());
      setNext(next.trim());
      toast('Saved');
    }
  };
  const open = tasks.filter((t) => !t.completedAt);
  const last = journal.find((j) => j.kind === 'session');
  const decisions = items.filter((i) => i.kind === 'decision' && i.approval === 'approved');
  return (
    <div className="split">
      <div className="stack">
        <section className="card stack" aria-labelledby="last-h">
          <div className="row wrap"><h2 id="last-h">Last session</h2><div className="row tight"><SessionButtons project={project} onEnd={onEnd} /></div></div>
          {last ? (
            <>
              <p className="muted small">{new Date(last.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {last.authorName}{last.durationMin !== null && ` · ${formatMinutes(last.durationMin)}`}</p>
              {last.body && <p className="pre">{last.body}</p>}
              {last.blockers && <p><strong>Blockers:</strong> {last.blockers}</p>}
              {last.refs && <p><strong>References:</strong> {last.refs}</p>}
              <JournalEntryActions entry={last} label="last session summary" />
            </>
          ) : <p className="muted">No session recorded yet. End a session to leave yourself a summary for next time.</p>}
        </section>
        <form className="card stack" onSubmit={save}>
          <h2>Where you left off</h2>
          <label className="field">Last Action
            <textarea value={lastAction} onChange={(e) => setLastAction(e.target.value)} rows={4} maxLength={MAX_LAST_ACTION_LENGTH}
              placeholder="What did you do last?" aria-describedby="last-action-help" />
            <span id="last-action-help" className="muted small">Shown on the banner. Ending a session fills it in.</span>
          </label>
          <label className="field">Next Action
            <textarea value={next} onChange={(e) => setNext(e.target.value)} rows={7} maxLength={MAX_NEXT_ACTION_LENGTH}
              placeholder="What comes next? Add as much detail as you need." />
          </label>
          <label className="field">Project Status
            <select value={state} onChange={(e) => setState(e.target.value as Project['state'])}>
              {PROJECT_STATES.map((s) => <option key={s} value={s}>{PROJECT_STATE_LABELS[s]}</option>)}
            </select>
          </label>
          {w.error?.code === 'conflict' && <p className="save-error" role="alert">This project changed elsewhere. Reload to see the latest version; your text is still here.</p>}
          <SaveError error={w.error?.code === 'conflict' ? null : w.error} onRetry={save} />
          <button className="btn primary" disabled={!dirty || w.pending}>{w.pending ? 'Saving…' : 'Save'}</button>
        </form>
        <section className="card">
          <h2>Approved decisions</h2>
          {decisions.length ? <ul className="mini-pins">{decisions.slice(0, 6).map((d) => <li key={d.id}><Icon name="decision" size={16} /> {d.title}</li>)}</ul>
            : <p className="muted">No approved decisions yet.</p>}
        </section>
      </div>
      <div className="stack">
        <section className="card">
          <h2>Project tasks</h2>
          {open.length ? <ul className="tasks">{open.map((t) => <TaskRow key={t.id} task={t} projects={projects} showProject={false} />)}</ul>
            : <p className="muted">No open tasks.</p>}
        </section>
        <section className="card">
          <h2>Pinned</h2>
          {pins.length ? (
            <ul className="mini-pins">
              {pins.slice(0, 6).map((p) => (
                <li key={p.id}>
                  <Icon name="pin" size={16} />
                  {p.item.kind === 'link' && p.item.link ? (
                    <a href={p.item.link.url} target="_blank" rel="noopener noreferrer" className="mini-pin-open">
                      <span className="mini-pin-title">{p.item.title}</span> <Icon name="external" size={14} /><span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : (
                    <button type="button" className="mini-pin-open" onClick={() => dialogs.view(p.item)}>
                      <span className="mini-pin-title">{p.item.title}</span>
                    </button>
                  )}
                  <span className="muted small mini-pin-kind">{ITEM_KIND_LABELS[p.item.kind]}</span>
                </li>
              ))}
            </ul>
          ) : <p className="muted">Nothing pinned yet.</p>}
          {pins.length > 6 && <button type="button" className="link-btn small" onClick={() => showTab('Board')}>All {pins.length} on the Board</button>}
          {dialogs.element}
        </section>
      </div>
    </div>
  );
}

function MovePin({ project, pin, first, last }: { project: Project; pin: Pin; first: boolean; last: boolean }) {
  const w = useWrite();
  const move = (direction: 'earlier' | 'later') => w.run('POST', `/projects/${project.id}/pins/${pin.id}/move`, { direction });
  return (
    <>
      <button type="button" className="btn small icon-btn" onClick={() => move('earlier')} disabled={first || w.pending} aria-label={`Move ${pin.item.title} earlier`}><Icon name="up" size={16} /></button>
      <button type="button" className="btn small icon-btn" onClick={() => move('later')} disabled={last || w.pending} aria-label={`Move ${pin.item.title} later`}><Icon name="down" size={16} /></button>
    </>
  );
}

function Board({ project, pins, items }: { project: Project; pins: Pin[]; items: Item[] }) {
  const dialogs = useItemDialogs();
  const { navigate } = useRoute();
  const unpinned = items.filter((i) => i.kind !== 'task' && !pins.some((p) => p.itemId === i.id));
  const openTab = (i: Item) => {
    navigate(`/projects/${project.id}?tab=${TAB_FOR_KIND[i.kind]}`, { replace: true });
  };
  return (
    <>
      <h2>Pinned to board</h2>
      {pins.length === 0 ? <Empty>The board shows pinned ideas, notes, artwork, links and decisions. Pin something below.</Empty> : (
        <ul className="board">
          {pins.map((p, n) => (
            <li key={p.id}>
              <ItemCard item={p.item} onOpen={() => openTab(p.item)}>
                <MovePin project={project} pin={p} first={n === 0} last={n === pins.length - 1} />
                <PinToggle project={project} item={p.item} pin={p} />
                <EditButtons item={p.item} dialogs={dialogs} />
              </ItemCard>
            </li>
          ))}
        </ul>
      )}
      {unpinned.length > 0 && (
        <details className="spaced">
          <summary>Add to board ({unpinned.length} unpinned)</summary>
          <ul className="plain">{unpinned.map((i) => <li key={i.id} className="row"><span><span className="tag">{i.kind}</span> {i.title}</span><PinToggle project={project} item={i} /></li>)}</ul>
        </details>
      )}
      {dialogs.element}
    </>
  );
}

function ProjectTasks({ project, projects, tasks }: { project: Project; projects: Project[]; tasks: Task[] }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  return (
    <>
      <div className="row"><h2>Tasks</h2><button type="button" className="btn" onClick={() => setAdding(true)}><Icon name="plus" /> Task</button></div>
      {tasks.length ? <ul className="tasks">{tasks.map((t) => <TaskRow key={t.id} task={t} projects={projects} showProject={false} onEdit={setEditing} />)}</ul>
        : <Empty>No tasks yet. Add one with a due date to see it on the calendar.</Empty>}
      <Dialog open={adding} title={`Add task to ${project.name}`} onClose={() => setAdding(false)}>
        <TaskForm projects={projects} defaultProjectId={project.id} onDone={() => setAdding(false)} />
      </Dialog>
      <Dialog open={!!editing} title="Edit task" onClose={() => setEditing(null)}>
        {editing && <TaskForm projects={projects} task={editing} onDone={() => setEditing(null)} />}
      </Dialog>
    </>
  );
}

function Ideas({ project, items, pins }: { project: Project; items: Item[]; pins: Pin[] }) {
  const ideas = items.filter((i) => i.kind === 'idea');
  const w = useWrite();
  const dialogs = useItemDialogs();
  const [text, setText] = useState('');
  const [id, setId] = useState(newId);
  const [converting, setConverting] = useState<Item | null>(null);
  const add = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim()) return;
    const r = await w.run('POST', '/items', { id, kind: 'idea', title: text, projectId: project.id });
    if (r) { setText(''); setId(newId()); }
  };
  return (
    <>
      <form className="inline-add" onSubmit={add}>
        <label className="sr-only" htmlFor="new-idea">New idea for {project.name}</label>
        <input id="new-idea" value={text} onChange={(e) => setText(e.target.value)} placeholder={`New idea for ${project.name}`} maxLength={500} />
        <button className="btn primary" disabled={w.pending || !text.trim()}>{w.pending ? 'Saving…' : 'Add idea'}</button>
      </form>
      <SaveError error={w.error} onRetry={add} />
      {ideas.length === 0 ? <Empty>No ideas filed here yet. Capture one above or file one from the Inbox.</Empty> : (
        <ul className="idea-list">
          {ideas.map((i) => (
            <li key={i.id}>
              <IdeaRow project={project} item={i} pin={pins.find((p) => p.itemId === i.id)} dialogs={dialogs} onConvert={() => setConverting(i)} />
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!converting} title="Make a task from this idea" onClose={() => setConverting(null)}>
        {converting && <ConvertForm item={converting} onDone={() => setConverting(null)} />}
      </Dialog>
      {dialogs.element}
    </>
  );
}

/**
 * One idea on one line: the title opens it to read and edit; the buttons keep
 * their usual order. Implemented writes a journal entry and moves the idea to
 * the trash, with Undo.
 */
function IdeaRow({ project, item, pin, dialogs, onConvert }: { project: Project; item: Item; pin?: Pin; dialogs: ReturnType<typeof useItemDialogs>; onConvert: () => void }) {
  const w = useWrite();
  const done = useWrite();
  const { toast, ws, invalidate } = useStudio();
  const captured = new Date(item.createdAt);
  const toInbox = async () => {
    const r = await w.run('POST', `/items/${item.id}/file`, { projectId: null, revision: item.revision });
    if (r) toast('Moved back to Inbox');
  };
  const undoImplemented = async (journalId: string) => {
    try {
      const list = await api.get<TrashEntry[]>(`/api/w/${ws}/trash`, { fresh: true });
      const entry = list.find((e) => e.entityId === item.id);
      if (!entry) throw new Error('The idea is no longer in the trash.');
      await api.write('POST', `/api/w/${ws}/trash/${entry.id}/restore`, {}, newId());
      await api.write('POST', `/api/w/${ws}/journal/${journalId}/trash`, {}, newId());
      invalidate();
      toast('Undone: the idea is back and the journal entry is in the trash');
    } catch (e) {
      toast('Could not undo: ' + (e instanceof Error ? e.message : 'use the Trash page.'));
    }
  };
  const implemented = async () => {
    // A new journal entry each time, so implementing again after an Undo works.
    const journalId = newId();
    const r = await done.run('POST', `/items/${item.id}/implement`, { journalId, revision: item.revision });
    if (r) toast(`“${item.title}” implemented and added to the journal`, { label: 'Undo', run: () => void undoImplemented(journalId) });
  };
  return (
    <article className="card idea-line">
      <button type="button" className="idea-open" onClick={() => dialogs.edit(item)} title={item.title}>
        <span className="idea-title">{item.title}</span>
        {item.body && <span className="idea-has-text"><Icon name="note" size={14} /><span className="sr-only">, has notes</span></span>}
        <span className="sr-only">. Open to read and edit</span>
      </button>
      <time className="muted small idea-date" dateTime={item.createdAt} title={`Captured ${captured.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`}>
        {captured.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
      </time>
      <div className="idea-actions">
        <PinToggle project={project} item={item} pin={pin} />
        <button type="button" className="btn small" onClick={onConvert} aria-label={`Make a task from ${item.title}`} title="Make task">
          <Icon name="tasks" size={16} /><span className="btn-label"> Make task</span>
        </button>
        <button type="button" className="btn small" onClick={() => void implemented()} disabled={done.pending}
          aria-label={`Mark ${item.title} as implemented`} title="Implemented: add it to the journal">
          <Icon name="check" size={16} /><span className="btn-label"> Implemented</span>
        </button>
        <EditButtons item={item} dialogs={dialogs} />
        <button type="button" className="btn small" onClick={toInbox} disabled={w.pending} aria-label={`Move ${item.title} to Inbox`} title="Move to Inbox">
          <Icon name="inbox" size={16} /><span className="btn-label"> Move to Inbox</span>
        </button>
      </div>
      <SaveError error={w.error ?? done.error} onRetry={w.error ? toInbox : implemented} />
    </article>
  );
}

function ConvertForm({ item, onDone }: { item: Item; onDone: () => void }) {
  const w = useWrite();
  const { toast, today } = useStudio();
  const [id] = useState(newId);
  const [title, setTitle] = useState(item.title);
  const [dueDate, setDueDate] = useState(today);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const r = await w.run('POST', `/items/${item.id}/task`, { id, title, dueDate: dueDate || null });
    if (r) { toast('Task created. The idea stays, linked to it.'); onDone(); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">Task<input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={500} /></label>
      <label className="field">Due date <span className="muted">(optional)</span><input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
      <SaveError error={w.error} onRetry={submit} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : 'Create task'}</button>
    </form>
  );
}

/**
 * Start session times a creative block; End session records the time, what was
 * done and the next action in the journal. A session can also be ended without
 * a timer.
 */
function SessionButtons({ project, onEnd }: { project: Project; onEnd: () => void }) {
  const w = useWrite();
  const { toast } = useStudio();
  const elapsed = useElapsed(project.sessionStartedAt);
  const set = async (action: 'start' | 'cancel') => {
    const r = await w.run('POST', `/projects/${project.id}/session`, { action });
    if (r) toast(action === 'start' ? 'Session started' : 'Session cancelled. Nothing was saved to the journal.');
  };
  return (
    <>
      {elapsed === null ? (
        <button type="button" className="btn small" onClick={() => set('start')} disabled={w.pending}><Icon name="clock" size={16} /> Start session</button>
      ) : (
        <span className="session-live" role="status"><Icon name="clock" size={16} /> In session · {formatMinutes(elapsed)}</span>
      )}
      <button type="button" className={'btn small' + (elapsed !== null ? ' primary' : '')} onClick={onEnd}><Icon name="journal" size={16} /> End session</button>
      {elapsed !== null && <button type="button" className="btn small" onClick={() => set('cancel')} disabled={w.pending}
        title="Stops the timer without saving anything">Cancel session</button>}
      <SaveError error={w.error} />
    </>
  );
}
