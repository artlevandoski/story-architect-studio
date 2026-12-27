import { useEffect, useRef, useState, type FormEvent } from 'react';
import { copyText } from '../device';
import { useResource, useStudio, useWrite } from '../data';
import { latestSession } from '../../../shared/journal';
import { api } from '../api';
import { Link, useRoute } from '../router';
import { Dialog, Empty, ErrorRetry, Icon, Loading, SaveError, TaskRow } from '../ui';
import { ArtworkUpload, AssetImage, checkImageFile, prepareImage, uploadErrorText } from '../media';
import { checkProjectLink, MAX_DESCRIPTION_LENGTH } from '../../../shared/links';
import { TaskForm, TypeField } from '../forms';
import { DownloadImage, EditButtons, ItemCard, itemPlace, useItemDialogs } from '../items';
import { TrashButton, useMoveToTrash } from '../trash';
import { Markdown } from '../markdown';
import { CalendarView } from './Calendar';
import { ArtworkTab, DecisionsTab, JournalTab, LinksTab, NotesTab, PinToggle } from './ProjectTabs';
import { Overview, TaskTypeFilter, filterTasks, type TaskFilter } from './Overview';
import { QuestionsTab } from './Questions';
import { LogWork } from '../logWork';
import { AiSessions, ReviewDialog, useAiSessions } from '../aiSessions';
import { useAiVisible } from './Ai';
import { buildBrief } from '../../../shared/aiBrief';
import { firstLine, splitNextAction } from '../../../shared/nextAction';
import { newId } from '../../../shared/ids';
import {
  ART_ROLE_LABELS, PROJECT_STATES, PROJECT_STATE_LABELS,
  type AiSession, type ArtRole, type Item, type Pin, type Project, type ProjectDetail, type Task, type TrashEntry,
} from '../../../shared/types';

const TABS = ['Overview', 'Board', 'Tasks', 'Questions', 'Calendar', 'Ideas', 'Notes', 'Artwork', 'Links', 'Decisions', 'Journal'] as const;
const ALL: readonly string[] = TABS;

export function ProjectView({ id }: { id: string }) {
  const { search, navigate } = useRoute();
  const detail = useResource<ProjectDetail>(`/projects/${id}`);
  const all = useResource<Project[]>('/projects');
  const tabBar = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [logging, setLogging] = useState(false);
  const ai = useAiSessions(id);
  const aiVisible = useAiVisible();
  const { today, toast } = useStudio();
  const [reviewing, setReviewing] = useState<AiSession | null>(null);
  const fav = useWrite();
  const tab = ALL.includes(search.get('tab') ?? '') ? search.get('tab')! : 'Overview';
  const setTab = (t: string) => navigate(`/projects/${id}?tab=${t}`, { replace: true });
  const loaded = !!detail.data;
  // Search and the Artwork tab link straight to the uploaded logos and covers.
  const asked = search.get('edit') === 'images';
  useEffect(() => { if (asked && loaded) setEditing(true); }, [asked, loaded]);
  const closeEdit = () => {
    setEditing(false);
    if (asked) navigate(`/projects/${id}${search.get('tab') ? `?tab=${tab}` : ''}`, { replace: true });
  };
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
  // A copy saved on this device by an older version has no lastSession.
  const lastSession = detail.data.lastSession ?? latestSession(journal);
  const questions = detail.data.questions ?? [];
  const next = splitNextAction(project);
  const projects = all.data ?? [project];
  const count = items.length;
  const toggleFavorite = () => fav.run('PATCH', `/projects/${project.id}`, { favorite: !project.favorite, revision: project.revision });

  const copyUpdate = async () => {
    const text = buildBrief({ detail: { ...detail.data!, lastSession, questions }, since: null, today, ending: 'paste' });
    const more = `/ai?project=${id}`;
    if (await copyText(text)) toast('Brief copied. Paste it into your AI chat to start work.', { label: 'Add notes or links', run: () => navigate(more) });
    else toast('Could not copy. Select the text on the AI page instead.', { label: 'Open the AI page', run: () => navigate(more) });
  };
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
          {/* The Overview shows these in full right below. */}
          {tab !== 'Overview' && <div className="banner-left-off">
            {next && (
              <>
                <span className="banner-label">Next action</span>
                <p className="clamp short">{next.action}</p>
              </>
            )}
            {(project.lastAction || !next) && <span className="banner-label">Where you left off</span>}
            {project.lastAction ? <p className="clamp short">{firstLine(project.lastAction)}</p> : !next && (
              <p className="muted">Nothing recorded yet.{' '}
                <button type="button" className="link-btn" onClick={() => setTab('Overview')}>Add it in Overview</button>
              </p>
            )}
          </div>}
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
          <button type="button" className="btn small" onClick={() => setLogging(true)}><Icon name="journal" size={16} /> Log work</button>
          {aiVisible && <button type="button" className="btn small" onClick={() => void copyUpdate()} title="Copies where the project stands, to paste into any AI chat"><Icon name="ai" size={16} /> Brief an AI</button>}
          <button type="button" className="btn small" onClick={() => setEditing(true)}><Icon name="edit" size={16} /> Edit project</button>
          <button type="button" className="btn small" onClick={toggleFavorite} disabled={fav.pending} aria-pressed={project.favorite}>
            <Icon name="star" size={16} /> {project.favorite ? 'Favorite' : 'Add to favorites'}
          </button>
        </div>
        <SaveError error={fav.error} />
        </div>
        {project.logoAssetId && <AssetImage assetId={project.logoAssetId} alt="" className="banner-logo" />}
      </header>

      <AiSessions sessions={ai} onReview={setReviewing} />

      <div className="tabs-wrap">
        <div className="tabs" role="tablist" aria-label="Project sections" ref={tabBar}>
          {TABS.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>
          ))}
        </div>
      </div>

      <div role="tabpanel" aria-label={tab}>
        {tab === 'Overview' && <Overview project={project} pins={pins} tasks={tasks} projects={projects} items={items} last={lastSession} questions={questions} />}
        {tab === 'Board' && <Board project={project} pins={pins} items={items} />}
        {tab === 'Tasks' && <ProjectTasks project={project} projects={projects} tasks={tasks} />}
        {tab === 'Questions' && <QuestionsTab project={project} questions={questions} />}
        {tab === 'Calendar' && <CalendarView projectId={project.id} projects={projects} />}
        {tab === 'Ideas' && <Ideas project={project} items={items} pins={pins} />}
        {tab === 'Notes' && <NotesTab project={project} items={items} pins={pins} />}
        {tab === 'Artwork' && <ArtworkTab project={project} items={items} pins={pins} projects={projects} />}
        {tab === 'Links' && <LinksTab project={project} items={items} pins={pins} projects={projects} />}
        {tab === 'Decisions' && <DecisionsTab project={project} items={items} />}
        {tab === 'Journal' && <JournalTab project={project} journal={journal} onLog={() => setLogging(true)} />}
      </div>

      <Dialog open={editing} title="Edit project" onClose={closeEdit}>
        <ProjectEditForm project={project} items={items} showImages={asked} onDone={closeEdit} />
      </Dialog>
      <ReviewDialog session={reviewing} projects={[project]} onClose={() => setReviewing(null)} />
      <Dialog open={logging} title="Log work" wide onClose={() => setLogging(false)}>
        <LogWork project={project} lastSession={lastSession} sessions={ai} onReview={(s) => { setLogging(false); setReviewing(s); }} onDone={() => setLogging(false)} />
      </Dialog>
    </div>
  );
}

