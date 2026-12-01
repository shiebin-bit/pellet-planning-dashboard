import { useState, type FormEvent, type ReactNode } from 'react';
import { LockKeyhole, LogOut, UserRound } from 'lucide-react';
import logo from '../assets/ffm-logo.jpg';
import { useAuth } from '../lib/auth';
import { DetailDialog } from './DetailDialog';
import './Auth.css';

export function AuthGate({ children }: { children: ReactNode }) {
  const auth = useAuth();
  if (auth.phase === 'loading') return <AuthShell title="Opening Millplan"><p role="status">Checking your session…</p></AuthShell>;
  if (auth.phase === 'unavailable') return <AuthShell title="Connection needed"><p>Open Millplan and wait for its local services to start, then try again.</p><button className="button primary" onClick={() => void auth.refreshSession()}>Retry connection</button></AuthShell>;
  if (!auth.user) {
    if (auth.setupRequired && !auth.setupToken) return <AuthShell title="Administrator setup needed"><p>Open Millplan on the host computer to create the first administrator. Ask your administrator for an account after setup.</p><button className="button secondary" onClick={() => void auth.refreshSession()}>Check again</button></AuthShell>;
    return <SignIn firstRun={auth.setupRequired}/>;
  }
  if (auth.user.mustChangePassword) return <AuthShell title="Choose your password"><p>Your administrator assigned a temporary password. Set your own password before opening the dashboard.</p><PasswordForm/><LogoutButton/></AuthShell>;
  return <div key={`${auth.user.id}:${auth.user.role}`}>{children}</div>;
}
function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return <main className="auth-screen"><section className="auth-card"><div className="auth-brand"><img src={logo} alt="FFM"/><span>millplan</span></div><h1>{title}</h1>{children}</section></main>;
}
function SignIn({ firstRun }: { firstRun: boolean }) {
  const { login, setup } = useAuth();
  const [username, setUsername] = useState(''), [password, setPassword] = useState(''), [name, setName] = useState('');
  const [confirm, setConfirm] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    if (firstRun && password !== confirm) { setError('The passwords do not match.'); return; }
    setBusy(true);
    try { if (firstRun) await setup(username, name, password); else await login(username, password); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Sign-in failed.'); }
    finally { setBusy(false); }
  }
  return <AuthShell title={firstRun ? 'Create the first administrator' : 'Sign in'}><p>{firstRun ? 'This setup is available from the host application only. Your existing production data stays in place.' : 'Use the account created by your administrator.'}</p><form onSubmit={submit}><fieldset disabled={busy} className="auth-fields">
    <label className="field">Username<input required autoFocus autoComplete="username" maxLength={64} value={username} onChange={e => setUsername(e.target.value)}/></label>
    {firstRun && <label className="field">Display name<input required autoComplete="name" maxLength={100} value={name} onChange={e => setName(e.target.value)}/></label>}
    <label className="field">Password<input type="password" required minLength={firstRun ? 12 : undefined} maxLength={128} autoComplete={firstRun ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)}/></label>
    {firstRun && <><label className="field">Confirm password<input type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)}/></label><p className="field-help">Use 12–128 characters. No default password is supplied.</p></>}
    {error && <p className="data-error" role="alert">{error}</p>}<button className="button primary" type="submit"><LockKeyhole size={16}/>{busy ? 'Please wait…' : firstRun ? 'Create administrator' : 'Sign in'}</button>
  </fieldset></form>{!firstRun && <p className="auth-note">Need an account or a password reset? Contact your administrator.</p>}</AuthShell>;
}
function PasswordForm({ onSaved }: { onSaved?: () => void }) {
  const { changePassword } = useAuth();
  const [current, setCurrent] = useState(''), [password, setPassword] = useState(''), [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <form onSubmit={async event => { event.preventDefault(); setError(''); if (password !== confirm) { setError('The passwords do not match.'); return; } setBusy(true); try { await changePassword(current, password); setCurrent(''); setPassword(''); setConfirm(''); onSaved?.(); } catch (reason) { setError(reason instanceof Error ? reason.message : 'Password could not be changed.'); } finally { setBusy(false); } }}><fieldset className="auth-fields" disabled={busy}>
    <label className="field">Current password<input type="password" required maxLength={128} autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)}/></label>
    <label className="field">New password<input type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}/></label>
    <label className="field">Confirm new password<input type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)}/></label>
    <p className="field-help">Use 12–128 characters. You will need to sign in again. All existing sessions will be signed out.</p>{error && <p className="data-error" role="alert">{error}</p>}
    <button className="button primary" type="submit">{busy ? 'Saving…' : 'Change password'}</button>
  </fieldset></form>;
}
function LogoutButton() {
  const { logout } = useAuth(); const [error, setError] = useState('');
  return <><button className="button secondary" onClick={() => { setError(''); void logout().catch(() => setError('Could not sign out. Check the connection and retry.')); }}><LogOut size={15}/>Sign out</button>{error && <p role="alert" className="data-error">{error}</p>}</>;
}
export function AccountControl() {
  const { user } = useAuth(); const [open, setOpen] = useState(false), [saved, setSaved] = useState(false);
  if (!user) return null;
  return <><button className="button secondary account-control" onClick={() => { setOpen(true); setSaved(false); }} aria-label="My account"><UserRound size={16}/><span>{user.displayName || user.username}</span><small>{user.role === 'admin' ? 'Admin' : 'Viewer · view only'}</small></button>
    {open && <DetailDialog title="My account" subtitle={`${user.username} · ${user.role === 'admin' ? 'Admin' : 'Viewer'}`} closeLabel="Close my account" onClose={() => setOpen(false)}><div className="account-details"><h3>Change password</h3>{saved && <p role="status" className="notice">Password changed.</p>}<PasswordForm onSaved={() => setSaved(true)}/><hr/><LogoutButton/></div></DetailDialog>}
  </>;
}
