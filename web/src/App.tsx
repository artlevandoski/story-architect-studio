import { useEffect, useState } from 'react';
import { api, ApiFailure } from './api';
import { StudioProvider, useResource, useStudio } from './data';
import { Avatar } from './avatar';
import { OwnerSignIn, signInStatus, type SignInStatus } from './ownerSignIn';
import { Link, RouterProvider, useRoute } from './router';
import { Dialog, ErrorRetry, Icon, Loading } from './ui';
import { CaptureForm } from './forms';
import type { Item, Project, SessionInfo } from '../../shared/types';
import logoUrl from '../../brand/logo.png';
import iconUrl from '../../brand/icon.png';
import { Dashboard } from './views/Dashboard';
import { ProjectsView } from './views/Projects';
import { ProjectView } from './views/Project';
import { InboxView } from './views/Inbox';
import { TasksView } from './views/Tasks';
import { CalendarPage } from './views/Calendar';
import { CaptureView, MoreView, SettingsView } from './views/Misc';
import { AiView, useAiVisible } from './views/Ai';
import { SearchBox, SearchView } from './views/Search';
import { ReminderTray } from './reminders';
import { TrashView } from './trash';
import { ConnectAi } from './aiConnections';
import { footerText } from './health';
import { DeviceChoice, SyncEngine, SyncStatus } from './sync';

export function App() {
  return (
    <RouterProvider>
      <Boot />
    </RouterProvider>
  );
}

function Boot() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const [owner, setOwner] = useState<SignInStatus | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    setError(null);
    setOwner(null);
    api.session().then(setSession, async (e: ApiFailure) => {
      // The self-hosted edition has its own sign-in page.
      if (e.status === 401) setOwner(await signInStatus());
      setError(e);
    });
  }, [n]);
  if (error && owner) {
    return (
      <main className="boot">
        <img src={logoUrl} alt="Story Architect Studio" className="boot-logo" />
        <OwnerSignIn status={owner} onDone={() => setN((x) => x + 1)} />
      </main>
    );
  }
  if (error) {
    return (
      <main className="boot">
        <img src={logoUrl} alt="Story Architect Studio" className="boot-logo" />
        <ErrorRetry error={error} onRetry={() => setN((x) => x + 1)} what="your studio" />
        {error.status === 401 && location.hostname === '127.0.0.1' && <p className="muted small">Local development: run <code>npm run setup</code> to enable the local test identity, then restart <code>npm run dev</code>.</p>}
        {error.status === 401 && location.hostname !== '127.0.0.1' && <button type="button" className="btn primary" onClick={() => location.reload()}>Sign in again</button>}
        {error.status === 0 && <p className="muted small">This device has no saved copy of the studio yet. Saved copies are kept only on devices marked as your own.</p>}
      </main>
    );
  }
  if (!session) return <main className="boot"><img src={logoUrl} alt="Story Architect Studio" className="boot-logo" /><Loading label="Opening your studio…" /></main>;
  return (
    <StudioProvider session={session} refreshSession={() => api.session().then(setSession)} key={session.user.id}>
      <Shell />
    </StudioProvider>
  );
}

