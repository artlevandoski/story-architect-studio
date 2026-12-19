// Sign-in screens and the password form of the self-hosted edition. The
// Cloudflare edition signs in through Access and never shows these.
import { useEffect, useState, type FormEvent } from 'react';
import { useStudio } from './data';

export interface SignInStatus { signIn: 'owner'; setup: boolean; setupOpen: boolean; minPassword: number }

/** How this studio signs in; null when it is not the self-hosted edition. */
export async function signInStatus(): Promise<SignInStatus | null> {
  try {
    const res = await fetch('/api/auth/status', { redirect: 'manual', cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<SignInStatus>;
    return body.signIn === 'owner' ? (body as SignInStatus) : null;
  } catch {
    return null;
  }
}

async function post(action: string, body: unknown): Promise<string | null> {
  try {
    const res = await fetch(`/api/auth/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok) return null;
    const data = await res.json().catch(() => null);
    return data?.error?.message ?? 'That did not work. Try again.';
  } catch {
    return 'Could not reach the studio. Check the connection and try again.';
  }
}
export const ownerSignOut = () => post('sign-out', {});

/** Shown in place of the studio until the owner is signed in. */
export function OwnerSignIn({ status, onDone }: { status: SignInStatus; onDone: () => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const setup = status.setup;
  useEffect(() => { document.title = setup ? 'Set up | Story Architect Studio' : 'Sign in | Story Architect Studio'; return () => { document.title = 'Story Architect Studio'; }; }, [setup]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (setup && password.length < status.minPassword) { setProblem(`Use a password of at least ${status.minPassword} characters.`); return; }
    if (setup && password !== again) { setProblem('The two passwords are not the same.'); return; }
    setBusy(true);
    setProblem('');
    const failed = await post(setup ? 'setup' : 'sign-in', setup ? { name, password } : { password });
    setBusy(false);
    if (failed) { setProblem(failed); return; }
    onDone();
  };

  if (setup && !status.setupOpen) {
    return (
      <section className="card stack sign-in">
        <h1>Setup has closed</h1>
        <p>For safety, the first password can be chosen only within an hour of the studio starting. Restart the container, then reload this page.</p>
        <button type="button" className="btn primary" onClick={() => location.reload()}>Reload</button>
      </section>
    );
  }
  return (
    <form className="card stack sign-in" onSubmit={submit}>
      <h1>{setup ? 'Set up your studio' : 'Sign in'}</h1>
      {setup && <p className="muted">This studio has one owner: you. Choose a password and keep it in your password manager.</p>}
      {setup && (
        <label className="field">Your name
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" autoFocus />
        </label>
      )}
      {/* Password managers need a user name to save the password under. */}
      {!setup && <input type="text" name="username" value="owner" autoComplete="username" readOnly hidden />}
      <label className="field">Password
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required maxLength={200}
          autoComplete={setup ? 'new-password' : 'current-password'} autoFocus={!setup} aria-describedby={setup ? 'password-help' : undefined} />
        {setup && <span id="password-help" className="muted small">At least {status.minPassword} characters.</span>}
      </label>
      {setup && (
        <label className="field">Password again
          <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} required maxLength={200} autoComplete="new-password" />
        </label>
      )}
      {problem && <p className="save-error" role="alert">{problem}</p>}
      <button className="btn primary" disabled={busy}>{busy ? 'One moment…' : setup ? 'Create my studio' : 'Sign in'}</button>
      {!setup && (
        <details className="small">
          <summary>Forgot your password?</summary>
          <p className="muted">Run <code>node server.js reset-password</code> in the studio's container console, then reload this page and choose a new one. Your work is kept.</p>
        </details>
      )}
    </form>
  );
}

/** Settings → Account on the self-hosted edition. */
export function OwnerAccount() {
  const { session, toast } = useStudio();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) { setProblem('The two new passwords are not the same.'); return; }
    setBusy(true);
    setProblem('');
    const failed = await post('password', { current, next });
    setBusy(false);
    if (failed) { setProblem(failed); return; }
    setCurrent(''); setNext(''); setAgain('');
    setOpen(false);
    toast('Password changed. Other devices are signed out.');
  };
  return (
    <section className="card stack">
      <h2>Account</h2>
      <p>Signed in as <strong>{session.user.displayName}</strong>, the owner of this studio.</p>
      {!open ? <div><button type="button" className="btn" onClick={() => setOpen(true)}>Change password</button></div> : (
        <form className="stack" onSubmit={submit}>
          <input type="text" name="username" value="owner" autoComplete="username" readOnly hidden />
          <label className="field">Current password<input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required maxLength={200} autoComplete="current-password" autoFocus /></label>
          <label className="field">New password<input type="password" value={next} onChange={(e) => setNext(e.target.value)} required maxLength={200} autoComplete="new-password" /></label>
          <label className="field">New password again<input type="password" value={again} onChange={(e) => setAgain(e.target.value)} required maxLength={200} autoComplete="new-password" /></label>
          <p className="muted small">At least 12 characters. Every other device will need to sign in again.</p>
          {problem && <p className="save-error" role="alert">{problem}</p>}
          <div className="row tight wrap">
            <button className="btn primary" disabled={busy}>{busy ? 'One moment…' : 'Change password'}</button>
            <button type="button" className="btn" onClick={() => { setOpen(false); setProblem(''); }}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
