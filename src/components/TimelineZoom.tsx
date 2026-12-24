import {useLayoutEffect,useRef,useState,type PointerEvent} from 'react';
import {Minus,Plus,LocateFixed} from 'lucide-react';

const key='millplan.timeline.zoom.v1';
function savedScale(){
  try{
    const n=Number(localStorage.getItem(key));
    return Number.isFinite(n)&&n>=1&&n<=84?n:1;
  }catch{return 1;}
}

export function useTimelineZoom(start:number,hours:number,now:number,shown:boolean,fitShift:()=>void){
  const viewport=useRef<HTMLDivElement>(null);
  const pan=useRef<{x:number;left:number;id:number}|null>(null);
  const [preferred,setPreferred]=useState(savedScale);
  const [label,setLabel]=useState(0);
  const maximum=Math.max(1,hours/2);
  const scale=Math.min(preferred,maximum);
  const focus=useRef<number|null>(null);
  const inView=now>=start&&now<start+hours*3600000;
  useLayoutEffect(()=>{
    const el=viewport.current;
    if(!el||!shown)return;
    const side=el.querySelector('.hplan-axis-label');
    if(!side)return;
    const measure=()=>setLabel(side.getBoundingClientRect().width+2);
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(side);
    return ()=>observer.disconnect();
  },[shown]);
  useLayoutEffect(()=>{
    const el=viewport.current;
    if(!el)return;
    el.scrollLeft=0;
  },[start,hours]);
  useLayoutEffect(()=>{
    const el=viewport.current;
    if(el&&focus.current!==null){
      el.scrollLeft=focus.current*(el.scrollWidth-label)-(el.clientWidth-label)/2;
      focus.current=null;
    }
  },[scale,label,hours]);
  function zoom(request:number,point?:number){
    const next=Math.max(1,Math.min(maximum,request));
    const el=viewport.current;
    if(el){
      const center=point??((el.scrollLeft+(el.clientWidth-label)/2)/(el.scrollWidth-label));
      if(scale===next)el.scrollLeft=center*(el.scrollWidth-label)-(el.clientWidth-label)/2;
      else focus.current=center;
    }
    setPreferred(next);
    try{localStorage.setItem(key,String(next));}catch{/* Session only. */}
  }
  function startPan(e:PointerEvent<HTMLDivElement>){
    if(scale===1||e.pointerType==='touch'||e.button!==0||e.clientY>=e.currentTarget.getBoundingClientRect().top+e.currentTarget.clientHeight||!(e.target instanceof Element))return;
    if(e.target.closest('button,a,input,select,textarea,[role="button"],.hplan-line-label,.hplan-axis-label,.hplan-card,[draggable=true]'))return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pan.current={x:e.clientX,left:e.currentTarget.scrollLeft,id:e.pointerId};
    e.currentTarget.classList.add('panning');
  }
  function movePan(e:PointerEvent<HTMLDivElement>){
    const p=pan.current;
    if(p&&p.id===e.pointerId)e.currentTarget.scrollLeft=p.left+p.x-e.clientX;
  }
  const controls=<div className="timeline-tools" role="group" aria-label="Timeline zoom" title="Drag empty space to pan. Drag an order to move it, or drag the header to move the batch.">
    <button type="button" aria-label="Zoom out" disabled={scale<=1} onClick={()=>zoom(scale/1.5)}><Minus size={15}/></button>
    <output aria-label="Zoom level">{Math.round(scale*100)}%</output>
    <button type="button" aria-label="Zoom in" disabled={scale>=maximum} onClick={()=>zoom(scale*1.5)}><Plus size={15}/></button>
    {[4,8].map(n=><button type="button" key={n} disabled={n>hours} aria-pressed={Math.abs(hours/scale-n)<.01} onClick={()=>zoom(hours/n)}>{n}h</button>)}
    <button type="button" onClick={()=>{zoom(1);fitShift();}}>Fit shift</button>
    <button type="button" disabled={!inView} title={inView?'Centre the current time':'Current time is outside this plan'} onClick={()=>zoom(scale===1?hours/4:scale,(now-start)/(hours*3600000))}><LocateFixed size={14}/>Now</button>
    {scale>1&&<small>Drag empty space to pan</small>}
  </div>;
  return {scale,controls,reset:()=>zoom(1),width:'calc('+scale*100+'% - '+(scale-1)*label+'px)',
    props:{ref:viewport,className:'timeline-viewport'+(scale>1?' zoomed':''),tabIndex:scale>1?0:undefined,
      onPointerDown:startPan,onPointerMove:movePan,onLostPointerCapture:()=>{pan.current=null;viewport.current?.classList.remove('panning');}}};
}
