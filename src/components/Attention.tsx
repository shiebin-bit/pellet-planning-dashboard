import {useEffect,useMemo,useState} from 'react';
import {Bell,ChevronRight} from 'lucide-react';
import type {OperationsSummary} from '../domain/operationsSummary';
import {getScheduledJobs} from '../domain/engine';
import {useWorkspace} from '../lib/workspace';
import {useListPreset} from '../lib/listNavigation';
import {inventoryRequest,readInventory} from '../lib/inventoryApi';
import {readSourceOrders} from '../lib/dataApi';
import {productLabel} from '../lib/productLabel';
import {dateLabel,durationLabel,localDate,quantityLabel} from '../lib/format';
import {DetailDialog} from './DetailDialog';
import {SourceOrderDetails} from '../pages/Data';
import {replenishmentShortage} from '../lib/stockPresentation';
import './Attention.css';

type AlertSummary=Pick<OperationsSummary,'revision'|'asOfDate'|'freshness'>&{counts:{shortThroughToday:number;stockShortages:number;pendingImportReviews:number}};
type Link={name:string;detail:string;go:()=>void};
export function Attention({resetPage}:{resetPage:()=>void}){
  const {revision,state,mutationLocked,hasConflict,openJob,navigate,refresh}=useWorkspace();
  const [open,show]=useState(false);
  const [order,inspect]=useState('');
  const [now,tick]=useState(Date.now);
  const [summary,set]=useState<AlertSummary>();
  const [error,fail]=useState(false);
  const [attempt,reload]=useState(0);
  const preset=useListPreset();
  useEffect(()=>{
    const update=()=>{if(!document.hidden)tick(Date.now());};
    const timer=setInterval(update,60000);
    document.addEventListener('visibilitychange',update);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update);};
  },[]);
  useEffect(()=>{
    let active=true;
    inventoryRequest<AlertSummary>('/api/attention').then(s=>{if(active){set(s);fail(false);}}).catch(()=>{if(active)fail(true);});
    return ()=>{active=false;};
  },[revision,attempt,now]);
  const schedule=useMemo(()=>getScheduledJobs(state),[state]);
  const list:Link[]=[];
  for(const j of schedule){
    if(j.status!=='running'&&j.status!=='pending')continue;
    const reasons=[];
    if(j.issue)reasons.push(j.issue.reason);
    if(j.status==='running'&&j.plannedEnd&&now-j.plannedEnd>=60000)reasons.push(durationLabel((now-j.plannedEnd)/60000)+' past planned finish');
    if(j.binNeedsReview)reasons.push('Confirm destination bin'+(j.bin?' '+j.bin:''));
    if(reasons.length)list.push({name:j.lineId+' · '+productLabel(j)+' · '+dateLabel(j.date,true),detail:reasons.join(' · '),go:()=>{show(false);openJob(j.id);}});
  }
  const current=summary?.revision===revision&&!error?summary:undefined;
  function jump(page:'stock'|'data',values:Record<string,unknown>){
    if(!navigate(page))return;
    preset(values,[page==='stock'?'stock.position':'orders.position',page==='stock'?'stock.list.table':'orders.table']);
    resetPage();show(false);
  }
  function stock(code:string,low:boolean){
    jump('stock',{'stock.tab':'stock','stock.alertCode':code,'stock.list.search':code,'stock.list.strategy':low?'mts':'','stock.list.variant':'','stock.list.packaging':'','stock.list.low':low,'stock.list.page':1});
  }
  const checked=current?.freshness.lastVerifiedStockCountDate??current?.freshness.inventoryBaselineDate;
  const age=current&&checked?Math.round((Date.parse(current.asOfDate)-Date.parse(checked))/86400000):0;
  const c=current?.counts;
  const total=list.length+(c?.shortThroughToday??0)+(c?.stockShortages??0)+(c?.pendingImportReviews??0)+(age>=3?1:0);
  if(age>=3&&checked)list.push({name:'Check stock balances',detail:'Last count or baseline · '+dateLabel(checked)+' ('+age+' days ago)',go:()=>stock('',false)});
  if(c?.pendingImportReviews)list.push({name:c.pendingImportReviews+' SAP change'+(c.pendingImportReviews===1?'':'s')+' awaiting review',detail:'Open the pending import queue',go:()=>jump('data',{'data.section':'reviews','reviews.status':'pending','reviews.page':1})});
  const disabled=mutationLocked||hasConflict;
  return <><button className="attention-bell icon-button" title="Needs attention" aria-label={'Needs attention · '+(current?total:'checking')} onClick={()=>show(true)} disabled={mutationLocked}>
    <Bell size={18}/>{(total>0||error)&&<span>{error?'!':total>99?'99+':total}</span>}</button>
    {order?<SourceOrderDetails orderId={order} returnLabel="Back to alerts" onClose={()=>inspect('')}/>:open&&
      <DetailDialog title="Needs attention" subtitle={'Live workspace · '+dateLabel(current?.asOfDate??localDate())+' · All PMs'} closeLabel="Close alerts" onClose={()=>show(false)}>
        {!current&&(error||summary&&summary.revision!==revision?<p role="alert">Order and stock alerts are unavailable. <button className="text-link" onClick={()=>{void refresh();reload(n=>n+1);}}>Refresh</button></p>:<p>Checking orders and stock…</p>)}
        {current&&!total&&<p>No current alerts.</p>}
        <div className="attention-items">
          {list.map((r,i)=><AlertLink key={i} link={r} disabled={disabled}/>)}
          {current&&!!(current.counts.shortThroughToday+current.counts.stockShortages)&&<Outstanding key={revision+'-'+current.asOfDate} summary={current} disabled={disabled} stock={stock} inspect={inspect}/>}
        </div>
      </DetailDialog>}</>;
}

