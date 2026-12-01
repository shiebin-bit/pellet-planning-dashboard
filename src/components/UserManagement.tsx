import { useEffect, useState, type FormEvent } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type { AuthUser } from '../domain/auth';
import { authRequest, useAuth } from '../lib/auth';
import { fullDateTime } from '../lib/format';
import { DetailDialog } from './DetailDialog';

export function UserManagement() {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState<AuthUser[]>([]), [loading, setLoading] = useState(true);
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const [editor, setEditor] = useState<AuthUser | 'new' | null>(null), [reset, setReset] = useState<AuthUser | null>(null);
  const refresh = async () => {
    setLoading(true); setError('');
    try { setUsers((await authRequest<{ users: AuthUser[] }>('/api/admin/users')).users); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load users.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);
  return <section className="panel form-panel" aria-label="User management"><div className="users-toolbar"><div><h2>Users & access</h2><p>Create accounts for staff. Viewer accounts can view and export reports; only Admin accounts can change business data.</p></div><button type="button" className="button primary" onClick={() => setEditor('new')}><Plus size={16}/>Add user</button></div>
    <p className="data-note">There is no public registration. New and reset passwords are temporary; the user must change them at the next sign-in. Disabling an account, changing its role or resetting its password ends its existing sessions. Keep at least one active Admin.</p>
    {error && <p className="data-error" role="alert">{error}</p>}{message && <p className="notice" role="status">{message}</p>}
    <button type="button" className="text-link" disabled={loading} onClick={() => void refresh()}><RefreshCw size={14}/>Refresh users</button>
    {loading ? <p role="status">Loading users…</p> : <div className="table-scroll"><table className="user-table"><thead><tr><th>NAME / USERNAME</th><th>ROLE</th><th>STATUS</th><th>LAST SIGN-IN</th><th>ACTIONS</th></tr></thead><tbody>{users.map(user => <tr key={user.id}><td><strong>{user.displayName}</strong><small>{user.username}{user.id === currentUser?.id ? ' · You' : ''}</small></td><td>{user.role === 'admin' ? 'Admin' : 'Viewer'}</td><td>{user.active ? 'Active' : 'Disabled'}{user.mustChangePassword && <small>Password change required</small>}</td><td>{user.lastLoginAt ? fullDateTime(Date.parse(user.lastLoginAt)) : 'Never'}</td><td><div className="user-actions"><button type="button" className="button secondary" onClick={() => setEditor(user)}>Edit access</button>{user.id !== currentUser?.id && <button type="button" className="button secondary" onClick={() => setReset(user)}>Reset password</button>}</div></td></tr>)}</tbody></table></div>}
    {editor && <UserEditor user={editor === 'new' ? null : editor} onClose={() => setEditor(null)} onSaved={async () => { setEditor(null); setMessage(editor === 'new' ? 'Account created. Share the temporary password privately with the user.' : 'Account access updated.'); await refresh(); }}/>}
    {reset && <PasswordReset user={reset} onClose={() => setReset(null)} onSaved={async () => { setReset(null); setMessage('Temporary password set. Share it privately with the user. Existing sessions were signed out.'); await refresh(); }}/>}
  </section>;
}
function UserEditor({ user, onClose, onSaved }: { user: AuthUser | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const { user: currentUser, refreshSession } = useAuth();
  const [username, setUsername] = useState(user?.username ?? ''), [name, setName] = useState(user?.displayName ?? '');
  const [role, setRole] = useState<'admin' | 'viewer'>(user?.role ?? 'viewer'), [active, setActive] = useState(user?.active ?? true);
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      if (user) await authRequest('/api/admin/users/' + encodeURIComponent(user.id), { displayName: name, role, active }, 'PATCH');
      else await authRequest('/api/admin/users', { username, displayName: name, role, password });
      setPassword(''); await onSaved();
      if (user?.id === currentUser?.id) await refreshSession();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save user.'); }
    finally { setBusy(false); }
  };
  return <DetailDialog title={user ? 'Edit access' : 'Add user'} subtitle={user?.username || 'Create a staff account'} closeLabel="Close user editor" onClose={() => { if (!busy) onClose(); }}><form className="user-edit-form" onSubmit={submit}><fieldset className="auth-fields" disabled={busy}>
    <label className="field">Username<input required disabled={!!user} autoComplete="off" minLength={3} maxLength={64} value={username} onChange={e => setUsername(e.target.value)}/></label>
    <label className="field">Display name<input required maxLength={100} value={name} onChange={e => setName(e.target.value)}/></label>
    <label className="field">Role<select value={role} onChange={e => setRole(e.target.value as 'admin' | 'viewer')}><option value="viewer">Viewer — view and export</option><option value="admin">Admin — full access</option></select></label>
    {user ? <label className="field">Account status<select value={active ? 'active' : 'disabled'} onChange={e => setActive(e.target.value === 'active')}><option value="active">Active</option><option value="disabled">Disabled</option></select></label> : <label className="field wide">Temporary password<input type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}/><small>12–128 characters. The user must change this at first sign-in.</small></label>}
    {user?.id === currentUser?.id && <p className="field-help wide">Changing your role or disabling your account will sign you out. The last active Admin cannot be removed.</p>}
    {error && <p className="data-error wide" role="alert">{error}</p>}<div className="user-actions wide"><button className="button secondary" type="button" onClick={onClose}>Cancel</button><button className="button primary" type="submit">{busy ? 'Saving…' : user ? 'Save access' : 'Create account'}</button></div>
  </fieldset></form></DetailDialog>;
}
function PasswordReset({ user, onClose, onSaved }: { user: AuthUser; onClose: () => void; onSaved: () => Promise<void> }) {
  const [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <DetailDialog title="Reset password" subtitle={`${user.displayName} · ${user.username}`} closeLabel="Close password reset" onClose={() => { if (!busy) onClose(); }}><p>This signs out the user's existing sessions. They must change the temporary password before opening business pages.</p><form onSubmit={async event => { event.preventDefault(); setBusy(true); setError(''); try { await authRequest('/api/admin/users/' + encodeURIComponent(user.id) + '/reset-password', { password }); setPassword(''); await onSaved(); } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not reset password.'); } finally { setBusy(false); } }}><fieldset className="auth-fields" disabled={busy}><label className="field">New temporary password<input type="password" required minLength={12} maxLength={128} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}/></label>{error && <p className="data-error" role="alert">{error}</p>}<div className="user-actions"><button className="button secondary" type="button" onClick={onClose}>Cancel</button><button className="button primary" type="submit">{busy ? 'Saving…' : 'Reset password'}</button></div></fieldset></form></DetailDialog>;
}