const NAV = [
  { to: '/', label: 'Dashboard', icon: 'home' },
  { to: '/projects', label: 'Projects', icon: 'projects' },
  { to: '/tasks', label: 'Tasks', icon: 'tasks' },
  { to: '/inbox', label: 'Inbox', icon: 'inbox' },
  { to: '/calendar', label: 'Calendar', icon: 'calendar' },
  { to: '/ai', label: 'AI Workspace', icon: 'ai' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
  { to: '/trash', label: 'Trash', icon: 'trash' },
];
const PHONE_NAV = [
  { to: '/', label: 'Today', icon: 'home' },
  { to: '/projects', label: 'Projects', icon: 'projects' },
  { to: '/capture', label: 'Capture', icon: 'capture' },
  { to: '/calendar', label: 'Calendar', icon: 'calendar' },
  { to: '/more', label: 'More', icon: 'more' },
];

const isPhone = () => matchMedia('(max-width: 760px)').matches;

function Shell() {
  const { path, navigate } = useRoute();
  const { session } = useStudio();
  const projects = useResource<Project[]>('/projects');
  const inbox = useResource<Item[]>('/inbox');
  const [captureOpen, setCaptureOpen] = useState(false);
  const aiVisible = useAiVisible();

  // Phone starts on Capture; desktop starts on the Dashboard.
  useEffect(() => {
    if (path === '/' && isPhone() && !sessionStorage.getItem('sas.started')) navigate('/capture', { replace: true });
    sessionStorage.setItem('sas.started', '1');
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Capture from any screen: press "n" when not typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && !t.isContentEditable && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        setCaptureOpen(true);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const section = path === '/' ? '/' : '/' + path.split('/')[1];
  const inboxCount = inbox.data?.length ?? 0;
  const projectList = projects.data ?? [];

  let view;
  const pm = /^\/projects\/([^/]+)$/.exec(path);
  if (path === '/') view = <Dashboard />;
  else if (path === '/projects') view = <ProjectsView />;
  else if (pm) view = <ProjectView id={pm[1]!} />;
  else if (path === '/inbox') view = <InboxView />;
  else if (path === '/tasks') view = <TasksView />;
  else if (path === '/calendar') view = <CalendarPage />;
  else if (path === '/capture') view = <CaptureView />;
  else if (path === '/more') view = <MoreView inboxCount={inboxCount} />;
  else if (path === '/settings') view = <SettingsView />;
  else if (path === '/ai') view = <AiView />;
  else if (path === '/search') view = <SearchView />;
  else if (path === '/trash') view = <TrashView />;
  else if (path === '/connect-ai') view = <ConnectAi />;
  else view = <div className="state"><h1>Page not found</h1><Link to="/" className="btn">Go to Dashboard</Link></div>;

  return (
    <div className="shell">
      <a href="#main" className="skip">Skip to content</a>
      <aside className="sidebar" aria-label="Main">
        <Link to="/" className="brand" aria-label="Story Architect Studio, Dashboard">
          <img src={logoUrl} alt="" width={190} height={107} />
        </Link>
        <nav>
          <ul>
            {NAV.filter((n) => aiVisible || n.to !== '/ai').map((n) => (
              <li key={n.to}>
                <Link to={n.to} className={'nav-link' + (section === n.to ? ' active' : '')} aria-current={section === n.to ? 'page' : undefined}>
                  <Icon name={n.icon} /> <span>{n.label}</span>
                  {n.to === '/inbox' && inboxCount > 0 && <span className="count" aria-label={`${inboxCount} unfiled`}>{inboxCount}</span>}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="who">
          <Avatar />
          <span>{session.user.displayName}<small className="muted">{session.identity === 'access' ? session.user.email : session.identity === 'owner' ? 'Owner' : 'Local test identity'}</small></span>
        </div>
      </aside>

      <div className="content">
        <header className="topbar">
          <Link to="/" className="phone-brand" aria-label="Story Architect Studio, Today"><img src={iconUrl} alt="" width={36} height={36} /></Link>
          {path !== '/capture' && path !== '/inbox' && <div className="top-capture"><CaptureForm projects={projectList} compact /></div>}
          {path !== '/search' && <SearchBox />}
          <SyncStatus />
        </header>
        <main id="main" tabIndex={-1}><DeviceChoice />{view}</main>
        {footerText(session) && <footer className="footer">{footerText(session)}</footer>}
      </div>
      <ReminderTray />
      <SyncEngine />

      <nav className="bottombar" aria-label="Main">
        {PHONE_NAV.map((n) => {
          const active = section === n.to || (n.to === '/more' && ['/more', '/inbox', '/tasks', '/settings', '/ai', '/search', '/trash'].includes(section));
          return (
            <Link key={n.to} to={n.to} className={'tab' + (active ? ' active' : '') + (n.to === '/capture' ? ' capture-tab' : '')} aria-current={active ? 'page' : undefined}>
              <Icon name={n.icon} size={22} /><span>{n.label}</span>
            </Link>
          );
        })}
      </nav>

      <Dialog open={captureOpen} title="Capture an idea" onClose={() => setCaptureOpen(false)}>
        <CaptureForm projects={projectList} autoFocus onSaved={() => setCaptureOpen(false)} />
      </Dialog>
    </div>
  );
}
