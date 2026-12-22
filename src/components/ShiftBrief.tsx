import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import {DetailDialog} from './DetailDialog';
import {useWorkspace} from '../lib/workspace';
import {readInventory,readInventoryOrders,readProductionSummary} from '../lib/inventoryApi';
import {shiftBrief} from '../lib/shiftBrief';
import './ShiftBrief.css';

export function ShiftBrief({date,close}:{date:string; close:()=>void}) {
  const {state,revision,refresh,storageWarning}=useWorkspace();
  const [result,setResult]=useState<{revision:number;short:string;full:string}>();
  const [notes,setNotes]=useState('');
  const [full,setFull]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let live=true;
    setResult(undefined);setMessage('');setError('');
    Promise.all([readInventory(),readInventoryOrders(),readProductionSummary(date)]).then(([stock,orders,actual])=>{
      if(!live)return;
      if([stock,orders,actual].some(x=>x.revision!==revision)||revision==null)throw new Error('Workspace changed. Refresh the summary.');
      const now=Date.now();
      setResult({revision,short:shiftBrief(state,stock,orders,actual,now),full:shiftBrief(state,stock,orders,actual,now,true)});
    }).catch(err=>{if(live)setError(err.message);});
    return ()=>{live=false;};
  },[date,attempt,revision,state]);
  const text=result?(full?result.full:result.short)+(notes.trim()?'\n\nShift notes\n'+notes.trim():''):'';
  const ready=!!result&&result.revision===revision&&!storageWarning;
  const copy=async()=>{
    try { await navigator.clipboard.writeText(text);setMessage('Copied. Paste into WhatsApp after checking the recipient.'); }
    catch { setMessage('Clipboard access unavailable. Select the preview text and copy it manually.'); }
  };
  return <DetailDialog title="Handover summary" subtitle="Check the figures and add notes before sharing. Live PMs, stock and remaining orders reflect current data." closeLabel="Close handover summary" onClose={close}>
    <div className="shift-brief">
      <div className="brief-actions">
        <button className="button secondary" onClick={()=>{void refresh().then(()=>setAttempt(n=>n+1));}}>Refresh summary</button>
        <button className="button secondary" disabled={!ready} onClick={()=>window.print()}>Print / save as PDF</button>
        <button className="button primary" disabled={!ready} onClick={()=>void copy()}>Copy for WhatsApp</button>
      </div>
      {error?<p role="alert">{error}</p>:!result?<p role="status">Checking production, orders and stock…</p>:<>
        {result.full!==result.short&&<label className="checkbox-label"><input type="checkbox" checked={full} onChange={e=>{setFull(e.target.checked);setMessage('');}}/>Include all rows (summary shows the first six per section)</label>}
        <div className="brief-preview" tabIndex={0}>{(full?result.full:result.short).split('\n\n').map((part,index)=>{
          const [heading,...rows]=part.split('\n');
          return <div key={index}><strong>{heading}</strong>{rows.map((row,i)=><div key={i}>{row}</div>)}</div>;
        })}</div>
      </>}
      <label className="field">Additional notes for this copy<textarea rows={3} value={notes} onChange={e=>{setNotes(e.target.value);setMessage('');}}/></label>
      <small>Notes in this preview are temporary. Use Add handover note for a saved follow-up.</small>
      {message&&<p role="status">{message}</p>}
    </div>
    {ready&&createPortal(<div className="brief-print">{text}</div>,document.body)}
  </DetailDialog>;
}
