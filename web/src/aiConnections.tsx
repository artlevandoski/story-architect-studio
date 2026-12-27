// Settings → AI connections (self-hosted edition): which AIs may read the studio
// and send notes. Also the page an app such as Claude opens to ask for access.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiFailure } from './api';
import { useResource, useStudio } from './data';
import { copyText } from './device';
import { useRoute } from './router';
import { Dialog, ErrorRetry, Loading, useConfirm } from './ui';
import { environmentOf } from '../../shared/health';
import type { AiAccessReport, AiConnection, AiConnectRequest, Project } from '../../shared/types';

const problemOf = (e: unknown) => (e instanceof Error ? e.message : 'That did not work. Try again.');
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

/** One line on what a connection may do and when it last did. */
export function connectionLine(c: AiConnection, projects: Project[]): string {
  const names = c.projects?.flatMap((id) => projects.find((p) => p.id === id)?.name ?? []);
  const reads = !names ? 'All projects' : names.length ? names.join(', ') : 'No current project';
  return `${reads} · ${c.canSend ? 'reads and sends notes' : 'reads only'} · ${c.usedAt ? `last used ${day(c.usedAt)}` : 'not used yet'}`;
}

/** The connections, or undefined while loading and in editions without them. Never kept on the device. */
export function useAiAccess() {
  const { session, version } = useStudio();
  const here = environmentOf(session) === 'self-hosted';
  const [data, setData] = useState<AiAccessReport>();
  const [error, setError] = useState<ApiFailure | null>(null);
  const reload = useCallback(() => {
    if (!here) return;
    setError(null);
    api.get<AiAccessReport>('/api/ai', { fresh: true }).then(setData, (e: ApiFailure) => setError(e));
  }, [here]);
  useEffect(reload, [reload, version]);
  return { data, error, setData, reload };
}

interface Rights { projects: string[] | null; canSend: boolean }

/** What a connection may do. Shared by new keys, later changes and the approval page. */
function RightsFields({ value, onChange }: { value: Rights; onChange: (r: Rights) => void }) {
  const projects = useResource<Project[]>('/projects');
  const list = projects.data ?? [];
  const chosen = value.projects ?? [];
  return (
    <>
      <fieldset className="field">
        <legend>Projects it can read</legend>
        <label className="check"><input type="radio" name="ai-projects" checked={value.projects === null} onChange={() => onChange({ ...value, projects: null })} /> All projects, including new ones</label>
        <label className="check"><input type="radio" name="ai-projects" checked={value.projects !== null} onChange={() => onChange({ ...value, projects: [] })} /> Only the ones I choose</label>
        {value.projects !== null && (projects.error ? <ErrorRetry error={projects.error} onRetry={projects.reload} what="projects" /> : (
          <div className="ai-projects" role="group" aria-label="Chosen projects">
            {list.map((p) => (
              <label key={p.id} className="check">
                <input type="checkbox" checked={chosen.includes(p.id)} onChange={(e) => onChange({ ...value, projects: e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id) })} /> {p.name}
              </label>
            ))}
          </div>
        ))}
      </fieldset>
      <label className="check"><input type="checkbox" checked={value.canSend} onChange={(e) => onChange({ ...value, canSend: e.target.checked })} /> It can start sessions and send me notes</label>
      <p className="muted small">You review every note before it changes anything. An AI you connect sends what it reads to its own company, as it does with anything you type there.</p>
    </>
  );
}
const incomplete = (r: Rights) => r.projects !== null && !r.projects.length;

export function AiConnections() {
  const { session } = useStudio();
  return environmentOf(session) === 'self-hosted' ? <ConnectionCard /> : null;
}

