import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, X } from 'lucide-react';
import { useWorkspace } from '../lib/workspace';
import { confirmLeave, useLeaveGuard } from '../lib/leaveGuard';
import { useModal } from './useModal';
import './ProductionEditor.css';

export function ClearBusinessDataPanel() {
  const {canEdit,storageMode,mutationLocked,hasConflict}=useWorkspace();
  const [open,setOpen]=useState(false);
  if(!canEdit||storageMode!=='database')return null;
  return <section className="reset-area clear-business-area">
    <h4>Delete existing business data</h4>
    <p>Start with an empty plan, orders and stock ledger. Products, stock policies, production rules and user accounts are kept. A recovery copy is retained.</p>
    <button type="button" className="text-link danger-text" disabled={mutationLocked||hasConflict} onClick={()=>setOpen(true)}><Trash2 size={15}/>Delete existing data</button>
    {open&&createPortal(<ClearBusinessDataDialog onClose={()=>setOpen(false)}/>,document.body)}
  </section>;
}

function ClearBusinessDataDialog({onClose}:{onClose:()=>void}) {
  const {commit,mutationLocked,hasConflict,resolveConflict,confirmedRetry,toast,storageWarning,refresh}=useWorkspace();
  const [reason,setReason]=useState('');
  const [confirmation,setConfirmation]=useState('');
  const [acknowledged,setAcknowledged]=useState(false);
  const [failed,setFailed]=useState(false);
  const retryAtMount=useRef(confirmedRetry?.nonce??0);
  const dirty=!!reason||!!confirmation||acknowledged;
  useLeaveGuard('clear-business-data',dirty,'Your delete-data confirmation has not been submitted.');
  const close=()=>{if(!mutationLocked&&confirmLeave('clear-business-data'))onClose();};
  const modal=useModal(close,true);
  useEffect(()=>{if(confirmedRetry&&confirmedRetry.nonce>retryAtMount.current&&confirmedRetry.type==='workspace.clearBusinessData')onClose();},[confirmedRetry?.nonce]);
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    if(mutationLocked||hasConflict||!acknowledged||confirmation!=='DELETE'||!reason.trim())return;
    setFailed(false);
    if(await commit({type:'workspace.clearBusinessData',reason:reason.trim(),confirmation:'DELETE'},'Business data deleted. Configuration and user accounts retained.'))onClose();
    else setFailed(true);
  }
  return <div className="editor-layer"><button type="button" className="editor-scrim" aria-label="Close delete-data confirmation" disabled={mutationLocked} onClick={close}/>
    <section className="production-editor business-clear-dialog" ref={modal} role="dialog" aria-modal="true" aria-labelledby="business-clear-title" tabIndex={-1}>
      <header className="editor-header"><div><h2 id="business-clear-title">Delete existing business data?</h2><p>This empties the shared PostgreSQL workspace for everyone.</p></div><button type="button" className="icon-button" disabled={mutationLocked} onClick={close} aria-label="Close delete-data confirmation"><X size={20}/></button></header>
      <form onSubmit={submit}>
        <div className="editor-body">
          <p><strong>Deleted:</strong> production plans and actual records, imported orders and import history, stock balances and movements, reservations, collections, daily stock reports and handover notes.</p>
          <p><strong>Kept:</strong> product catalog, stock product definitions, safety-stock and extra-output policies, production settings, working calendar and user accounts.</p>
          <p>A full pre-deletion recovery copy is saved. Download a separate backup first if you need a permanent copy. This action does not load sample data. Import a new stock baseline before generating another plan.</p>
          {hasConflict&&<p className="notice warning" role="alert">The workspace changed. Review the latest records before confirming deletion again. <button type="button" className="text-link" disabled={mutationLocked} onClick={()=>{resolveConflict();setAcknowledged(false);setConfirmation('');}}>Review latest workspace</button></p>}
          {storageWarning&&<p className="notice warning" role="alert">{storageWarning} <button type="button" className="text-link" disabled={mutationLocked&&!storageWarning} onClick={()=>void refresh()}>Retry connection</button></p>}
          <label className="field">Reason for deleting data<textarea required maxLength={1000} rows={2} value={reason} disabled={mutationLocked||hasConflict} onChange={event=>setReason(event.target.value)}/></label>
          <label className="field">Type DELETE to confirm<input autoComplete="off" spellCheck={false} value={confirmation} disabled={mutationLocked||hasConflict} onChange={event=>setConfirmation(event.target.value)}/></label>
          <label className="checkbox-label"><input type="checkbox" checked={acknowledged} disabled={mutationLocked||hasConflict} onChange={event=>setAcknowledged(event.target.checked)}/>I understand this deletes the shared business records listed above.</label>
          {failed&&toast?.error&&<p role="alert" className="data-error">{toast.message}</p>}
        </div>
        <footer className="editor-footer"><button type="button" className="button secondary" disabled={mutationLocked} onClick={close}>Keep existing data</button><button type="submit" className="button danger" disabled={mutationLocked||hasConflict||!acknowledged||confirmation!=='DELETE'||!reason.trim()}>{mutationLocked?'Deleting…':'Delete business data'}</button></footer>
      </form>
    </section>
  </div>;
}
