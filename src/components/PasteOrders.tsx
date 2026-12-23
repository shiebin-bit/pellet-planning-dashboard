import {useEffect,useMemo,useState} from 'react';
import {ClipboardPaste} from 'lucide-react';
import {parsePaste,columns} from '../domain/pasteOrders';
import {useWorkspace} from '../lib/workspace';
import {useOrderIndex} from '../lib/orderIndex';
import {readInventory} from '../lib/inventoryApi';
import type {InventorySnapshot} from '../domain/inventoryTypes';
import {DetailDialog} from './DetailDialog';
import './Operations.css';

export function PasteOrders(){
  const {storageMode,mutationLocked,hasConflict}=useWorkspace();
  const [open,setOpen]=useState(false);
  return <><button className="button secondary" disabled={storageMode!=='database'||mutationLocked||hasConflict} onClick={()=>setOpen(true)}><ClipboardPaste size={16}/>Paste orders</button>
    {open&&<PasteDialog close={()=>setOpen(false)}/>}</>;
}

function PasteDialog({close}:{close:()=>void}){
  const {commit,revision,mutationLocked,hasConflict}=useWorkspace();
  const {orders,error,retry}=useOrderIndex(true);
  const [stock,setStock]=useState<InventorySnapshot>();
  const [problem,fail]=useState('');
  const [raw,input]=useState('');
  const [origin,source]=useState<'Manual'|'WhatsApp'>('WhatsApp');
  const [stockUse,reserve]=useState(true);
  const [attempt,reload]=useState(0);
  useEffect(()=>{
    let active=true;
    fail('');
    readInventory().then(s=>{if(active)setStock(s);}).catch(e=>{if(active)fail(e.message);});
    return ()=>{active=false;};
  },[revision,attempt]);
  const ready=stock?.revision===revision&&!!orders&&!problem&&!error;
  const rows=useMemo(()=>ready&&stock&&orders?parsePaste(raw,stock.items,orders,stock.asOfDate,origin,stockUse):[],[raw,orders,stock,origin,stockUse,ready]);
  const invalid=rows.filter(r=>Object.keys(r.errors).length).length;
  const tooMany=rows.length>200;
  const visibleColumns=columns.slice(0,rows.reduce((n,r)=>Math.max(n,r.cells.length),6));
  return <DetailDialog title="Paste orders" subtitle="Copy one Excel row per order, in the column order below. Maximum 200 rows. Existing orders stay unchanged." closeLabel="Close paste" onClose={close}>
    <div className="paste-options">
      <label className="field">Source<select value={origin} onChange={e=>source(e.target.value as typeof origin)}><option>WhatsApp</option><option>Manual</option></select></label>
      <label><input type="checkbox" checked={stockUse} onChange={e=>reserve(e.target.checked)}/> Reserve compatible stock for these orders</label>
    </div>
    <label className="field">Customer · Product · Quantity · Unit · Issue Date
    <small>Optional trailing columns in order — DO, Notes, Medication, FMR / OMED. Leave DO blank to assign a reference.</small>
    <textarea rows={4} aria-label="Excel order rows" autoFocus spellCheck={false} value={raw} onChange={e=>input(e.target.value)} placeholder={'Example Farm\t5220\t300\tBags\t24/12/2027'}/></label>
    <p className="data-note">Use tab-separated cells, Bags or MT and DD/MM/YYYY or YYYY-MM-DD. A date like 23 Dec uses this year. Edit the pasted text to fix highlighted cells.</p>
    {(problem||error)?<p role="alert">{problem||error} <button className="text-link" onClick={()=>{retry();reload(n=>n+1);}}>Retry</button></p>:!ready?<p role="status">Loading stock and current orders…</p>:tooMany?<p className="data-error">Too many rows. Paste 200 or fewer.</p>:!!rows.length&&
    <div className="ops-scroll paste-review"><table className="ops-grid"><thead><tr><th>#</th>{visibleColumns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>
    {rows.map(({cells,errors,item,command},i)=><tr key={i}><th>{i+1}</th>{visibleColumns.map((col,k)=><td key={col} className={errors[k]?'cell-error':''}>
      {cells[k]||(k===5?'Auto':'—')}{errors[k]?<small>{errors[k]}</small>:k===1&&item?<small>{item.description} · {item.materialCode}</small>:k===4&&command.issueDate!==cells[4]?<small>{command.issueDate}</small>:null}
    </td>)}</tr>)}</tbody></table></div>}
    <div className="ops-footer"><strong role="status">{tooMany?'Over limit':invalid?invalid+' rows to fix':rows.length+' ready'}</strong>
      <button className="button secondary" onClick={close}>Cancel</button>
      <button className="button primary" disabled={!ready||tooMany||!rows.length||!!invalid||mutationLocked||hasConflict}
        onClick={async()=>{if(await commit({type:'data.pasteOrders',rows:rows.map(r=>r.command)},'Added '+rows.length+' orders.'))close();}}>Confirm orders</button>
    </div>
  </DetailDialog>;
}
