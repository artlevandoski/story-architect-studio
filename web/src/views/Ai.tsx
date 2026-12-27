// The AI page: what waits for the owner, how to start work with an AI, and which
// AIs are connected. The studio never contacts an AI itself.
import { useEffect, useMemo, useRef, useState } from 'react';
import { connectionLine, useAiAccess } from '../aiConnections';
import { AiProposals } from '../aiProposals';
import { AiSessions, ReviewDialog, useAiSessions } from '../aiSessions';
import { useResource, useStudio } from '../data';
import { copyText } from '../device';
import { AddNote } from '../noteForm';
import { Link, useRoute } from '../router';
import { Dialog, Empty, ErrorRetry, Icon, Loading } from '../ui';
import { buildBrief } from '../../../shared/aiBrief';
import { environmentOf } from '../../../shared/health';
import { latestSession } from '../../../shared/journal';
import { allProjects, resumeProject } from '../../../shared/projectOrder';
import type { AiProposal, AiSession, Item, Project, ProjectDetail } from '../../../shared/types';

// ---------- showing or hiding AI ----------

const AI_KEY = 'sas.showAi';
const AI_EVENT = 'sas-ai-visibility';

/** A device preference. Hiding AI removes its entry points; every other feature works the same. */
export function useAiVisible(): boolean {
  const [visible, setVisible] = useState(() => localStorage.getItem(AI_KEY) !== 'off');
  useEffect(() => {
    const sync = () => setVisible(localStorage.getItem(AI_KEY) !== 'off');
    addEventListener(AI_EVENT, sync);
    addEventListener('storage', sync);
    return () => { removeEventListener(AI_EVENT, sync); removeEventListener('storage', sync); };
  }, []);
  return visible;
}
export function setAiVisible(on: boolean) {
  localStorage.setItem(AI_KEY, on ? 'on' : 'off');
  dispatchEvent(new Event(AI_EVENT));
}

// ---------- the AI page ----------

const CONNECTIONS = '/settings#ai-connections';
type Access = ReturnType<typeof useAiAccess>;

export function AiView() {
  const { session } = useStudio();
  const visible = useAiVisible();
  const projects = useResource<Project[]>('/projects');
  const access = useAiAccess();
  // Only the self-hosted edition can have connected AIs.
  const canConnect = environmentOf(session) === 'self-hosted';

  if (!visible) {
    return (
      <div className="page">
        <h1>AI</h1>
        <Empty>The AI page is hidden on this device. Turn it back on in <Link to="/settings">Settings</Link>.</Empty>
      </div>
    );
  }
  return (
    <div className="page ai-page">
      <h1>AI</h1>
      <p className="muted">Start work with an AI on a project, and review what comes back. Nothing changes in the studio until you add it.</p>
      <Waiting projects={projects.data ?? []} />
      {projects.error ? <ErrorRetry error={projects.error} onRetry={projects.reload} what="projects" /> : !projects.data ? <Loading />
        : <StartWork projects={projects.data} access={canConnect ? access : null} />}
      {canConnect && <Connected access={access} projects={projects.data ?? []} />}
    </div>
  );
}

function Waiting({ projects }: { projects: Project[] }) {
  const sessions = useAiSessions();
  const proposals = useResource<AiProposal[]>('/ai-proposals').data ?? [];
  const [reviewing, setReviewing] = useState<AiSession | null>(null);
  const nothing = !proposals.length && !sessions.some((s) => s.status === 'waiting');
  return (
    <section className="card stack" aria-labelledby="ai-waiting">
      <h2 id="ai-waiting">Waiting for you</h2>
      {nothing && <p className="muted small">Nothing to review. Notes and new projects from a connected AI appear here and on the Dashboard.</p>}
      <AiProposals />
      <AiSessions sessions={sessions} onReview={setReviewing} named />
      <ReviewDialog session={reviewing} projects={projects} onClose={() => setReviewing(null)} />
    </section>
  );
}

