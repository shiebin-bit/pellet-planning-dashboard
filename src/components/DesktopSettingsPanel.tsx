import { useEffect, useState } from 'react';
import { Activity, ArrowDownToLine, CheckCircle2, Download, FolderOpen, HardDrive, Monitor, Power, RefreshCw } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { confirmLeave } from '../lib/leaveGuard';
import type { DesktopBridge, DesktopState } from '../lib/desktop';
import { fullDateTime } from '../lib/format';
import './DesktopSettingsPanel.css';

const statusLabels: Record<DesktopState['update']['status'], string> = {
  idle: 'Ready to check', checking: 'Checking for updates…', current: 'You’re up to date',
  available: 'Update available', downloading: 'Downloading update…', downloaded: 'Ready to install',
  installing: 'Preparing to restart…', error: 'Update needs attention', disabled: 'Updates unavailable in this development copy',
};
const serviceLabels = { running: 'Running', unavailable: 'Unavailable', unknown: 'Status unknown' } as const;

export function DesktopSettingsPanel() {
  const bridge = window.millplanDesktop;
  const { canEdit } = useAuth();
  const [state, setState] = useState<DesktopState | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirm, setConfirm] = useState<'install' | 'quit' | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let active = true, receivedEvent = false;
    const unsubscribe = bridge.onStateChanged(next => { receivedEvent = true; if (active) setState(next); });
    void bridge.getState().then(next => { if (active && !receivedEvent) setState(next); }).catch(() => {
      if (active) setError('Desktop settings could not be loaded. Try again.');
    });
    return () => { active = false; unsubscribe(); };
  }, [bridge]);

  async function run(action: (api: DesktopBridge) => Promise<unknown>, success = '') {
    if (!bridge || pending) return;
    setPending(true); setError(''); setNotice('');
    try {
      await action(bridge);
      setState(await bridge.getState());
      if (success) setNotice(success);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The desktop action could not be completed. Try again.');
    } finally { setPending(false); }
  }
  if (!bridge) return <section className="panel form-panel desktop-unavailable" role="status"><Monitor size={18}/><div><h2>Desktop runtime unavailable</h2><p>Open this page in the installed Millplan application to view local services, updates and diagnostic tools.</p></div></section>;
  const update = state?.update;
  const working = pending || update?.status === 'checking' || update?.status === 'downloading' || update?.status === 'installing';
  const canManage = canEdit && state?.canManage !== false;
  const percent = Math.round(Math.min(100, Math.max(0, update?.percent ?? 0)));
  const confirmation = confirm && <section className="desktop-action-confirm" aria-label={confirm === 'install' ? 'Confirm update installation' : 'Confirm application shutdown'}>
    <strong>{confirm === 'install' ? 'Install the update and restart Millplan?' : 'Stop Millplan on this computer?'}</strong><p>Save your work and let other users know first. The local API and database will shut down.</p>
    <div><button type="button" className="button primary" disabled={working || !canManage} onClick={() => { if (!confirmLeave()) return; const action = confirm; setConfirm(null); void run(api => action === 'install' ? api.installUpdate() : api.quitApp()); }}>{confirm === 'install' ? 'Install and restart now' : 'Quit now'}</button><button type="button" className="button secondary" disabled={working} onClick={() => setConfirm(null)}>Cancel</button></div>
  </section>;

  return <div className="desktop-settings">
    <section className="panel form-panel" aria-labelledby="desktop-updates-title">
      <div className="form-section-heading"><span><Monitor size={18}/></span><div><h2 id="desktop-updates-title">Millplan desktop</h2><p>Updates and preferences for this computer.</p></div></div>
      <div className="desktop-version-row"><div><span className="desktop-eyebrow">Installed version</span><strong>{state ? `Millplan ${state.version}` : 'Loading…'}</strong></div>
        <button type="button" className="button secondary" disabled={!state || working || update?.status === 'disabled'} onClick={() => { setConfirm(null); void run(api => api.checkForUpdates()); }}><RefreshCw size={16}/>Check for updates</button>
      </div>
      <div className="desktop-service-heading"><span className="desktop-eyebrow">Local service status</span><button type="button" className="text-link" disabled={!state || working} onClick={() => void run(api => api.getState())}><RefreshCw size={14}/>Refresh service status</button></div>
      <div className="desktop-service-grid" aria-label="Local service status">
        {(['application', 'backend', 'database'] as const).map(service => {
          const status = state?.services?.[service] ?? 'unknown';
          return <div key={service}><span className={`desktop-status-dot ${status}`} aria-hidden="true"/><span><small>{service === 'application' ? 'Application' : service === 'backend' ? 'Backend API' : 'PostgreSQL'}</small><strong>{serviceLabels[status]}</strong></span></div>;
        })}
      </div>
      <p className="field-help">Service status checked {state?.services?.checkedAt ? fullDateTime(state.services.checkedAt) : 'when the desktop connects'}.</p>
      <div className={`desktop-update-state ${update?.status ?? ''}`} role="status" aria-live="polite">
        <strong>{update?.status === 'current' && <CheckCircle2 size={17}/>} {update ? statusLabels[update.status] : 'Connecting to the desktop application…'}</strong>
        {update?.version && ['available', 'downloading', 'downloaded', 'installing'].includes(update.status) && <p>Version {update.version}</p>}
        {update?.message && <p>{update.message}</p>}
        {update?.status === 'downloading' && <div className="desktop-download-progress"><progress aria-label="Update download progress" max={100} value={percent}/><span>{percent}%</span></div>}
        {update?.notes && <details className="desktop-release-notes"><summary>What’s new</summary><p>{update.notes}</p></details>}
        <p>Last checked: {update?.checkedAt ? fullDateTime(update.checkedAt) : 'Not checked in this session'}</p>
      </div>
      {update?.status === 'available' && <button type="button" className="button primary" disabled={working || !canManage} onClick={() => void run(api => api.downloadUpdate())}><ArrowDownToLine size={16}/>Download update</button>}
      {update?.status === 'downloaded' && <button type="button" className="button primary" disabled={working || !canManage} onClick={() => setConfirm('install')}><RefreshCw size={16}/>Install and restart</button>}
      {confirm === 'install' && confirmation}
      <p className="field-help">Update checks run automatically. Downloads and installation start when you choose. Your saved workspace stays on this computer.</p>
    </section>
    <section className="panel form-panel" aria-labelledby="desktop-tray-title">
      <div className="form-section-heading"><span><Monitor size={18}/></span><div><h2 id="desktop-tray-title">Closing the window</h2><p>Choose whether Millplan keeps running in the background.</p></div></div>
      <label className="desktop-tray-toggle"><input type="checkbox" aria-label="Keep running in the system tray" checked={state?.closeToTray ?? true} disabled={!state || !canManage || working} onChange={event => { const enabled = event.target.checked; void run(api => api.setCloseToTray(enabled), 'Window preference saved on this computer.'); }}/><span><strong>Keep running in the system tray</strong><small>{state?.closeToTray === false ? 'Closing the window stops Millplan and its database. Remote access stops too.' : 'Closing the window hides it. The database and remote access stay available while this computer is on.'}</small></span></label>
      <p className="field-help">Changes save immediately. Open Millplan again from its shortcut or tray icon.</p>
    </section>
    <section className="panel form-panel" aria-labelledby="desktop-tools-title">
      <div className="form-section-heading"><span><HardDrive size={18}/></span><div><h2 id="desktop-tools-title">Local tools</h2><p>Database backup, privacy-safe diagnostics and a full shutdown.</p></div></div>
      <div className="desktop-local-tools">
        <button type="button" className="button secondary" disabled={!state || working || !canManage} onClick={() => void run(api => api.backupDatabase())}><HardDrive size={16}/>Back up database</button>
        <button type="button" className="button secondary" disabled={!state || working || !canManage} onClick={() => void run(api => api.openBackupFolder())}><FolderOpen size={16}/>Open backup folder</button>
        <button type="button" className="button secondary" disabled={!state || working || !canManage} onClick={() => void run(api => api.openLogsFolder())}><FolderOpen size={16}/>Open logs folder</button>
        <button type="button" className="button secondary" disabled={!state || working || !canManage} onClick={() => void run(api => api.createDesktopShortcut(), 'Desktop shortcut is ready.')}><Monitor size={16}/>Create desktop shortcut</button>
        <button type="button" className="button secondary" disabled={!state || working || !canManage} onClick={() => void run(api => api.exportDiagnostics())}><Download size={16}/>Download diagnostic report</button>
      </div>
      <p className="field-help desktop-diagnostic-help"><Activity size={14}/>The report contains version and service states only. It excludes logs, paths, accounts, passwords, database connections and company records.</p>
      <div className="desktop-quit-row"><p>Quit stops the local database and disconnects remote viewers.</p><button type="button" className="button secondary danger-text" disabled={!state || working || !canManage} onClick={() => setConfirm('quit')}><Power size={16}/>Quit Millplan</button></div>
      {confirm === 'quit' && confirmation}
    </section>
    {!canManage && state && <p className="field-help">Sign in as an administrator to manage this computer’s desktop preferences and updates.</p>}
    {error && <div className="notice warning" role="alert">{error}{!state && <button type="button" className="text-link" disabled={pending} onClick={() => void run(api => api.getState())}>Try again</button>}</div>}
    {notice && <p className="desktop-saved-notice" role="status">{notice}</p>}
  </div>;
}
