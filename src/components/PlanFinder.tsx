import {createContext,useContext,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Search,X,ChevronLeft,ChevronRight} from 'lucide-react';
import type {Job} from '../domain/types';
import {getJobSourceAllocations} from '../domain/jobSources';
import {useOrderIndex,type IndexOrder} from '../lib/orderIndex';
import {useWorkspace} from '../lib/workspace';
import {productLabel} from '../lib/productLabel';
import {dateLabel,quantityLabel,relativeDay,STATUS_LABELS} from '../lib/format';
import {DetailDialog} from './DetailDialog';
import './PlanFinder.css';

type Result={job:Job;orders:string[];text:string};
const matches=(term:string,...fields:(string|undefined)[])=>fields.some(f=>f?.toLowerCase().includes(term));
function searchJobs(jobs:Job[], term:string, orders?:IndexOrder[]) {
  const index=new Map(orders?.map(o=>[o.id,o]));
  const result:Result[]=[];
  if(!term)return result;
  for(const job of jobs){
    if(job.status==='cancelled')continue;
    const hits=getJobSourceAllocations(job).flatMap(a=>{
      const s=a.sourceSnapshot, o=index.get(a.sourceOrderId);
      if(!matches(term,s.doNo,s.soldToParty,s.shipToParty,o?.doNo,o?.shipToParty,o?.soldToParty))return [];
      return [{id:a.sourceOrderId,text:[s.doNo,s.shipToParty||s.soldToParty||o?.shipToParty||o?.soldToParty,quantityLabel(a.plannedQuantity)+' '+s.unit].filter(Boolean).join(' · ')}];
    });
    if(hits.length||matches(term,job.productCode,job.description,productLabel(job),job.orderNo))
      result.push({job,orders:hits.map(h=>h.id),text:hits.length?hits[0].text+(hits.length>1?' · +'+(hits.length-1)+' more':''):job.description||job.orderNo});
  }
  return result.sort((a,b)=>a.job.date.localeCompare(b.job.date)||a.job.lineId.localeCompare(b.job.lineId)||a.job.sequence-b.job.sequence);
}
const Finder=createContext<{
  show:()=>void;query:string;results:Result[];selected:string;open:boolean;clear:()=>void;jump:(hit:Result)=>void;
  mark:(id:string,order?:string)=>string|undefined;
}>({show:()=>{},query:'',results:[],selected:'',open:false,clear:()=>{},jump:()=>{},mark:()=>undefined});
export const usePlanFinder=()=>useContext(Finder);

