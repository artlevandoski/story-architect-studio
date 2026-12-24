// AIs at work through a connection, and their notes waiting for review.
import { useResource, useStudio, useWrite } from './data';
import { copyText } from './device';
import { formatMinutes, useElapsed } from './forms';
import { IncomingNote } from './noteForm';
import { Dialog, Icon, SaveError } from './ui';
import { useAiAccess } from './aiConnections';
import type { AiSession, Project } from '../../shared/types';

export function useAiSessions(projectId?: string): AiSession[] {
  const list = useResource<AiSession[]>('/ai-sessions').data ?? [];
  return projectId ? list.filter((s) => s.projectId === projectId) : list;
}

export function AiSessions({ sessions, onReview, named = false }: { sessions: AiSession[]; onReview: (s: AiSession) => void; named?: boolean }) {
  if (!sessions.length) return null;
  return (
    <section className="ai-sessions" aria-label="AI sessions">
      <ul>{sessions.map((s) => <Row key={s.id} s={s} named={named} onReview={onReview} />)}</ul>
    </section>
  );
}

function Row({ s, named, onReview }: { s: AiSession; named: boolean; onReview: (s: AiSession) => void }) {
  const w = useWrite();
  const { toast } = useStudio();
  const elapsed = useElapsed(s.status === 'open' ? s.startedAt : null);
  const on = named ? ` on ${s.projectName}` : '';
  const hide = async () => { if (await w.run('POST', `/ai-sessions/${s.id}/discard`, {})) toast('Session hidden. A note it still sends will show up here.'); };
  return (
    <li className={s.status === 'waiting' ? 'waiting' : undefined}>
      <Icon name={s.status === 'waiting' ? 'note' : 'ai'} />
      {s.status === 'waiting' ? (
        <>
          <p><strong>{s.aiName} sent a note{named ? ` for ${s.projectName}` : ''}.</strong> <span className="muted small">Nothing changes until you add it.</span></p>
          <button type="button" className="btn small primary" onClick={() => onReview(s)} aria-label={`Review the note from ${s.aiName} for ${s.projectName}`}>Review</button>
        </>
      ) : (
        <>
          <p>{s.aiName} is in a session{on}{elapsed !== null && ` · ${formatMinutes(elapsed)}`}. <span className="muted small">To finish, tell it “End Studio Session”.</span></p>
          <button type="button" className="btn small" disabled={w.pending} onClick={() => void hide()} aria-label={`Hide the session of ${s.aiName}${on}`}>Hide</button>
        </>
      )}
      <SaveError error={w.error} />
    </li>
  );
}

export function ReviewDialog({ session, projects, onClose }: { session: AiSession | null; projects: Project[]; onClose: () => void }) {
  const project = session && projects.find((p) => p.id === session.projectId);
  return (
    <Dialog open={!!project} title={session ? `Note from ${session.aiName}` : ''} wide onClose={onClose}>
      {session && project && <IncomingNote key={session.id} session={session} project={project} onDone={onClose} />}
    </Dialog>
  );
}

/** While the studio's timer runs and no AI has joined: what to say, since the studio cannot start a chat itself. */
export function SayToStart({ project }: { project: Project }) {
  const { data } = useAiAccess();
  const { toast } = useStudio();
  if (!data?.enabled || !data.connections.some((c) => c.canSend && (!c.projects || c.projects.includes(project.id)))) return null;
  const say = `Start Studio Session on ${project.name}`;
  return (
    <p className="ai-say muted small">Working with a connected AI? Tell it: <strong>{say}</strong>{' '}
      <button type="button" className="btn small" onClick={async () => toast(await copyText(say) ? 'Copied. Paste it into the chat.' : 'Could not copy. Type it into the chat.')}>Copy</button>{' '}
      Later in the same chat, “Start Studio Session” is enough.
    </p>
  );
}