function ConnectionCard() {
  const { toast } = useStudio();
  const { data, error, setData, reload } = useAiAccess();
  const projects = useResource<Project[]>('/projects');
  const confirm = useConfirm();
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AiConnection | null>(null);
  const here = location.origin;

  const send = async (path: string, body: unknown, done: string) => {
    setBusy(true);
    setProblem('');
    try {
      setData(await api.query<AiAccessReport>(`/api/ai${path}`, body));
      toast(done);
      return true;
    } catch (e) { setProblem(problemOf(e)); return false; } finally { setBusy(false); }
  };
  const remove = async (c: AiConnection) => {
    if (!await confirm.ask(`Disconnect “${c.name}”? It can no longer read your studio. Notes it already sent stay.`)) return;
    if (await send(`/connections/${c.id}/remove`, {}, 'Disconnected')) heading.current?.focus();
  };
  // Arriving from the AI page (/settings#ai-connections): bring the card into view,
  // again once the cards above have finished loading and moved it.
  const loaded = !!data;
  useEffect(() => {
    if (!loaded || location.hash !== '#ai-connections') return;
    const go = () => {
      const el = heading.current?.parentElement;
      if (!el) return;
      const bar = document.querySelector('.topbar')?.getBoundingClientRect().height ?? 0;
      el.style.scrollMarginTop = `${Math.ceil(bar) + 16}px`;
      el.scrollIntoView({ block: 'start' });
    };
    heading.current?.focus({ preventScroll: true });
    go();
    const later = setTimeout(go, 600);
    return () => clearTimeout(later);
  }, [loaded]);

  return (
    <section className="card stack" aria-labelledby="ai-connections-h" id="ai-connections">
      <h2 id="ai-connections-h" ref={heading} tabIndex={-1}>AI connections</h2>
      <p className="muted small">Let an AI read a project's current state when you start a session with it, and send its note back for you to review. It never sees your password, files or backups, and cannot delete or change anything itself.</p>
      {!data ? (error ? <ErrorRetry error={error} onRetry={reload} what="the AI connections" /> : <Loading />) : (
        <>
          <label className="check">
            <input type="checkbox" checked={data.enabled} disabled={busy} onChange={(e) => void send('/enabled', { enabled: e.target.checked, address: here }, e.target.checked ? 'AI connections are on' : 'AI connections are off')} /> Allow AI connections
          </label>
          {!data.enabled && data.connections.length > 0 && <p className="muted small">{data.connections.length === 1 ? 'One connection is' : `${data.connections.length} connections are`} paused until you turn this on again.</p>}
          {data.enabled && data.address !== here && (
            <div className="notice warn">
              <p>AI apps are told this studio is at <strong>{data.address}</strong>, and you opened it at <strong>{here}</strong>.</p>
              <button type="button" className="btn small" disabled={busy} onClick={() => void send('/enabled', { enabled: true, address: here }, 'Address changed')}>Use {here}</button>
            </div>
          )}
          {data.connections.length > 0 && (
            <ul className="backup-list">
              {data.connections.map((c) => (
                <li key={c.id}>
                  <p className="backup-file">
                    <strong>{c.name}</strong>
                    <span className="muted small">{connectionLine(c, projects.data ?? [])}</span>
                  </p>
                  <button type="button" className="btn small" disabled={busy} onClick={() => setEditing(c)} aria-label={`Change what ${c.name} can do`}>Change</button>
                  <button type="button" className="btn small danger" disabled={busy} onClick={() => void remove(c)} aria-label={`Disconnect ${c.name}`}>Disconnect</button>
                </li>
              ))}
            </ul>
          )}
          {data.enabled && (
            <>
              <div><button type="button" className="btn primary" onClick={() => setAdding(true)}>Connect an AI</button></div>
              <p className="muted small">For Claude Code and other tools on your own computers. The Claude, ChatGPT and Gemini apps connect from the internet, so they also need this studio to be reachable there over HTTPS.</p>
            </>
          )}
          {problem && <p className="save-error" role="alert">{problem}</p>}
        </>
      )}
      <Dialog open={adding} title="Connect an AI" onClose={() => setAdding(false)}>
        <NewKey onReport={setData} onDone={() => setAdding(false)} />
      </Dialog>
      <Dialog open={!!editing} title={editing ? `Change ${editing.name}` : ''} onClose={() => setEditing(null)}>
        {editing && <EditRights connection={editing} problem={problem} busy={busy} onSave={async (r) => { if (await send(`/connections/${editing.id}`, r, 'Connection changed')) setEditing(null); }} />}
      </Dialog>
      {confirm.element}
    </section>
  );
}

function EditRights({ connection, problem, busy, onSave }: { connection: AiConnection; problem: string; busy: boolean; onSave: (r: Rights) => Promise<void> }) {
  const [rights, setRights] = useState<Rights>({ projects: connection.projects, canSend: connection.canSend });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void onSave(rights); }}>
      <RightsFields value={rights} onChange={setRights} />
      {problem && <p className="save-error" role="alert">{problem}</p>}
      <button className="btn primary" disabled={busy || incomplete(rights)}>{busy ? 'Saving…' : 'Save'}</button>
    </form>
  );
}