function StartWork({ projects, access }: { projects: Project[]; access: Access | null }) {
  const { search, navigate } = useRoute();
  const list = useMemo(() => allProjects(projects), [projects]);
  const asked = search.get('project');
  const project = list.find((p) => p.id === asked) ?? resumeProject(list) ?? list[0];
  return (
    <section className="card stack" aria-labelledby="ai-start">
      <h2 id="ai-start">Start work</h2>
      {!project ? <Empty><p>Create a project first.</p><Link to="/projects?new=1" className="btn primary">New project</Link></Empty> : (
        <>
          <label className="field">Project
            <select value={project.id} onChange={(e) => navigate(`/ai?project=${e.target.value}`, { replace: true })}>
              {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <div className="ai-ways">
            {access && <WithConnected project={project} access={access} />}
            <WithAny key={project.id} project={project} />
          </div>
        </>
      )}
    </section>
  );
}

function Phrase({ text }: { text: string }) {
  const { toast } = useStudio();
  return (
    <div className="row tight wrap">
      <p className="ai-phrase"><strong>{text}</strong></p>
      <button type="button" className="btn" aria-label={`Copy “${text}”`}
        onClick={async () => toast(await copyText(text) ? 'Copied. Paste it into the chat.' : 'Could not copy. Type it into the chat.')}>Copy</button>
    </div>
  );
}

function WithConnected({ project, access: { data, error, reload } }: { project: Project; access: Access }) {
  const able = data?.enabled ? data.connections.filter((c) => c.canSend) : [];
  const here = able.filter((c) => !c.projects || c.projects.includes(project.id));
  return (
    <div className="stack">
      <h3>With a connected AI</h3>
      {!data ? (error ? <ErrorRetry error={error} onRetry={reload} what="the AI connections" /> : <Loading />)
        : !data.enabled && data.connections.length ? (
          <p>AI connections are turned off. <Link to={CONNECTIONS}>Turn them on in Settings</Link>.</p>
        ) : !able.length ? (
          <p>No AI is connected for sessions. Once one is, it reads the project and sends its note by itself. <Link to={CONNECTIONS}>Connect an AI in Settings</Link>.</p>
        ) : !here.length ? (
          <p>No connected AI may work on {project.name}. <Link to={CONNECTIONS}>Change what it can read in Settings</Link>.</p>
        ) : (
          <>
            <p>Say this in a chat with {here.map((c) => c.name).join(' or ')}:</p>
            <Phrase text={`Start Studio Session on ${project.name}`} />
            <p>When you finish, say <strong>End Studio Session</strong>. Its note then waits for you at the top of this page.</p>
            <p className="muted small">For work that is not in the studio yet, say <strong>Start Studio Project</strong>.</p>
          </>
        )}
    </div>
  );
}

function WithAny({ project }: { project: Project }) {
  const detail = useResource<ProjectDetail>(`/projects/${project.id}`);
  const { toast, today } = useStudio();
  const [chosen, setChosen] = useState<string[]>([]);
  // The owner's own version of the brief, once they changed it.
  const [edited, setEdited] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const reading = useRef<HTMLDetailsElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  const generated = useMemo(() => {
    const d = detail.data;
    if (!d) return '';
    return buildBrief({
      detail: { ...d, lastSession: d.lastSession ?? latestSession(d.journal), questions: d.questions ?? [] },
      since: null, today, ending: 'paste', chosen: d.items.filter((i) => chosen.includes(i.id)),
    });
  }, [detail.data, chosen, today]);

  const items = detail.data?.items ?? [];
  const notes = items.filter((i) => i.kind === 'note');
  const links = items.filter((i) => i.kind === 'link' && i.link);
  const count = [...notes, ...links].filter((i) => chosen.includes(i.id)).length;
  const text = edited ?? generated;
  const tick = (i: Item) => (
    <label key={i.id} className="check">
      <input type="checkbox" checked={chosen.includes(i.id)} disabled={edited !== null}
        onChange={(e) => setChosen((s) => e.target.checked ? [...s, i.id] : s.filter((x) => x !== i.id))} />
      <span>{i.title}{i.link && <span className="muted small"> · {i.link.provider}{i.link.private ? ' · Private' : ''}</span>}</span>
    </label>
  );
  const copy = async () => {
    if (await copyText(text)) { toast('Brief copied. Paste it into your AI chat to start work.'); return; }
    if (reading.current) reading.current.open = true;
    area.current?.select();
    toast('Could not copy. The text is selected: copy it from there.');
  };

  return (
    <div className="stack">
      <h3>With any other AI</h3>
      {detail.error ? <ErrorRetry error={detail.error} onRetry={detail.reload} what="the project" /> : !detail.data ? <Loading /> : (
        <>
          <ol>
            <li>Copy the brief and paste it into the chat. It says where {project.name} stands.</li>
            <li>When you finish, ask: “Write the session note now, in the format from the brief.”</li>
            <li>Copy the answer and paste it here.</li>
          </ol>
          <div className="row tight wrap">
            <button type="button" className="btn primary" onClick={() => void copy()}><Icon name="ai" size={16} /> Copy brief</button>
            <button type="button" className="btn" onClick={() => setPasting(true)}><Icon name="note" size={16} /> Paste an AI note</button>
            {edited !== null && <span className="pill">Edited</span>}
          </div>
          <details>
            <summary>Choose notes and links{count ? ` (${count} added)` : ''}</summary>
            <div className="stack">
              <p className="muted small">The brief leaves these out unless you tick them. Artwork and local file paths always stay out.</p>
              {edited !== null && <p className="small">You edited the brief. Discard your edits below to change this.</p>}
              {!notes.length && !links.length && <p className="muted small">This project has no notes or links yet.</p>}
              {notes.length > 0 && <fieldset className="field"><legend>Notes</legend>{notes.map(tick)}</fieldset>}
              {links.length > 0 && <fieldset className="field"><legend>Links</legend>{links.map(tick)}</fieldset>}
            </div>
          </details>
          <details ref={reading}>
            <summary>Read or edit the brief</summary>
            <div className="stack">
              <label className="sr-only" htmlFor="brief-text">Brief for {project.name}</label>
              <textarea id="brief-text" ref={area} className="brief-text" value={text} rows={22} onChange={(e) => setEdited(e.target.value)} spellCheck />
              {edited !== null && <div><button type="button" className="btn small" onClick={() => { setEdited(null); area.current?.focus(); }}>Discard my edits</button></div>}
            </div>
          </details>
          <Dialog open={pasting} title={`AI note for ${project.name}`} wide onClose={() => setPasting(false)}>
            <AddNote project={project} shown onChecking={ignore} onDone={() => setPasting(false)} />
          </Dialog>
        </>
      )}
    </div>
  );
}
const ignore = () => {};

function Connected({ access: { data, error, reload }, projects }: { access: Access; projects: Project[] }) {
  return (
    <section className="card stack" aria-labelledby="ai-connected">
      <h2 id="ai-connected">Connected AIs</h2>
      {!data ? (error ? <ErrorRetry error={error} onRetry={reload} what="the AI connections" /> : <Loading />) : (
        <>
          {!data.connections.length ? <p className="muted small">None yet. A connected AI reads a project when you start a session, and cannot change anything itself.</p> : (
            <>
              {!data.enabled && <p className="small">AI connections are turned off, so these are paused.</p>}
              <ul className="backup-list">
                {data.connections.map((c) => (
                  <li key={c.id}><p className="backup-file"><strong>{c.name}</strong><span className="muted small">{connectionLine(c, projects)}</span></p></li>
                ))}
              </ul>
            </>
          )}
          <div><Link to={CONNECTIONS} className="btn">{data.connections.length ? 'Manage in Settings' : 'Connect an AI in Settings'}</Link></div>
        </>
      )}
    </section>
  );
}
