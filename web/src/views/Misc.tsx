import { OwnerAccount } from '../ownerSignIn';
import { useRef, useState } from 'react';
import { YourData } from '../dataTransfer';
import { Backups } from '../backups';
import { AboutStudio, DataLocation, StudioHealth } from '../health';
import { ProfilePictureSettings } from '../avatar';
import { ReminderSettings } from '../reminders';
import { AiConnections } from '../aiConnections';
import { DeviceSettings } from '../sync';
import { useResource, useStudio } from '../data';
import { Link, useRoute } from '../router';
import { Icon } from '../ui';
import { CaptureForm } from '../forms';
import { getTestUser, setTestUser } from '../api';
import { ArtworkUpload, checkImageFile, prepareImage, uploadErrorText } from '../media';
import { setAiVisible, useAiVisible } from './Ai';
import { PrototypeImport } from './Import';
import type { Project } from '../../../shared/types';

/** Phone-first capture screen (/capture). */
export function CaptureView() {
  const projects = useResource<Project[]>('/projects');
  const { navigate } = useRoute();
  return (
    <div className="page capture-page">
      <h1>Quick capture</h1>
      <CaptureForm projects={projects.data ?? []} autoFocus />
      <PhotoCapture />
      <p className="muted small">Saved ideas without a project go to the <Link to="/inbox">Inbox</Link>. Paste a web link to save it as a link. Use your keyboard’s dictation key to speak an idea.</p>
      <button type="button" className="btn" onClick={() => navigate('/')}>Go to Today</button>
    </div>
  );
}

/** Snap or choose a photo; it is saved as artwork in the Inbox. The camera is only used when you press the button. */
function PhotoCapture() {
  const { ws, invalidate, toast } = useStudio();
  const [state, setState] = useState<{ phase: 'idle' | 'busy' | 'failed'; message?: string }>({ phase: 'idle' });
  const job = useRef<ArtworkUpload | null>(null);
  const send = async (file?: File) => {
    try {
      if (file) {
        const bad = checkImageFile(file);
        if (bad) return setState({ phase: 'failed', message: bad });
        setState({ phase: 'busy' });
        job.current = new ArtworkUpload(ws, await prepareImage(file), {
          art: { projectId: null, title: `Photo ${new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` },
        });
      }
      setState({ phase: 'busy' });
      await job.current!.run();
      job.current = null;
      setState({ phase: 'idle' });
      invalidate();
      toast('Photo saved to Inbox');
    } catch (e) {
      setState({ phase: 'failed', message: uploadErrorText(e) });
    }
  };
  return (
    <div className="photo-capture">
      <label className="btn wide file-btn">
        <Icon name="image" /> {state.phase === 'busy' ? 'Saving photo…' : 'Add a photo'}
        <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={state.phase === 'busy'}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void send(f); }} />
      </label>
      {state.phase === 'failed' && (
        <p className="save-error" role="alert">Photo not saved: {state.message} {job.current && <button type="button" className="btn small" onClick={() => send()}>Retry</button>}</p>
      )}
    </div>
  );
}

export function MoreView({ inboxCount }: { inboxCount: number }) {
  const ai = useAiVisible();
  const links = [
    { to: '/search', label: 'Search', icon: 'search' },
    { to: '/inbox', label: `Idea inbox${inboxCount ? ` (${inboxCount})` : ''}`, icon: 'inbox' },
    { to: '/tasks', label: 'All tasks', icon: 'tasks' },
    ...(ai ? [{ to: '/ai', label: 'AI', icon: 'ai' }] : []),
    { to: '/settings', label: 'Settings', icon: 'settings' },
    { to: '/trash', label: 'Trash', icon: 'trash' },
  ];
  return (
    <div className="page">
      <h1>More</h1>
      <ul className="more-list">
        {links.map((l) => <li key={l.to}><Link to={l.to} className="nav-link"><Icon name={l.icon} /> {l.label}</Link></li>)}
      </ul>
    </div>
  );
}

export function SettingsView() {
  const { session } = useStudio();
  const ai = useAiVisible();
  const current = getTestUser();
  const switchTo = (u: string) => {
    setTestUser(u);
    location.assign('/');
  };
  return (
    <div className="page">
      <h1>Settings</h1>
      {session.identity === 'owner' ? <OwnerAccount /> : session.identity === 'access' ? (
        <section className="card stack">
          <h2>Account</h2>
          <p>Signed in as <strong>{session.user.email}</strong> in <strong>{session.workspaces[0]?.name}</strong>.</p>
          <p className="muted small">Sign-in is handled by Cloudflare Access. This studio is private: only invited email addresses can open it.</p>
        </section>
      ) : (
        <section className="card stack">
          <h2>Local test identity</h2>
          <p>Signed in as <strong>{session.user.displayName}</strong> in <strong>{session.workspaces[0]?.name}</strong>.</p>
          <p className="muted small">This development build uses a local test identity. The server refuses it on any host other than this computer. Hosted builds sign in with Cloudflare Access instead.</p>
          <div className="segmented" role="group" aria-label="Test identity">
            {['tester-a', 'tester-b'].map((u) => (
              <button key={u} type="button" aria-pressed={current === u} onClick={() => switchTo(u)}>
                {u === 'tester-a' ? 'Test Creator A' : 'Test Creator B'}
              </button>
            ))}
          </div>
          <p className="muted small">Each test creator has a separate workspace, which is useful for checking that data stays private.</p>
        </section>
      )}
      <ProfilePictureSettings />
      <StudioHealth />
      <Backups />
      <AiConnections />
      <DeviceSettings />
      <ReminderSettings />
      <section className="card stack">
        <h2>AI features</h2>
        <label className="check">
          <input type="checkbox" checked={ai} onChange={(e) => setAiVisible(e.target.checked)} /> Show the AI page and <strong>Brief an AI</strong> on this device
        </label>
        <p className="muted small">The studio never contacts an AI itself: you copy a brief, or an AI you connected asks for one. Hiding these leaves connections and everything else unchanged.</p>
      </section>
      <YourData />
      <PrototypeImport />
      <DataLocation />
      <AboutStudio />
    </div>
  );
}