function ProjectEditForm({ project, items, showImages, onDone }: { project: Project; items: Item[]; showImages: boolean; onDone: () => void }) {
  const w = useWrite();
  const { navigate } = useRoute();
  const { toast } = useStudio();
  const [name, setName] = useState(project.name);
  const [type, setType] = useState(project.type);
  const [state, setState] = useState(project.state);
  // A picture in the trash is not listed here, and saving it again would be refused.
  const listed = (id: string | null) => (id && items.some((i) => i.id === id) ? id : '');
  const [cover, setCover] = useState(listed(project.coverItemId));
  const [logo, setLogo] = useState(listed(project.logoItemId));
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
      <ImageField role="cover" project={project} name={name} artwork={artwork} value={cover} onChange={setCover} />
      <ImageField role="logo" project={project} name={name} artwork={artwork} value={logo} onChange={setLogo} />
      <UploadedImages images={items.filter((i) => i.artRole)} inUse={{ cover, logo }} start={showImages}
        onRemoved={(id) => { if (cover === id) setCover(''); if (logo === id) setLogo(''); }} />
      <label className="field">Description
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={MAX_DESCRIPTION_LENGTH}
          placeholder="What is this project, in a sentence or two?" />
      </label>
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
      <div className="field">
        <label htmlFor="edit-id">Project ID</label>
        <div className="row tight">
          <input id="edit-id" className="project-id" readOnly value={project.id} onFocus={(e) => e.target.select()} aria-describedby="edit-id-help" />
          <button type="button" className="btn" onClick={async () => {
            if (await copyText(project.id)) toast('Project ID copied');
            else { document.querySelector<HTMLInputElement>('#edit-id')?.select(); toast('Could not copy. The ID is selected: copy it from there.'); }
          }}>Copy project ID</button>
        </div>
        <span id="edit-id-help" className="muted small">For the “Story Architect Studio ID” line in the project's README.</span>
      </div>
      <SaveError error={conflict ? null : w.error} onRetry={save} />
      <button className="btn primary" disabled={w.pending}>{w.pending ? 'Saving…' : 'Save project'}</button>
      <TrashButton what="project" id={project.id} title={project.name} onDone={() => { onDone(); navigate('/projects'); }} />
    </form>
  );
}

const IMAGE_FIELDS: Record<ArtRole, { none: string; upload: string; help: string }> = {
  cover: { none: 'Color and type icon', upload: 'Upload a cover', help: 'Shown on the project card. A wide picture works best.' },
  logo: { none: 'No logo', upload: 'Upload a logo', help: 'Shown beside the project name. A square PNG with a transparent background works best.' },
};