function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
  const { toast } = useStudio();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} className="ai-command" readOnly rows={value.length > 60 ? 4 : 1} value={value} onFocus={(e) => e.target.select()} />
      <div><button type="button" className="btn small" onClick={async () => {
        if (await copyText(value)) toast('Copied');
        else { document.querySelector<HTMLTextAreaElement>(`#${id}`)?.select(); toast('Could not copy. The text is selected: copy it from there.'); }
      }}>Copy<span className="sr-only"> {label}</span></button></div>
    </div>
  );
}

function NewKey({ onReport, onDone }: { onReport: (r: AiAccessReport) => void; onDone: () => void }) {
  const [name, setName] = useState('Claude Code');
  const [rights, setRights] = useState<Rights>({ projects: null, canSend: true });
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const done = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (key) done.current?.focus(); }, [key]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      const r = await api.query<{ key: string; report: AiAccessReport }>('/api/ai/keys', { name, ...rights });
      onReport(r.report);
      setKey(r.key);
    } catch (x) { setProblem(problemOf(x)); } finally { setBusy(false); }
  };
  const address = `${location.origin}/mcp`;
  if (key) {
    return (
      <div className="stack">
        <h3 ref={done} tabIndex={-1} className="step-heading">Finish on your computer</h3>
        <p>For Claude Code, run this once in a terminal on the computer where you use it:</p>
        <CopyField id="ai-command" label="Command for Claude Code" value={`claude mcp add --transport http --scope user story-architect-studio ${address} --header "Authorization: Bearer ${key}"`} />
        <p>Then open a new Claude Code session and say <strong>“Start Studio Session”</strong>. The first time in a chat, it asks for the project's name or ID. When you finish, say <strong>“End Studio Session”</strong>. For work that is not in the studio yet, say <strong>“Start Studio Project”</strong>.</p>
        <details>
          <summary>Another tool</summary>
          <div className="stack">
            <CopyField id="ai-address" label="Server address" value={address} />
            <CopyField id="ai-key" label="Key (Bearer token)" value={key} />
          </div>
        </details>
        <p className="notice warn">The key is shown only now. It opens your projects like a password, so keep it private. If it gets out, press Disconnect.</p>
        <button type="button" className="btn primary" onClick={onDone}>Done</button>
      </div>
    );
  }
  return (
    <form className="stack" onSubmit={submit}>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} aria-describedby="ai-name-help" />
        <span id="ai-name-help" className="muted small">Shown on its sessions. Use one connection for each AI, so each knows what it has already read.</span></label>
      <RightsFields value={rights} onChange={setRights} />
      {problem && <p className="save-error" role="alert">{problem}</p>}
      <button className="btn primary" disabled={busy || incomplete(rights)}>{busy ? 'One moment…' : 'Create the connection'}</button>
    </form>
  );
}

/** /connect-ai: an app sent the owner here to ask for access. */
export function ConnectAi() {
  const { search } = useRoute();
  const query = search.toString();
  const [app, setApp] = useState<AiConnectRequest>();
  const [name, setName] = useState('');
  const [rights, setRights] = useState<Rights>({ projects: null, canSend: true });
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<AiConnectRequest>(`/api/ai/connect?${query}`, { fresh: true }).then((r) => { setApp(r); setName(r.known ?? r.name); }, (e) => setProblem(problemOf(e)));
  }, [query]);
  const answer = async (allow: boolean) => {
    setBusy(true);
    setProblem('');
    try {
      const { location: to } = await api.query<{ location: string }>('/api/ai/connect', { query, allow, name, ...rights });
      location.assign(to);
    } catch (e) { setProblem(problemOf(e)); setBusy(false); }
  };
  return (
    <div className="page">
      <h1>Connect an AI</h1>
      {!app ? (problem ? <p className="save-error" role="alert">{problem}</p> : <Loading />) : (
        <form className="card stack" onSubmit={(e) => { e.preventDefault(); void answer(true); }}>
          <p><strong>{app.known ?? `“${app.name}”`}</strong> asks to connect to your studio. Your approval goes to <strong>{app.host}</strong>.</p>
          {!app.known && <p className="notice warn">The studio does not know this app, and the name is only what it calls itself. Continue only if you started this yourself a moment ago.</p>}
          <label className="field">Name of this connection<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></label>
          <RightsFields value={rights} onChange={setRights} />
          {problem && <p className="save-error" role="alert">{problem}</p>}
          <div className="row tight wrap">
            <button className="btn primary" disabled={busy || incomplete(rights)}>Allow</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void answer(false)}>Do not allow</button>
          </div>
        </form>
      )}
    </div>
  );
}