function AlertLink({link,disabled}:{link:Link;disabled:boolean}){
  return <button disabled={disabled} onClick={link.go}><span><strong>{link.name}</strong><small>{link.detail}</small></span><ChevronRight size={17}/></button>;
}
function Outstanding({summary,disabled,stock,inspect}:{summary:AlertSummary;disabled:boolean;stock:(code:string,low:boolean)=>void;inspect:(id:string)=>void}){
  const [page,change]=useState(1);
  const [retry,again]=useState(0);
  const [data,set]=useState<{orders:Awaited<ReturnType<typeof readSourceOrders>>|null;inventory:Awaited<ReturnType<typeof readInventory>>|null}>();
  const [error,fail]=useState(false);
  const {stockShortages,shortThroughToday}=summary.counts;
  useEffect(()=>{
    let active=true;
    fail(false);set(undefined);
    Promise.all([shortThroughToday?readSourceOrders(new URLSearchParams({view:'needs-production',deliveryTo:summary.asOfDate,page:String(page)})):null,stockShortages?readInventory():null])
      .then(([orders,inventory])=>{if(active)set({orders,inventory});}).catch(()=>{if(active)fail(true);});
    return ()=>{active=false;};
  },[retry,page,summary.revision,summary.asOfDate,stockShortages,shortThroughToday]);
  if(error)return <p role="alert">Could not load alert details. <button className="text-link" onClick={()=>again(n=>n+1)}>Retry</button></p>;
  if(!data)return <p>Loading alert details…</p>;
  return <>
    {data.orders&&<><h3>Orders still to plan · due today or earlier · {data.orders.total}</h3>
      {data.orders.items.map(o=><AlertLink key={o.id} disabled={disabled} link={{name:o.doNo+' · '+productLabel(o),detail:[o.soldToParty,'Issue '+dateLabel(o.deliveryDate),o.netToPlan!=null?quantityLabel(o.netToPlan)+' '+o.unit+' left to plan':''].filter(Boolean).join(' · '),go:()=>inspect(o.id)}}/>)}
      {data.orders.total>50&&<div className="ops-footer"><button className="text-link" disabled={page<=1} onClick={()=>change(page-1)}>Previous</button><span aria-live="polite">Page {page}</span><button className="text-link" disabled={50*page>=data.orders.total} onClick={()=>change(page+1)}>Next</button></div>}
    </>}
    {data.inventory&&<><h3>Below safety stock · {stockShortages}</h3>{data.inventory.items.map(i=>{
      const bucket=i.buckets.find(b=>!b.medication&&!b.fmrOmed)??{medication:'',fmrOmed:'',available:0,onHand:0,reserved:0};
      const need=replenishmentShortage(i,bucket);
      return need&&need>0?<AlertLink key={i.itemId} disabled={disabled} link={{name:productLabel(i)+' · '+quantityLabel(need)+' '+i.unit+' below target',detail:i.description+' · Standard stock',go:()=>stock(i.materialCode,true)}}/>:null;
    })}</>}
  </>;
}