/** Choose the cover or logo from the project's pictures, or upload one here. An upload stays out of the Artwork tab. */
function ImageField({ role, project, name, artwork, value, onChange }: {
  role: ArtRole; project: Project; name: string; artwork: Item[]; value: string; onChange: (id: string) => void;
}) {
  const { ws, invalidate, toast } = useStudio();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const words = IMAGE_FIELDS[role];
  const upload = async (file: File | undefined) => {
    if (!file) return;
    const bad = checkImageFile(file);
    if (bad) { setProblem(bad); return; }
    setBusy(true);
    setProblem('');
    try {
      const job = new ArtworkUpload(ws, await prepareImage(file), {
        art: { projectId: project.id, title: `${name.trim() || project.name} ${role}`, label: 'approved', [role]: true, role },
      });
      await job.run();
      onChange(job.itemId);
      invalidate();
      toast(`${ART_ROLE_LABELS[role]} uploaded`);
    } catch (e) {
      setProblem(uploadErrorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="field">
      <label htmlFor={`edit-${role}`}>{ART_ROLE_LABELS[role]}</label>
      <div className="row tight wrap">
        <select id={`edit-${role}`} value={value} onChange={(e) => onChange(e.target.value)} className="logo-select" aria-describedby={`edit-${role}-help`}>
          <option value="">{words.none}</option>
          {artwork.map((a) => <option key={a.id} value={a.id}>{a.title}</option>)}
        </select>
        <label className={'btn small file-btn' + (busy ? ' disabled' : '')}>
          <Icon name="upload" size={16} /> {busy ? 'Uploading…' : words.upload}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={busy}
            onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
      </div>
      <span id={`edit-${role}-help`} className="muted small">{words.help}</span>
      {problem && <span className="save-error small" role="alert">{problem}</span>}
    </div>
  );
}

/** The pictures uploaded as a logo or cover: download one, list it with the artwork after all, or remove it. */
function UploadedImages({ images, inUse, start, onRemoved }: { images: Item[]; inUse: Record<ArtRole, string>; start: boolean; onRemoved: (id: string) => void }) {
  const w = useWrite();
  const trash = useMoveToTrash();
  const { toast } = useStudio();
  const box = useRef<HTMLDivElement>(null);
  // Opened from a link to these pictures: begin here. The dialog focuses its first field, so wait for that.
  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => { box.current?.focus(); box.current?.scrollIntoView({ block: 'center' }); }, 50);
    return () => clearTimeout(t);
  }, [start]);
  if (!images.length) return null;
  const show = async (i: Item) => {
    if (await w.run('PATCH', `/items/${i.id}`, { artRole: null, revision: i.revision })) toast(`“${i.title}” is now in the Artwork tab`);
  };
  return (
    <div className="field" role="group" aria-labelledby="uploaded-images" tabIndex={-1} ref={box}>
      <span id="uploaded-images">Uploaded logos and covers</span>
      <ul className="versions uploaded-images">
        {images.map((i) => (
          <li key={i.id}>
            <AssetImage assetId={i.asset?.id} alt="" />
            <span>{i.title}<br />
              <span className="muted small">{[inUse.cover === i.id && 'Used as cover', inUse.logo === i.id && 'Used as logo'].filter(Boolean).join(' · ') || 'Not used'}</span>
            </span>
            <div className="row tight wrap">
              <DownloadImage title={i.title} asset={i.asset} />
              <button type="button" className="btn small" onClick={() => void show(i)} disabled={w.pending} aria-label={`Show ${i.title} in Artwork`}>Show in Artwork</button>
              <button type="button" className="btn small danger" disabled={trash.pending} title="Move to trash" aria-label={`Move ${i.title} to trash`}
                onClick={async () => { if (await trash.move('item', i.id, i.title)) onRemoved(i.id); }}><Icon name="trash" size={16} /></button>
            </div>
          </li>
        ))}
      </ul>
      <span className="muted small">These stay out of the Artwork tab.</span>
      <SaveError error={w.error ?? trash.error} />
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
  const unpinned = items.filter((i) => i.kind !== 'task' && !i.artRole && !pins.some((p) => p.itemId === i.id));
  const openTab = (i: Item) => {
    navigate(itemPlace(project.id, i), { replace: true });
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
  const [filter, setFilter] = useState<TaskFilter>('all');
  const shown = filterTasks(tasks, filter);
  return (
    <>
      <div className="row"><h2>Tasks</h2><button type="button" className="btn" onClick={() => setAdding(true)}><Icon name="plus" /> Task</button></div>
      {tasks.length > 0 && <TaskTypeFilter tasks={tasks} value={filter} onChange={setFilter} />}
      {shown.length ? <ul className="tasks">{shown.map((t) => <TaskRow key={t.id} task={t} projects={projects} showProject={false} onEdit={setEditing} />)}</ul>
        : tasks.length ? <Empty>No {filter === 'test' ? 'tests' : 'to-dos'} here.</Empty> : <Empty>No tasks yet. Add one with a due date to see it on the calendar.</Empty>}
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
