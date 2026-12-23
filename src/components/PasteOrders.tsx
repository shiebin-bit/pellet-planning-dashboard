import {useEffect,useMemo,useState} from 'react';
import {ClipboardPaste} from 'lucide-react';
import {productLabel} from '../lib/productLabel';
import {parsePaste,pasteCells,columns} from '../domain/pasteOrders';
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

function withCell(row:string[],index:number,value:string){
  const next=[...row];
  while(next.length<=index)next.push('');
  next[index]=value;
  return next;
}

function PasteDialog({close}:{close:()=>void}){
  const {commit,revision,mutationLocked,hasConflict}=useWorkspace();
  const {orders,error,retry}=useOrderIndex(true);
  const [stock,setStock]=useState<InventorySnapshot>();
  const [problem,fail]=useState('');
  const [typing,setTyping]=useState<string>();
  const [grid,setGrid]=useState<string[][]>([]);
  const [pasteWarning,warn]=useState('');
  function pasteBlock(e:React.ClipboardEvent<HTMLInputElement>,i:number,k:number){
    const text=e.clipboardData.getData('text/plain');
    if(!/[\t\n]/.test(text))return;
    e.preventDefault();
    const block=pasteCells(text);
    if(onlyErrors||i+block.length>200||block.some(row=>row.length+k>columns.length)){
      warn(onlyErrors?'Clear Errors only before pasting multiple cells.':'This block extends beyond the table. Check the starting cell, row count and column order.');return;
    }
    const next=grid.slice();
    for(const [offset,row] of block.entries()){
      let target=next[i+offset]??[];
      row.forEach((value,n)=>{target=withCell(target,k+n,value);});
      next[i+offset]=target;
    }
    if(block.some(row=>row.length+k>6))showExtra(true);
    warn('');setGrid(next);
  }
  const [editing,setEditing]=useState<number>();
  const [onlyErrors,filter]=useState(false);
  const [extra,showExtra]=useState(false);
  const [day,setDay]=useState('');
  function replaceGrid(text:string){
    const next=pasteCells(text);
    warn('');setGrid(next);filter(false);showExtra(next.some(row=>row.length>6));
  }
  function update(i:number,k:number,value:string){
    setGrid(grid.map((row,j)=>j===i?withCell(row,k,value):row));
  }
  function focusCell(row:number,k:number){
    requestAnimationFrame(()=>document.getElementById('paste-'+row+'-'+k)?.focus());
  }
  function addRow(){
    filter(false);setGrid([...grid,withCell([],4,day)]);focusCell(grid.length,0);
  }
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
  const rows=useMemo(()=>ready&&stock&&orders?parsePaste(grid,stock.items,orders,stock.asOfDate,origin,stockUse):[],[grid,orders,stock,origin,stockUse,ready]);
  const invalid=rows.filter(r=>Object.keys(r.errors).length).length;
  const tooMany=rows.length>200;
  const optionalErrors=rows.some(r=>Object.keys(r.errors).some(n=>Number(n)>=6));
  const visibleColumns=columns.slice(0,extra||optionalErrors?9:6);
  const shown=rows.map((r,i)=>({...r,i})).filter(r=>!onlyErrors||r.i===editing||Object.keys(r.errors).length);
  const products=useMemo(()=>stock?.items.map(item=><option key={item.itemId} value={item.materialCode}>{productLabel(item)} · {item.unit} · {item.description}</option>),[stock]);
  return <DetailDialog title="Paste orders" subtitle="Copy one Excel row per order, in the column order below. Maximum 200 rows. Existing orders stay unchanged." closeLabel="Close paste" onClose={close}>
    <div className="paste-options">
      <label className="field">Source<select value={origin} onChange={e=>source(e.target.value as typeof origin)}><option>WhatsApp</option><option>Manual</option></select></label>
      <label><input type="checkbox" checked={stockUse} onChange={e=>reserve(e.target.checked)}/> Reserve compatible stock for these orders</label>
    </div>
    <label className="field">Customer · Product · Quantity · Unit · Issue Date
    <small>Optional trailing columns in order — DO, Notes, Medication, FMR / OMED. Leave DO blank to assign a reference.</small>
    <textarea rows={2} aria-label="Excel order rows" autoFocus spellCheck={false} value={typing??grid.map(row=>row.join('\t')).join('\n')} onChange={e=>{setTyping(e.target.value);replaceGrid(e.target.value);}} onBlur={()=>setTyping(undefined)}
      placeholder={'Example Farm\t5220\t300\tBags\t24/12/2027'}/></label>
    <p className="data-note">Paste a tab-separated block above or add rows below. Use Bags or MT and DD/MM/YYYY or YYYY-MM-DD. Select a cell to edit. Tab moves across and Enter moves down.</p>
    <div className="paste-options grid-actions">
      <button className="button secondary" onClick={addRow} disabled={!ready||grid.length>=200}>+ Add row</button>
      <label><input type="checkbox" checked={onlyErrors} onChange={e=>{setEditing(undefined);filter(e.target.checked);}}/> Errors only ({invalid})</label>
      <label><input type="checkbox" checked={extra||optionalErrors} disabled={optionalErrors} onChange={e=>showExtra(e.target.checked)}/> Optional fields</label>
      <label>Issue Date <input type="date" aria-label="Bulk Issue Date" min={stock?.asOfDate} value={day} onChange={e=>setDay(e.target.value)}/></label>
      <button className="button secondary" disabled={!day||day<(stock?.asOfDate??'')||!grid.length||tooMany} onClick={()=>setGrid(grid.map(row=>withCell(row,4,day)))}>Apply to all rows</button>
    </div>
    {pasteWarning&&<p role="alert" className="data-error">{pasteWarning} <button className="text-link" onClick={()=>warn('')}>Dismiss</button></p>}
    <datalist id="paste-products">{products}</datalist>
    <datalist id="paste-units"><option>Bags</option><option>MT</option></datalist>
    {(problem||error)?<p role="alert">{problem||error} <button className="text-link" onClick={()=>{retry();reload(n=>n+1);}}>Retry</button></p>:!ready?<p role="status">Loading stock and current orders…</p>:tooMany?<p className="data-error">Too many rows. Paste 200 or fewer.</p>:!!rows.length&&
    (onlyErrors&&!shown.length?<p>No errors left. Clear Errors only to review all rows.</p>:
    <div className="ops-scroll paste-review"><table className="ops-grid"><thead><tr><th>#</th>{visibleColumns.map(c=><th key={c}>{c}</th>)}<th>Remove</th></tr></thead><tbody>
    {shown.map(({i,cells,errors,item,command},pos)=><tr key={i} onFocus={()=>setEditing(i)}><th>{i+1}</th>{visibleColumns.map((col,k)=><td key={col} className={errors[k]?'cell-error':''}>
      <input aria-label={col+' row '+(i+1)} aria-invalid={!!errors[k]} id={'paste-'+i+'-'+k}
        list={k===1?'paste-products':k===3?'paste-units':undefined}
        placeholder={k===5?'Auto':col} value={grid[i][k]??''} onChange={e=>update(i,k,e.target.value)}
        onPaste={e=>pasteBlock(e,i,k)} onDoubleClick={e=>e.currentTarget.select()}
        onKeyDown={e=>{
          if(e.key!=='Enter'||e.nativeEvent.isComposing)return;
          e.preventDefault();
          const next=shown[pos+(e.shiftKey?-1:1)];
          if(next)focusCell(next.i,k);
          else if(!e.shiftKey&&!onlyErrors&&grid.length<200){addRow();focusCell(grid.length,k);}
        }}/>
      {errors[k]?<small>{errors[k]}</small>:k===1&&item?<small>{item.description} · {item.materialCode}</small>:k===4&&command.issueDate!==cells[4]?<small>{command.issueDate}</small>:null}
    </td>)}<td><button className="text-link" aria-label={'Remove row '+(i+1)} onClick={()=>{setEditing(undefined);setGrid(grid.filter((_,j)=>j!==i));}}>Remove</button></td></tr>)}</tbody></table></div>)}
    <div className="ops-footer"><strong role="status">{tooMany?'Over limit':invalid?invalid+' rows to fix':rows.length+' ready'}</strong>
      <button className="button secondary" onClick={close}>Cancel</button>
      <button className="button primary" disabled={!!pasteWarning||!ready||tooMany||!rows.length||!!invalid||mutationLocked||hasConflict}
        onClick={async()=>{if(await commit({type:'data.pasteOrders',rows:rows.map(r=>r.command)},'Added '+rows.length+' orders.'))close();}}>Confirm orders</button>
    </div>
  </DetailDialog>;
}