export function PlanFinder({children}:{children:ReactNode}) {
  const {state,page,date,navigate,setDate,mutationLocked}=useWorkspace();
  const [open,setOpen]=useState(false);
  const [query,setQuery]=useState('');
  const [input,setInput]=useState('');
  const [selected,setSelected]=useState('');
  const [limit,setLimit]=useState(40);
  const {orders,error,retry}=useOrderIndex(open||!!query);
  const field=useRef<HTMLInputElement>(null);
  const term=(open?input:query).trim().toLowerCase();
  const results=useMemo(()=>searchJobs(state.jobs,term,orders),[state.jobs,term,orders]);
  const hits=useMemo(()=>new Map(results.map(h=>[h.job.id,h])),[results]);
  const clear=()=>{setQuery('');setSelected('');};
  const show=()=>{setInput(query);setOpen(true);setLimit(40);};
  useEffect(()=>{if(page!=='planning')clear();},[page]);
  useEffect(()=>{
    if(!open)return;
    const frame=requestAnimationFrame(()=>{field.current?.focus();field.current?.select();});
    return ()=>cancelAnimationFrame(frame);
  },[open]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!e.altKey&&!e.shiftKey&&page!=='wallboard'){
        if(open){e.preventDefault();field.current?.select();return;}
        if(mutationLocked||document.querySelector('[role="dialog"][aria-modal="true"]'))return;
        e.preventDefault();show();
      }
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[query,open,page,mutationLocked]);
  const jump=(hit:Result)=>{
    if(!navigate('planning'))return;
    setDate(hit.job.date);
    setSelected(hit.job.id);
    if(open)setQuery(input.trim());
    setOpen(false);
  };
  const mark=(id:string,order?:string)=>{
    if(!query||open)return;
    const hit=hits.get(id);
    if(!hit)return order?undefined:'other';
    if(order)return hit.orders.includes(order)?'order':undefined;
    return id===selected?'selected':'match';
  };
  const first=results.find(h=>h.job.date===date)||results.find(h=>h.job.date>date)||results[0];
  return <Finder.Provider value={{open,query,results,selected,show,clear,jump,mark}}>
    {children}
    {open&&<DetailDialog title="Find production" subtitle="Search all planning dates by DO, customer, product or material code. Cancelled batches are excluded." closeLabel="Close production search" onClose={()=>setOpen(false)}>
      <div className="finder">
        <input ref={field} type="search" aria-label="Find production" placeholder="DO, customer, product or material code" value={input}
          onChange={e=>{setInput(e.target.value);setLimit(40);}} onKeyDown={e=>{if(e.key==='Enter'&&first&&!e.nativeEvent.isComposing)jump(first);}}/>
        {error&&<div role="alert">{error} Searching saved cards only. <button className="text-link" onClick={retry}>Retry</button></div>}
        {term&&<p role="status">{results.length} matching batches · {new Set(results.map(h=>h.job.date)).size} planning dates</p>}
        {first&&<button className="text-link" onClick={()=>jump(first)}>Show matches on {dateLabel(first.job.date,true)} · Enter</button>}
        {results.slice(0,limit).map(h=><button key={h.job.id} className="finder-result" onClick={()=>jump(h)}>
          <span>{dateLabel(h.job.date,true)} {relativeDay(h.job.date)}<small>{h.job.lineId} · {STATUS_LABELS[h.job.status]}</small></span>
          <span><strong>{productLabel(h.job)}</strong> · {h.job.mode==='bags'?quantityLabel(h.job.bagCount??0)+' Bags':quantityLabel(h.job.quantityMt)+' MT'}<small>{h.text}</small></span>
        </button>)}
        {limit<results.length&&<button className="button secondary" onClick={()=>setLimit(n=>n+40)}>Show more</button>}
      </div>
    </DetailDialog>}
  </Finder.Provider>;
}

export function FindButton(){
  const {show}=usePlanFinder();
  return <button type="button" className="button secondary find-plan" title="Find production (Ctrl+K)" aria-keyshortcuts="Control+k" aria-label="Find production" onClick={show}><Search size={17}/></button>;
}

export function MatchStrip({full,expand,view}:{full:boolean;expand:()=>void;view:string}){
  const {query,results,selected,clear,jump,show,open}=usePlanFinder();
  const {board,openJob}=useWorkspace();
  const pos=results.findIndex(h=>h.job.id===selected);
  const hit=results[pos];
  const here=results.filter(h=>h.job.date===board.date).length;
  useEffect(()=>{
    if(!query||open||!hit||hit.job.date!==board.date)return;
    const active=board.lines.flatMap(l=>l.jobs).find(j=>j.id===selected);
    if(!full&&active?.plannedStart!=null&&active.plannedStart>=board.end){expand();return;}
    const frame=requestAnimationFrame(()=>{
      const card=document.querySelector('[data-found="selected"]');
      const tile=card?.querySelector('[data-found="order"]');
      (tile||card)?.scrollIntoView({block:'nearest',inline:'nearest'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[query,open,hit,board,selected,full,view]);
  if(!query)return null;
  return <div className="match-strip">
    <button className="text-link" onClick={show}>“{query}”</button>
    <span>{here} on this date · {results.length} total</span>
    {hit&&<button className="text-link" onClick={()=>openJob(hit.job.id)}>{hit.job.lineId} · {productLabel(hit.job)} · {dateLabel(hit.job.date,true)}</button>}
    {!!results.length&&<><button className="icon-button" aria-label="Previous matching batch" onClick={()=>jump(results[pos<=0?results.length-1:pos-1])}><ChevronLeft/></button>
    <span>{pos+1} / {results.length}</span><button className="icon-button" aria-label="Next matching batch" onClick={()=>jump(results[(pos+1)%results.length])}><ChevronRight/></button></>}
    <button className="icon-button" aria-label="Clear production search" onClick={clear}><X/></button>
  </div>;
}
