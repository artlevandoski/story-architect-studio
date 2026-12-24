import { useEffect, useMemo, useState } from 'react';
import { useResource, useStudio } from '../data';
import { latestSession } from '../../../shared/journal';
import { Link, useRoute } from '../router';
import { Empty, ErrorRetry, Icon, Loading } from '../ui';
import { HANDOFF_FORMATS, HANDOFF_FORMAT_LABELS, buildHandoff, handoffLinks, type HandoffFormat } from '../../../shared/handoff';
import type { Project, ProjectDetail } from '../../../shared/types';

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

// ---------- AI Workspace ----------

export function AiView() {
  const { search, navigate } = useRoute();
  const visible = useAiVisible();
  const projects = useResource<Project[]>('/projects');
  const list = projects.data ?? [];
  const projectId = search.get('project') ?? list[0]?.id ?? '';

  if (!visible) {
    return (
      <div className="page">
        <h1>AI Workspace</h1>
        <Empty>The AI Workspace is hidden on this device. Turn it back on in <Link to="/settings">Settings</Link>.</Empty>
      </div>
    );
  }
  return (
    <div className="page">
      <h1>AI Workspace</h1>
      <p className="muted">Build a handoff for Claude, ChatGPT or a coding agent from what you already saved: the next action, where things stand, open tasks and questions, approved decisions, notes you choose and saved conversation links. Nothing is sent anywhere; you review and copy it yourself.</p>
      {projects.error ? <ErrorRetry error={projects.error} onRetry={projects.reload} what="projects" /> : !projects.data ? <Loading /> :
        list.length === 0 ? <Empty><p>Create a project first.</p><Link to="/projects?new=1" className="btn primary">New project</Link></Empty> : (
          <>
            <label className="field inline">Project
              <select value={projectId} onChange={(e) => navigate(`/ai?project=${e.target.value}`, { replace: true })}>
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
            {projectId && <Handoff key={projectId} projectId={projectId} />}
          </>
        )}
    </div>
  );
}

function Handoff({ projectId }: { projectId: string }) {
  const detail = useResource<ProjectDetail>(`/projects/${projectId}`);
  const { toast } = useStudio();
  const [format, setFormat] = useState<HandoffFormat>('markdown');
  const [notes, setNotes] = useState<string[]>([]);
  const [includePrivateLinks, setPrivate] = useState(false);
  const [includeOtherLinks, setOther] = useState(false);
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);

  const generated = useMemo(() => {
    if (!detail.data) return '';
    const d = detail.data;
    return buildHandoff({
      project: d.project, latestSession: d.lastSession ?? latestSession(d.journal),
      openTasks: d.tasks.filter((t) => !t.completedAt), items: d.items, questions: d.questions ?? [], selectedNoteIds: notes,
      includePrivateLinks, includeOtherLinks,
    }, format);
  }, [detail.data, format, notes, includePrivateLinks, includeOtherLinks]);

  // Follow the options until the user edits the preview; never overwrite their edits silently.
  useEffect(() => { if (!edited) setText(generated); }, [generated, edited]);

  if (detail.error) return <ErrorRetry error={detail.error} onRetry={detail.reload} what="the project" />;
  if (!detail.data) return <Loading />;
  const d = detail.data;
  const noteItems = d.items.filter((i) => i.kind === 'note');
  const included = handoffLinks({ items: d.items, includePrivateLinks, includeOtherLinks });
  const privateCount = d.items.filter((i) => i.kind === 'link' && i.link?.private).length;
  const fileName = format === 'claude' ? 'CLAUDE.md' : format === 'agents' ? 'AGENTS.md' : format === 'text' ? 'handoff.txt' : 'handoff.md';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch {
      const ta = document.getElementById('handoff-text') as HTMLTextAreaElement | null;
      ta?.select();
      toast('Select all and copy manually');
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="ai-grid">
      <section className="card stack" aria-labelledby="ai-opts">
        <h2 id="ai-opts">What to include</h2>
        <div className="segmented wrap" role="group" aria-label="Format">
          {HANDOFF_FORMATS.map((f) => <button key={f} type="button" aria-pressed={format === f} onClick={() => setFormat(f)}>{HANDOFF_FORMAT_LABELS[f]}</button>)}
        </div>
        <p className="small muted">Always included: the next action, last session, where things stand, open tasks with their details, open questions and approved decisions.</p>
        <fieldset className="field">
          <legend>Notes</legend>
          {noteItems.length === 0 ? <p className="muted small">No notes in this project.</p> : noteItems.map((n) => (
            <label key={n.id} className="check">
              <input type="checkbox" checked={notes.includes(n.id)} onChange={(e) => setNotes((s) => e.target.checked ? [...s, n.id] : s.filter((x) => x !== n.id))} /> {n.title}
            </label>
          ))}
        </fieldset>
        <fieldset className="field">
          <legend>Links</legend>
          <p className="muted small">Saved ChatGPT and Claude conversations are included. {included.length} {included.length === 1 ? 'link' : 'links'} will be included.</p>
          <label className="check"><input type="checkbox" checked={includeOtherLinks} onChange={(e) => setOther(e.target.checked)} /> Include other saved web links</label>
          <label className="check"><input type="checkbox" checked={includePrivateLinks} onChange={(e) => setPrivate(e.target.checked)} /> Include private links{privateCount ? ` (${privateCount})` : ''}</label>
        </fieldset>
        <p className="small muted">Artwork, attachments and local file paths are always left out.</p>
      </section>
      <section className="card stack" aria-labelledby="ai-preview">
        <div className="row"><h2 id="ai-preview">Preview</h2>{edited && <span className="pill">Edited</span>}</div>
        <label className="sr-only" htmlFor="handoff-text">Handoff text (editable)</label>
        <textarea id="handoff-text" className="handoff" value={text} rows={22} onChange={(e) => { setText(e.target.value); setEdited(true); }} spellCheck />
        {edited && (
          <p className="small muted">You edited the preview, so option changes no longer update it.{' '}
            <button type="button" className="btn small" onClick={() => { setEdited(false); setText(generated); }}>Discard edits and regenerate</button>
          </p>
        )}
        <div className="row end wrap">
          <button type="button" className="btn" onClick={download}><Icon name="down" size={16} /> Save as {fileName}</button>
          <button type="button" className="btn primary" onClick={copy}>Copy {HANDOFF_FORMAT_LABELS[format]}</button>
        </div>
      </section>
    </div>
  );
}
