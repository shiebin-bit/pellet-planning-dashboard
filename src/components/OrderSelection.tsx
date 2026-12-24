import {useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {InventoryOrderProgress as Row} from '../domain/inventoryTypes';
import type {ImpactOptions} from '../domain/dailyImport';
import {getRate} from '../domain/engine';
import {LINE_IDS} from '../domain/types';
import {dataRequest} from '../lib/dataApi';
import {durationLabel,quantityLabel} from '../lib/format';
import {useWorkspace} from '../lib/workspace';
import {OrderBatchImpact} from './OrderBatchImpact';
import {DetailDialog} from './DetailDialog';
import {InventoryDraftDialog} from './InventoryDraftDialog';

function active(row:Row){
  return row.planningControl==='active'&&row.historicalStatus!=='out'&&row.delivered<row.ordered;
}

export function useOrderSelection(rows:Row[],pageIds:string[],query:string,enabled:boolean,loading:boolean){
  const {revision,notify,mutationLocked,hasConflict,canEdit}=useWorkspace();
  const [ids,setIds]=useState(new Set<string>());
  const [busy,setBusy]=useState(false);
  const generation=useRef(0);
  const byId=useMemo(()=>new Map(rows.filter(active).map(row=>[row.sourceOrderId,row])),[rows]);
  useEffect(()=>{
    setIds(new Set());setBusy(false);
    return ()=>{generation.current++;};
  },[query,revision,enabled]);
  if(!enabled||!canEdit)return {};
  const page=pageIds.filter(id=>byId.has(id));
  const disabled=busy||loading||mutationLocked||hasConflict;
  const selected=rows.filter(row=>ids.has(row.sourceOrderId)&&byId.has(row.sourceOrderId));
  function toggle(keys:string[],checked:boolean){
    const next=new Set(ids);
    for(const id of keys){if(checked)next.add(id);else next.delete(id);}
    if(next.size>2000)return notify('Select up to 2,000 orders.',true);
    setIds(next);
  }
  async function all(){
    const token=generation.current;
    setBusy(true);
    try{
      const data=await dataRequest<{revision:number;ids:string[]}>('/api/data/selection?'+query);
      if(token!==generation.current)return;
      if(data.revision!==revision)throw new Error('Orders have changed. Refresh and select again.');
      setIds(new Set(data.ids.filter(id=>byId.has(id))));
    }catch(error){if(token===generation.current)notify(error instanceof Error?error.message:'Selection failed.',true);}
    finally{if(token===generation.current)setBusy(false);}
  }
  return {
    header:<input className="order-check" type="checkbox" aria-label="Select active orders on this page" disabled={disabled||!page.length}
      checked={!!page.length&&page.every(id=>ids.has(id))} ref={input=>{if(input)input.indeterminate=page.some(id=>ids.has(id))&&!page.every(id=>ids.has(id));}}
      onChange={e=>toggle(page,e.target.checked)}/>,
    check:(id:string,label:string)=><input className="order-check" type="checkbox" aria-label={'Select order '+label}
      disabled={disabled||!byId.has(id)} checked={ids.has(id)} onChange={e=>toggle([id],e.target.checked)}/>,
    dock:selected.length>0&&<SelectionDock rows={selected} busy={busy} disabled={disabled} clear={()=>setIds(new Set())} all={all}/>
  };
}

function SelectionDock({rows,busy,disabled,clear,all}:{rows:Row[];busy:boolean;disabled:boolean;clear:()=>void;all:()=>void}){
  const {state,commit,notify}=useWorkspace();
  const [dialog,setDialog]=useState<'verify'|'hold'|'plan'>();
  const [impact,setImpact]=useState<ImpactOptions>({});
  const [reason,setReason]=useState('');
  const close=()=>{setDialog(undefined);setReason('');setImpact({});};
  const eligible=rows.filter(row=>row.planningEligible);
  const bags=eligible.reduce((n,row)=>n+(row.unit==='Bags'?row.netToPlan:0),0);
  const bulk=eligible.reduce((n,row)=>n+(row.unit==='MT'?row.netToPlan:0),0);
  const minutes=eligible.reduce((n,row)=>{
    const mt=row.netToPlan*(row.unit==='MT'?1:(row.bagWeightKg??state.settings.bagWeightKg)/1000);
    const mean=LINE_IDS.reduce((sum,line)=>sum+getRate(state.settings,line,row.materialCode),0)/LINE_IDS.length;
    return n+mt*60/mean;
  },0);
  const ids=rows.map(row=>row.sourceOrderId);
  return <aside className="selection-dock" aria-label="Selected order actions">
    <div><strong aria-live="polite">{rows.length} selected · {eligible.length} to plan</strong>
      <small title="Estimated machine time at the mean PM rate. Excludes changeovers and stops.">{quantityLabel(bags)} Bags + {quantityLabel(bulk)} MT bulk · ~{durationLabel(minutes)} machine time</small></div>
    <button className="text-link" disabled={disabled} onClick={all}>{busy?'Selecting…':'Select all matching active'}</button>
    <button className="text-link" disabled={disabled} onClick={clear}>Clear selection</button>
    <button className="button secondary" disabled={disabled} onClick={()=>setDialog('verify')}>Verify</button>
    <button className="button secondary" disabled={disabled} onClick={()=>setDialog('hold')}>Hold</button>
    <button className="button primary" disabled={disabled||!eligible.length} onClick={()=>{
      if(new Set(eligible.map(row=>row.dueDate)).size>366)return notify('Select up to 366 issue dates.',true);
      setDialog('plan');
    }}>Generate selected</button>
    {dialog==='plan'&&createPortal(<InventoryDraftDialog initialOrders={eligible} onClose={close}/>,document.body)}
    {(dialog==='hold'||dialog==='verify')&&<DetailDialog title={(dialog==='hold'?'Hold ':'Verify ')+rows.length+' orders'} closeLabel="Close selection" onClose={close}
      subtitle={dialog==='hold'?'Stop new planning and keep reserved stock.':'Record the same check for each order. Issue Dates stay unchanged.'}>
      <form className="batch-check" onSubmit={async event=>{
        event.preventDefault();
        if(await commit({type:'data.batchOrderAction',sourceOrderIds:ids,action:dialog,reason,...(dialog==='hold'?impact:{})},'Selected orders updated.')){close();clear();}
      }}>
        <details><summary>Review selected orders ({ids.length})</summary><div className="impact-list">{rows.map(row=><div key={row.sourceOrderId}>{row.doNo} · {row.customer} · {quantityLabel(row.ordered)} {row.unit}</div>)}</div></details>
        {dialog==='hold'&&<OrderBatchImpact ids={ids} value={impact} onChange={setImpact}/>}
        <label className="field">Reason<textarea maxLength={1000} required value={reason} onChange={event=>setReason(event.target.value)}/></label>
        <button className="button primary" disabled={disabled||!reason.trim()}>{dialog==='verify'?'Confirm verification':'Confirm hold'}</button>
      </form>
    </DetailDialog>}
  </aside>;
}
