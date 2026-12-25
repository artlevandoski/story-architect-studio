// New projects a connected AI proposes: a strip, then "check and create", then
// the usual review of its starting note.
import { useState, type FormEvent } from 'react';
import { useAiAccess } from './aiConnections';
import { api } from './api';
import { useResource, useStudio, useWrite } from './data';
import { copyText } from './device';
import { TypeField } from './forms';
import { IncomingNote } from './noteForm';
import { useRoute } from './router';
import { Dialog, ErrorRetry, Icon, Loading, SaveError } from './ui';
import { newId } from '../../shared/ids';
import { MAX_DESCRIPTION_LENGTH } from '../../shared/links';
import { PROJECT_STATES, PROJECT_STATE_LABELS, type AiProposal, type AiProposalNote, type Project } from '../../shared/types';

export function AiProposals() {
  const list = useResource<AiProposal[]>('/ai-proposals').data ?? [];
  const { navigate } = useRoute();
  const [open, setOpen] = useState<AiProposal | null>(null);
  const [made, setMade] = useState<Project | null>(null);
  const close = () => { setOpen(null); setMade(null); };
  return (
    <>
      {list.length > 0 && (
        <section className="ai-sessions" aria-label="Proposed projects">
          <ul>{list.map((p) => (
            <li key={p.id} className="waiting">
              <Icon name="projects" />
              <p><strong>{p.aiName} proposes a new project: {p.name}.</strong> <span className="muted small">Nothing exists until you create it.</span></p>
              <button type="button" className="btn small primary" onClick={() => { setMade(null); setOpen(p); }} aria-label={`Review the proposed project ${p.name}`}>Review</button>
            </li>
          ))}</ul>
        </section>
      )}
      <Dialog open={!!open} title={made ? `Starting note for ${made.name}` : 'New project'} wide onClose={close}>
        {open && !made && <CreateProposed key={open.id} proposal={open} onMade={setMade} onClose={close} />}
        {open && made && (
          <>
            <p><strong>{made.name} is created.</strong> Now check what {open.aiName} wants to put in it. You can also close this and do it later from the project.</p>
            <IncomingNote project={made} onDone={() => { close(); navigate(`/projects/${made.id}`); }}
              session={{ id: open.id, projectId: made.id, projectName: made.name, aiName: open.aiName, status: 'waiting', startedAt: null, sentAt: open.sentAt }} />
          </>
        )}
      </Dialog>
    </>
  );
}

function CreateProposed({ proposal, onMade, onClose }: { proposal: AiProposal; onMade: (p: Project) => void; onClose: () => void }) {
  const loaded = useResource<AiProposalNote>(`/ai-proposals/${proposal.id}`);
  const projects = useResource<Project[]>('/projects').data ?? [];
  const access = useAiAccess().data;
  const { ws, toast, invalidate } = useStudio();
  const w = useWrite();
  const [projectId] = useState(newId);
  const [name, setName] = useState(proposal.name);
  const [type, setType] = useState(proposal.type);
  const [state, setState] = useState<string>('active');
  const [description, setDescription] = useState(proposal.description ?? '');
  const twin = projects.some((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase());
  const limited = access?.connections.some((c) => c.id === proposal.connectionId && c.projects);
  const create = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!name.trim()) return;
    const p = await w.run<Project>('POST', `/ai-proposals/${proposal.id}/accept`, { projectId, name, type, state, description });
    if (p) onMade(p);
  };
  const setAside = async () => {
    if (!await w.run('POST', `/ai-proposals/${proposal.id}/discard`, {})) return;
    toast('Proposal set aside. No project was created.', { label: 'Undo', run: () => {
      api.write('POST', `/api/w/${ws}/ai-proposals/${proposal.id}/discard`, { undo: true }, newId()).then(invalidate, () => toast('The proposal could not be brought back.'));
    } });
    onClose();
  };
  return (
    <form className="stack" onSubmit={create}>
      <p>{proposal.aiName} proposes this project. Change anything you like. Its tasks, questions and decisions come in the next step.</p>
      <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoFocus /></label>
      {twin && <p className="conflict" role="status">You already have a project with this name. Creating this one gives you two.</p>}
      <div className="two">
        <TypeField id="proposed-type" value={type} onChange={setType} />
        <label className="field">Status
          <select value={state} onChange={(e) => setState(e.target.value)}>
            {PROJECT_STATES.map((s) => <option key={s} value={s}>{PROJECT_STATE_LABELS[s]}</option>)}
          </select>
        </label>
      </div>
      <label className="field">Description
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={5} maxLength={MAX_DESCRIPTION_LENGTH} />
      </label>
      <details>
        <summary>Read the starting note</summary>
        {loaded.data ? <p className="pre small">{loaded.data.note ?? 'This note is no longer kept here.'}</p>
          : loaded.error ? <ErrorRetry error={loaded.error} onRetry={loaded.reload} what="the note" /> : <Loading />}
      </details>
      {limited && <p className="muted small">This connection may only read the projects you chose. To let it work on this one, tick it in Settings, AI connections, after you create it.</p>}
      <SaveError error={w.error} />
      <div className="row tight wrap">
        <button className="btn primary" disabled={w.pending || !name.trim()}>{w.pending ? 'Saving…' : 'Create project'}</button>
        <button type="button" className="btn" onClick={() => void setAside()} disabled={w.pending}>Set aside</button>
      </div>
    </form>
  );
}

/** In the New project window: a connected AI can fill it in from a chat. */
export function SayToPropose() {
  const { data } = useAiAccess();
  const { toast } = useStudio();
  if (!data?.enabled || !data.connections.some((c) => c.canSend)) return null;
  const say = 'Start Studio Project';
  return (
    <p className="ai-say muted small">Already working on it in a chat with a connected AI? Tell it: <strong>{say}</strong>{' '}
      <button type="button" className="btn small" onClick={async () => toast(await copyText(say) ? 'Copied. Paste it into the chat.' : 'Could not copy. Type it into the chat.')}>Copy</button>{' '}
      It gathers what it knows, asks you the rest and sends the project here for you to check.
    </p>
  );
}
