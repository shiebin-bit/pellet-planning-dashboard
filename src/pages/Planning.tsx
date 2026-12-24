import {History as VersionIcon} from 'lucide-react';
import {VersionDialog} from '../components/ShiftOperations';
import {useTimelineZoom} from '../components/TimelineZoom';
import {SourceOrderDetails} from './Data';
import { IssueReview, useIssueDates, useBlockedOrders } from '../components/IssueReview';
import { issueChanges } from '../domain/orderSchedule';
import { BatchPurpose, purposeText } from '../components/BatchPurpose';
import { ReoptimiseDialog } from '../components/ReoptimiseDialog';
import { batchPurpose, getJobSourceAllocations, getOrderTransferBatchIdentity, isTransferableOrderBatch } from '../domain/jobSources';
import { LegacyCarryoverNotice } from '../components/LegacyCarryoverNotice';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, pointerWithin,
  rectIntersection, useDndContext, useDraggable, useDroppable, useSensor, useSensors,
} from '@dnd-kit/core';
import type { Active, CollisionDetection, DragEndEvent, Over } from '@dnd-kit/core';
import { AlertTriangle, ArrowUpRight, ChevronDown, Combine, Copy, GripVertical, LockKeyhole, MoreHorizontal, Plus, Trash2, Undo2 } from 'lucide-react';
import { StatusLegend } from '../components/Shared';
import { getWorkingHoursForDate } from '../domain/engine';
import { nonWorkingWindows } from '../domain/planningWindows';
import { isJobPaused } from '../domain/production-results';
import type { Settings, LineId, LineSchedule, ScheduledJob, ScheduleSegment } from '../domain/types';
import { downtimeRange, durationLabel, fullDateTime, numberLabel, timeLabel } from '../lib/format';
import {GapButtons} from '../components/OrderFollowUp';
import { useWorkspace } from '../lib/workspace';
import { productLabel } from '../lib/productLabel';
import { CombinePlanningDialog } from '../components/CombinePlanningDialog';
import './Planning.css';
import { AutoPlanningButton } from '../components/InventoryDraftDialog';
import { FindButton, MatchStrip, usePlanFinder } from '../components/PlanFinder';
import { usePlanningCardPreview } from '../components/PlanningCardPreview';
import { ProductionList } from '../components/ProductionList';
import { OrderTile, useOrderTransfer } from '../components/BatchPlanningBoard';
import type { DragItem } from '../components/BatchPlanningBoard';
import { DetailDialog } from '../components/DetailDialog';
import { useOrderMetadata } from '../lib/useOrderMetadata';
import { useListState } from '../lib/listNavigation';
import { MoveImpactDialog } from '../components/MoveImpactDialog';
import type { MoveImpactInput } from '../domain/moveImpact';
import { PlanningNow } from '../components/PlanningNow';
import { useLiveProduction } from '../lib/liveProduction';
import { receiptProgressLabel } from '../components/LiveProduction';
import { ClearDayPlanningDialog } from '../components/ClearDayPlanningDialog';

type PlanRange = 'day' | 'full';
const TimelineOrders=createContext<{
  active:DragItem|null;disabled:boolean;metadata:ReturnType<typeof useOrderMetadata>['metadata'];
  openMove:(jobId:string,orderId:string)=>void;showOrders:(jobId:string)=>void;
}>({active:null,disabled:false,metadata:{},openMove:()=>{},showOrders:()=>{}});

const collision: CollisionDetection = args => {
  const candidates = (args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args)).filter(hit => {
    const data = args.droppableContainers.find(container => container.id === hit.id)?.data.current;
    // Keep incompatible order targets so a rejected merge cannot fall through
    // into the underlying lane and accidentally create a separate batch.
    return args.active.data.current?.kind==='order'||!data?.beforeId || data.date === args.active.data.current?.date;
  });
  const insertionTargets = candidates.filter(hit => String(hit.id).startsWith('hplan-before-'));
  return insertionTargets.length ? insertionTargets : candidates;
};

export function Planning() {
  const { board, state, openJob, openInput, openCopy, openSource, storageMode, selectedId, canUndo, undo, mutationLocked, hasConflict, canEdit } = useWorkspace();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeOrderId,setActiveOrderId]=useState<string|null>(null);
  const [orderListId,setOrderListId]=useState<string|null>(null);
  const [movePreview, setMovePreview] = useState<MoveImpactInput | null>(null);
  const [versions,setVersions]=useState(false);
  const [optimising,setOptimising]=useState(false);
  const [combineOpen, setCombineOpen] = useState(false);
  const [clearDate, setClearDate] = useState<string | null>(null);
  const moreRef = useRef<HTMLDetailsElement>(null);
  const moreTrigger = useRef<HTMLElement>(null);
  const [range, setRange] = useState<PlanRange>('day');
  const [smallScreen,setSmallScreen]=useState(()=>window.matchMedia('(max-width:600px)').matches);
  const [mobileView,setMobileView]=useListState<'list'|'timeline'|'batches'>('planning.mobileView','list');
  const [desktopView,setDesktopView]=useListState<'list'|'timeline'|'batches'>('planning.desktopView','timeline');
  const savedView=smallScreen?mobileView:desktopView;
  const view=savedView==='batches'?'timeline':savedView;
  const listView=view==='list';
  const setView=smallScreen?setMobileView:setDesktopView;
  const viewSwitch=<div className="hplan-range" role="group" aria-label="Planning view"><button type="button" aria-pressed={view==='timeline'} className={view==='timeline'?'active':''} onClick={()=>setView('timeline')}>Timeline</button><button type="button" aria-pressed={view==='list'} className={view==='list'?'active':''} onClick={()=>setView('list')}>List</button></div>;
  function closeMore(returnFocus = false) {
    if (moreRef.current) moreRef.current.open = false;
    if (returnFocus) moreTrigger.current?.focus();
  }
  function moreAction(action: () => void) { closeMore(true); action(); }
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !moreRef.current?.contains(event.target)) closeMore(); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && moreRef.current?.open) { event.preventDefault(); closeMore(true); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, []);
  useEffect(() => closeMore(), [smallScreen, board.date]);
  useEffect(()=>{setActiveId(null);},[listView]);
  useEffect(()=>{const media=window.matchMedia('(max-width:600px)');const changed=()=>setSmallScreen(media.matches);media.addEventListener('change',changed);return()=>media.removeEventListener('change',changed);},[]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { keyboardCodes: { start: ['Space'], end: ['Space', 'Enter'], cancel: ['Escape'] } }),
  );
  const issueDates=useIssueDates();
  const jobs = board.lines.flatMap(line => line.jobs);
  const {metadata}=useOrderMetadata(jobs,storageMode==='database'&&view==='timeline');
  const orderTransfer=useOrderTransfer(jobs,board.start);
  const activeSourceJob=state.jobs.find(job=>job.id===activeId);
  const activeOrder=activeOrderId&&activeSourceJob?getJobSourceAllocations(activeSourceJob).find(row=>row.sourceOrderId===activeOrderId):undefined;
  const orderListJob=jobs.find(job=>job.id===orderListId);
  const previousPlan = useRef({ boardStart: board.start, ends: plannedEnds(jobs) });
  const active = jobs.find(job => job.id === activeId);
  const latestEnd = Math.max(board.end, ...jobs.map(job => job.plannedEnd ?? board.end));
  const dayHours = (board.end - board.start) / 3_600_000;
  const fullHours = Math.min(168, Math.max(dayHours, Math.ceil((latestEnd - board.start) / 3_600_000)));
  const planningRange = fullHours > dayHours && <div className="hplan-range" role="group" aria-label="Planning range"><button type="button" className={range === 'day' ? 'active' : ''} aria-pressed={range === 'day'} onClick={() => {zoom.reset();setRange('day');}}>Day</button><button type="button" className={range === 'full' ? 'active' : ''} aria-pressed={range === 'full'} onClick={() => {zoom.reset();setRange('full');}}>Full plan</button></div>;
  const hours = range === 'full' ? fullHours : dayHours;
  const windowEnd = board.start + hours * 3_600_000;
  const { now } = useLiveProduction();
  const zoom=useTimelineZoom(board.start,hours,now,!listView,()=>setRange('day'));
  const ticks = getTicks(hours,zoom.scale);

  function dragName(item: Active) {
    const job = jobs.find(job => job.id === item.data.current?.jobId);
    const order=job&&getJobSourceAllocations(job).find(row=>row.sourceOrderId===item.data.current?.sourceOrderId);
    if(order)return `order ${order.sourceSnapshot.doNo}`;
    return job ? `${productLabel(job)} on ${job.lineId}` : 'Production card';
  }

  function dropName(over: Over | null) {
    if (!over) return 'outside the production lines';
    const target = jobs.find(job => job.id === over.data.current?.beforeId);
    return target ? `${activeOrderId?'into':'before'} ${productLabel(target)} on ${target.lineId}` : `as a separate batch on ${over.data.current?.lineId}`;
  }

  useEffect(() => {
    const currentEnds = plannedEnds(jobs);
    const previous = previousPlan.current;
    if (previous.boardStart === board.start) {
      const extendsPastDay = jobs.some(job => {
        if (job.plannedEnd === null || job.plannedEnd <= board.end) return false;
        if (!previous.ends.has(job.id)) return true;
        const previousEnd = previous.ends.get(job.id);
        return previousEnd == null || job.plannedEnd > previousEnd;
      });
      if (extendsPastDay) setRange('full');
    }
    previousPlan.current = { boardStart: board.start, ends: currentEnds };
  }, [board.end, board.start, jobs]);

  function onDragEnd(event: DragEndEvent) {
    setActiveId(null);
    setActiveOrderId(null);
    if (!event.over||mutationLocked||hasConflict||!canEdit) return;
    const data = event.over.data.current;
    const lineId = data?.lineId as LineId | undefined;
    if (!lineId) return;
    const id = String(event.active.data.current?.jobId ?? event.active.id);
    const beforeId = data?.beforeId as string | undefined;
    if (beforeId === id) return;
    const sourceOrderId=event.active.data.current?.sourceOrderId as string|undefined;
    if(sourceOrderId){void orderTransfer.transfer({jobId:id,sourceOrderId,toLineId:lineId,...(beforeId?{targetJobId:beforeId}:{})});return;}
    setMovePreview({jobId:id,toLineId:lineId,...(beforeId?{beforeJobId:beforeId}:{})});
  }

  return <div className={`page planning-page hplan-page ${activeId?'is-dragging':''}`}>
    <span className="sr-only">Current time {fullDateTime(now)} MYT.{now < board.start || now >= windowEnd ? ' Outside the displayed planning range.' : ''}</span>
    {canEdit && movePreview && <MoveImpactDialog input={movePreview} onClose={() => setMovePreview(null)} onSaved={() => setMovePreview(null)}/>}
    {canEdit&&versions&&<VersionDialog date={board.date} close={()=>setVersions(false)}/>}
    {canEdit&&optimising&&<ReoptimiseDialog date={board.date} close={()=>setOptimising(false)}/>}
    {canEdit && combineOpen && <CombinePlanningDialog onClose={() => setCombineOpen(false)}/>}
    {canEdit && clearDate && <ClearDayPlanningDialog date={clearDate} onClose={() => setClearDate(null)}/>}
    {orderTransfer.moveDialog}
    {orderListJob&&<DetailDialog title={`Orders in ${productLabel(orderListJob)}`} subtitle={`${orderListJob.lineId} · ${numberLabel(orderListJob.quantityMt)} MT${canEdit ? ' · Use the arrow beside an order to move it.' : ' · View only'}`} closeLabel="Close order cards" onClose={()=>setOrderListId(null)}><div className="timeline-order-dialog">{getJobSourceAllocations(orderListJob).map(allocation=>{const source=allocation.sourceSnapshot,current=metadata[allocation.sourceOrderId];return <OrderTile key={allocation.sourceOrderId} job={orderListJob} allocation={allocation} customer={source.shipToParty||source.soldToParty||current?.shipToParty||current?.soldToParty||'Customer not recorded'} dueDate={((orderListJob.status==='pending'||orderListJob.status==='running')&&issueDates.get(allocation.sourceOrderId))||source.deliveryDate||current?.deliveryDate} disabled={!canEdit||mutationLocked||hasConflict||!isTransferableOrderBatch(orderListJob)} dragDisabled active={null} onOpen={()=>{setOrderListId(null);openJob(orderListJob.id);}} onMove={()=>{setOrderListId(null);orderTransfer.openMove(orderListJob.id,allocation.sourceOrderId);}}/>;})}</div></DetailDialog>}
    <div className="page-heading hplan-heading">
      <div className="planning-title"><h1>Planning board</h1>{smallScreen&&<FindButton/>}{!smallScreen&&!listView&&zoom.controls}<p className={!smallScreen&&!listView?'sr-only':undefined}>{canEdit ? (listView?'Production sequence and orders, grouped by line.':'Drag order cards to combine or separate batches. Drag a batch header to move the whole run.') : 'View-only access · production cards and order details are available for review.'}</p></div>
      <div className="hplan-actions">
        {!smallScreen&&<FindButton/>}
        {!smallScreen&&viewSwitch}
        {canEdit && <AutoPlanningButton/>}
        {canEdit && <details className="planning-more" ref={moreRef} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) closeMore(); }}>
          <summary ref={moreTrigger} className="button secondary" aria-label="More planning actions"><MoreHorizontal size={17}/><span>More</span><ChevronDown size={14}/></summary>
          <div className="planning-more-panel" role="group" aria-label="Additional planning actions">
            {storageMode === 'database' && <button type="button" disabled={mutationLocked || hasConflict} onClick={() => moreAction(() => openSource())}><Plus size={16}/>Plan from Orders</button>}
            <button type="button" disabled={mutationLocked || hasConflict} onClick={() => moreAction(openCopy)}><Copy size={16}/>Copy planning</button>
            <button type="button" disabled={storageMode !== 'database' || mutationLocked || hasConflict} onClick={() => moreAction(() => setCombineOpen(true))}><Combine size={16}/>Combine cards</button>
            <button type="button" disabled={storageMode!=='database'||mutationLocked||hasConflict} onClick={()=>moreAction(()=>setOptimising(true))}><Combine size={16}/>Re-optimise</button>
            <button type="button" disabled={storageMode!=='database'||mutationLocked||hasConflict} onClick={()=>moreAction(()=>setVersions(true))}><VersionIcon size={16}/>Planning versions</button>
            <button type="button" className="planning-more-undo" disabled={!canUndo} onClick={() => moreAction(undo)}><Undo2 size={16}/>Undo</button>
            <button type="button" className="planning-more-delete" disabled={storageMode !== 'database' || mutationLocked || hasConflict || !state.jobs.some(job => job.date === board.date && job.status === 'pending' && !job.positionLocked)} title={storageMode !== 'database' ? 'Connect to the database workspace to clear planning.' : undefined} onClick={() => moreAction(() => setClearDate(board.date))}><Trash2 size={16}/>Delete day's planning</button>
          </div>
        </details>}
        {!smallScreen&&planningRange}
      </div>
    </div>

    <MatchStrip view={view} full={range==='full'} expand={()=>setRange('full')}/>
    <IssueReview dates={issueDates}/>
    <BlockedOrders jobs={jobs}/>
    {smallScreen&&<div className="planning-mobile-view">{viewSwitch}{planningRange}<p className={listView ? 'sr-only' : undefined}>{listView?'Tap a card for details and moves.':'Hold a not-started card, then drag to move it.'}</p></div>}
    {view==='timeline'&&orderTransfer.feedbackNode}
    {smallScreen&&!listView&&zoom.controls}
    {listView?<ProductionList lines={board.lines} start={board.start} end={windowEnd} date={board.date} settings={state.settings} bagWeightKg={state.settings.bagWeightKg} selectedId={selectedId} disabled={mutationLocked||hasConflict||!canEdit} onOpen={openJob} onAdd={openInput}/>:<DndContext sensors={sensors} collisionDetection={collision} accessibility={{
      screenReaderInstructions: { draggable: 'Press Enter to open production details. Press Space to pick up a card, arrow keys to move, Space to drop, or Escape to cancel. On a touch screen, hold the card briefly before dragging.' },
      announcements: {
        onDragStart: ({ active }) => `Picked up ${dragName(active)}.`,
        onDragOver: ({ active, over }) => `${dragName(active)} is ${dropName(over)}.`,
        onDragEnd: ({ active, over }) => `Released ${dragName(active)} ${dropName(over)}.`,
        onDragCancel: ({ active }) => `Move cancelled for ${dragName(active)}.`,
      },
    }} onDragStart={event => {if(!canEdit)return;orderTransfer.clearFeedback();setActiveId(String(event.active.data.current?.jobId ?? event.active.id));setActiveOrderId(event.active.data.current?.sourceOrderId??null);}} onDragCancel={() => {setActiveId(null);setActiveOrderId(null);}} onDragEnd={onDragEnd}>
      <TimelineOrders.Provider value={{active:activeId?{kind:activeOrderId?'order':'batch',jobId:activeId,...(activeOrderId?{sourceOrderId:activeOrderId}:{})}:null,disabled:mutationLocked||hasConflict||!canEdit,metadata,openMove:orderTransfer.openMove,showOrders:setOrderListId}}>
      <div {...zoom.props}>
      <section style={{width:zoom.width}} className={`hplan-board hplan-nested ${jobs.some(job=>getJobSourceAllocations(job).length)?'has-order-cards':''}`} data-board-range={range} aria-label={`${hours}-hour production plan`}>
        <div className="hplan-axis-label"><strong>MYT</strong><span>UTC+8</span></div>
        <div className="hplan-axis" aria-hidden="true">{ticks.map(hour => <div key={hour} className={`hplan-axis-tick${hour === 0 ? ' is-start' : hour === hours ? ' is-end' : ''}`} style={{ left: `${hour / hours * 100}%` }}><span>{timeLabel(board.start + hour * 3_600_000)}</span>{hour >= 24 && hour % 24 === 0 && <small>+{hour / 24}d</small>}</div>)}<PlanningNow now={now} start={board.start} end={windowEnd} label/></div>
        {board.lines.map(line => <LineRow ticks={ticks} key={line.lineId} line={line} start={board.start} end={windowEnd} hours={hours} settings={state.settings} activeId={activeId} selectedId={selectedId} onOpen={openJob} onAdd={openInput} canEdit={canEdit} now={now}/>) }
      </section></div>
      </TimelineOrders.Provider>
      <DragOverlay dropAnimation={null}>{active ? <div className={`hplan-drag-card ${active.issue ? 'issue' : active.status}`}><GripVertical size={17}/><div><strong>{activeOrder?`DO ${activeOrder.sourceSnapshot.doNo}`:productLabel(active)}</strong><span>{activeOrder?`${numberLabel(activeOrder.plannedQuantity,activeOrder.sourceSnapshot.unit==='Bags'?0:3)} ${activeOrder.sourceSnapshot.unit}`:`${numberLabel(active.quantityMt)} MT`}</span></div><small>{active.lineId}</small></div> : null}</DragOverlay>
    </DndContext>}

    <div className="hplan-below"><div className="hplan-legend"><StatusLegend/>{state.settings.changeoverMinutes>0&&<span className="hplan-interval-key"><i className="changeover-key"/>Changeover / line clean-up · {durationLabel(state.settings.changeoverMinutes)}</span>}<span className="hplan-interval-key"><i className="unavailable-key"/>Unavailable</span></div>{fullHours > dayHours && range === 'day' && <span className="hplan-carry-note">Carry-over continues for up to {fullHours} hours. Use Full plan to view it.</span>}</div>
    <LegacyCarryoverNotice/>
    {board.backlog.length > 0 && <details className="hplan-backlog"><summary><span><AlertTriangle size={16}/>Awaiting quantity</span><strong>{board.backlog.length}</strong><ChevronDown size={16}/></summary><div className="hplan-backlog-grid">{board.backlog.map(job => <button type="button" key={job.id} className={job.issue ? 'issue' : ''} onClick={() => openJob(job.id)}><div><strong>{productLabel(job)}</strong><span>{job.lineId} · {job.orderNo || 'No order reference'}</span></div><small>{job.issue ? 'Issue' : 'Add quantity'}</small><ArrowUpRight size={15}/></button>)}</div></details>}
  </div>;
}

function BlockedOrders({jobs}:{jobs:ScheduledJob[]}){
  const blocked=useBlockedOrders();
  const [id,setId]=useState('');
  const links=jobs.flatMap(job=>getJobSourceAllocations(job).filter(row=>blocked.has(row.sourceOrderId)&&['pending','running'].includes(job.status)).map(row=>({job,row})));
  if(!links.length&&!id)return null;
  return <div className="notice warning">Review linked orders before starting production. {links.map(({job,row})=><button key={job.id+row.sourceOrderId} type="button" className="text-link" onClick={()=>setId(row.sourceOrderId)}>{job.lineId} · {row.sourceSnapshot.doNo} ({blocked.get(row.sourceOrderId)})</button>)}
    {id&&<SourceOrderDetails orderId={id} onClose={()=>setId('')} returnLabel="Back to planning"/>}</div>;
}

function LineRow({ ticks, line, start, end, hours, settings, activeId, selectedId, onOpen, onAdd, canEdit, now }: {
  ticks:number[]; line: LineSchedule; start: number; end: number; hours: number; settings: Settings;
  now: number;
  activeId: string | null; selectedId: string | null;
  onOpen: (id: string) => void; onAdd: (lineId?: LineId) => void; canEdit: boolean;
}) {
  const { setNodeRef } = useDroppable({ id: `hplan-line-${line.lineId}`, data: { lineId: line.lineId } });
  const { setNodeRef: labelRef } = useDroppable({ id: `hplan-label-${line.lineId}`, data: { lineId: line.lineId } });
  const { over } = useDndContext();
  const isTarget = Boolean(activeId && over?.data.current?.lineId === line.lineId);
  const hasVisibleProduction = line.jobs.some(job => job.segments.some(segment => segment.kind === 'production' && segment.end > start && segment.start < end));
  return <>
    <div ref={labelRef} data-line-label={line.lineId} className={`hplan-line-label ${line.workingWindow.source === 'override' ? 'has-hours-override' : ''} ${isTarget ? 'is-over' : ''}`}><div><strong>{line.lineId}</strong>{canEdit&&<button type="button" onClick={() => onAdd(line.lineId)} aria-label={`Add production to ${line.lineId}`}><Plus size={15}/></button>}</div><span>{numberLabel(line.plannedMt)} MT</span><small>{line.utilisation === null ? '—' : `${numberLabel(line.utilisation * 100, 0)}% planned`}</small>{line.workingWindow.source === 'override' && <small className="hplan-hours-override" title="Working-hours exception for this date">{line.workingWindow.end === line.workingWindow.start ? 'Closed · exception' : `${timeLabel(line.workingWindow.start)}–${timeLabel(line.workingWindow.end)} · exception`}</small>}</div>
    <div ref={setNodeRef} data-line-id={line.lineId} className={`hplan-track ${isTarget ? 'is-over' : ''}`} aria-label={`${line.lineId} timeline`}>
      <PlanningNow now={now} start={start} end={end}/>
      {ticks.map(hour => <span key={hour} className={`hplan-gridline ${hour > 0 && hour % 24 === 0 ? 'day-boundary' : ''}`} style={{ left: `${hour / hours * 100}%` }}/>) }
      {nonWorkingWindows(settings,line.lineId,start,end).map(interval => <BackgroundInterval key={`off-${interval.start}`} className="hplan-off-hours" interval={interval} start={start} end={end} title="Outside available hours"/>)}
      {settings.downtime.filter(item => item.lineId === line.lineId || item.lineId === 'all').map(item => <BackgroundInterval key={item.id} className="hplan-downtime" interval={downtimeRange(item, getWorkingHoursForDate(settings,item.date,line.lineId).dayStart)} start={start} end={end} title={`Unavailable · ${item.reason}`}/>) }
      {line.jobs.map(job => <JobSegments key={job.id} job={job} start={start} end={end} activeId={activeId} selected={selectedId === job.id} onOpen={() => onOpen(job.id)}/>) }
      {canEdit&&!activeId&&<GapButtons line={line} start={start} end={end} now={now}/>}
      {!hasVisibleProduction && canEdit && <button type="button" className="hplan-empty" onClick={() => onAdd(line.lineId)}><Plus size={17}/>Add to {line.lineId}</button>}
      {isTarget && <span className="hplan-append">Drop here · {line.lineId}</span>}
    </div>
  </>;
}

function BackgroundInterval({ interval, start, end, className, title }: { interval: { start: number; end: number }; start: number; end: number; className: string; title: string }) {
  const clippedStart = Math.max(start, interval.start);
  const clippedEnd = Math.min(end, interval.end);
  if (clippedEnd <= clippedStart) return null;
  return <span className={className} style={intervalStyle(clippedStart, clippedEnd, start, end)} title={title}/>;
}

function JobSegments({ job, start, end, activeId, selected, onOpen }: { job: ScheduledJob; start: number; end: number; activeId: string | null; selected: boolean; onOpen: () => void }) {
  const visible = job.segments.filter(segment => segment.end > start && segment.start < end);
  const firstProduction = visible.findIndex(segment => segment.kind === 'production');
  return <>{visible.map((segment, index) => segment.kind === 'changeover'
    ? <ChangeoverSegment key={`${segment.start}-${index}`} segment={segment} job={job} start={start} end={end} onOpen={onOpen}/>
    : <ProductionSegment key={`${segment.start}-${index}`} segment={segment} job={job} start={start} end={end} primary={index === firstProduction} activeId={activeId} selected={selected} onOpen={onOpen}/>)}</>;
}

function ProductionSegment({ segment, job, start, end, primary, activeId, selected, onOpen }: {
  segment: ScheduleSegment; job: ScheduledJob; start: number; end: number; primary: boolean;
  activeId: string | null; selected: boolean; onOpen: () => void;
}) {
  const orders=useContext(TimelineOrders);
  const { jobs: productionProgress, stale: progressStale } = useLiveProduction();
  const progress = productionProgress.get(job.id);
  const received = progress && progress.actualTotal !== null ? receiptProgressLabel(progress) : null;
  const locked = orders.disabled||!isTransferableOrderBatch(job);
  const allocations = getJobSourceAllocations(job);
  const { attributes, listeners, setNodeRef: dragRef } = useDraggable({
    id: primary ? job.id : `hplan-segment-${job.id}-${segment.start}`,
    disabled: locked,
    data: { kind:'batch',lineId: job.lineId, jobId: job.id, date: job.date },
  });
  const { setNodeRef: dropRef, isOver } = useDroppable({
    id: primary ? `hplan-before-${job.id}` : `hplan-before-segment-${job.id}-${segment.start}`,
    data: { lineId: job.lineId, beforeId: job.id, date: job.date },
  });
  const clippedStart = Math.max(start, segment.start);
  const clippedEnd = Math.min(end, segment.end);
  const paused = isJobPaused(job);
  const status = job.issue ? 'issue' : paused ? 'paused' : job.status;
  const dates=useIssueDates();
  const changes=issueChanges(job,dates);
  const purpose = batchPurpose(job,orders.metadata,dates);
  const late=!!purpose.issueDate&&(job.status==='running'||job.status==='pending')&&job.plannedEnd!=null&&job.plannedEnd>Date.parse(purpose.issueDate+'T00:00:00+08:00')+86400000;
  const changedText=changes.length?' · Issue Date changed: '+changes.map(c=>c.doNo+' '+c.before+' → '+c.after).join(', ')+(late?' · Late':''):late?' · Late':'';
  const detail = `${productLabel(job)} · ${numberLabel(job.quantityMt)} MT · ${purposeText(purpose)}${changedText} · ${timeLabel(segment.start)}–${timeLabel(segment.end)} · ${job.issue ? `Issue: ${job.issue.reason}` : paused ? 'Paused' : job.status}${received ? ` · ${received} received${progressStale ? ', last known' : ''}` : ''}`;
  const insert=isOver&&activeId&&activeId!==job.id;
  const {active:dragged}=useDndContext();
  const sourceJob=useWorkspace().state.jobs.find(candidate=>candidate.id===activeId);
  const orderDrop=insert&&orders.active?.kind==='order';
  const accepts=sourceJob&&isTransferableOrderBatch(sourceJob)&&!locked&&getOrderTransferBatchIdentity(sourceJob)===getOrderTransferBatchIdentity(job);
  const {mark}=usePlanFinder();
  const preview=usePlanningCardPreview(job,!!activeId,orders.metadata,dates);
  return <div ref={node => {dragRef(node);dropRef(node);preview.anchor.current=node;}} {...preview.events} data-job-id={primary ? job.id : undefined} data-production-job={job.id} data-pinned={job.positionLocked} data-found={mark(job.id)} data-draggable={!locked} className={`hplan-card ${status} ${late?'date-late':changes.length?'date-revised':''} ${allocations.length ? 'with-order-tiles' : ''} ${allocations.length > 1 ? 'has-order-count' : ''} ${selected ? 'selected' : ''} ${activeId===job.id&&!dragged?.data.current?.sourceOrderId ? 'dragging' : ''} ${insert ? orderDrop?accepts?'order-drop-valid':'order-drop-invalid':'drop-before' : ''} ${segment.end > end ? 'clipped-end' : ''}`} style={intervalStyle(clippedStart, clippedEnd, start, end)}>
    <button type="button" className="hplan-card-open" {...(!locked?attributes:{})} {...(!locked?listeners:{})} onClick={()=>{preview.close();onOpen();}} title={purposeText(purpose)+changedText} aria-describedby={[!locked?attributes['aria-describedby']:undefined,preview.descriptionId].filter(Boolean).join(' ')||undefined} aria-label={`Open ${productLabel(job)} on ${job.lineId}${primary?'':' continued segment'}`} aria-description={`${detail}. ${locked?'This production plan is locked.':'Drag anywhere on this card to move it. On touch screens, hold briefly then drag. Enter opens details; Space starts a keyboard move.'}`}/>
    <div className="hplan-card-content" aria-hidden="true"><strong className="hplan-code-short">{productLabel(job)}</strong><strong className="hplan-code-full">{productLabel(job)}</strong><span className="hplan-quantity">{numberLabel(job.quantityMt)} MT<small className="hplan-packaging">{job.mode === 'bags' ? 'Bags' : 'Bulk'}</small></span><span className="hplan-time">{timeLabel(segment.start)}–{timeLabel(segment.end)}</span><span className="hplan-state" title={received ? `${received} received${progressStale ? ' · last known' : ''}` : undefined}>{job.issue ? <AlertTriangle size={12}/> : locked ? <LockKeyhole size={11}/> : null}{job.issue ? 'Issue' + (paused ? ' · Paused' : '') : paused ? 'Paused' : job.status === 'running' ? 'Running' : job.status === 'completed' ? 'Completed' : primary ? 'Not started' : 'Continued'}{received && <span className="hplan-receipt-label"> · {received}{progressStale ? ' · last known' : ''}</span>}</span></div>
    <BatchPurpose job={job} metadata={orders.metadata} timeline/>
    {allocations.length > 0 && <button type="button" className="hplan-order-count" title="View orders and move to another PM" aria-label={`View ${allocations.length} orders in ${productLabel(job)} on ${job.lineId}`} onClick={()=>orders.showOrders(job.id)}>{allocations.length}<span>{allocations.length===1?' order':' orders'}</span></button>}
    {allocations.length>0&&<div className="hplan-order-strip" aria-label={`Order cards in ${productLabel(job)} on ${job.lineId}`} tabIndex={0}>{allocations.map(allocation=>{const source=allocation.sourceSnapshot,current=orders.metadata[allocation.sourceOrderId];return <OrderTile key={allocation.sourceOrderId} job={job} allocation={allocation} customer={source.shipToParty||source.soldToParty||current?.shipToParty||current?.soldToParty||'Customer not recorded'} dueDate={((job.status==='pending'||job.status==='running')&&dates.get(allocation.sourceOrderId))||source.deliveryDate||current?.deliveryDate} disabled={locked} active={orders.active} compact segmentKey={String(segment.start)} onOpen={onOpen} onMove={()=>orders.openMove(job.id,allocation.sourceOrderId)}/>;})}</div>}
    {received && progress && <span className="hplan-receipt-meter" aria-hidden="true"><i style={{width:`${progress.plannedTotal > 0 ? Math.max(0,Math.min(100,(progress.actualTotal ?? 0)/progress.plannedTotal*100)) : 0}%`}}/></span>}
    {!locked && <span className="hplan-drag-handle" aria-hidden="true"><GripVertical size={15}/></span>}
    {insert && <span className={`hplan-insert ${orderDrop&&!accepts?'invalid':''}`}>{orderDrop?accepts?'Combine order':'Incompatible batch':'Insert'}</span>}
    {preview.preview}
  </div>;
}

function ChangeoverSegment({ segment, job, start, end, onOpen }: { segment: ScheduleSegment; job: ScheduledJob; start: number; end: number; onOpen: () => void }) {
  const clippedStart = Math.max(start, segment.start);
  const clippedEnd = Math.min(end, segment.end);
  const detail=`Changeover / line clean-up before ${productLabel(job)} on ${job.lineId} · ${durationLabel((segment.end - segment.start) / 60_000)}`;
  return <button type="button" className="hplan-changeover" style={intervalStyle(clippedStart, clippedEnd, start, end)} onClick={onOpen} aria-label={detail} title={detail}/>;
}

function intervalStyle(intervalStart: number, intervalEnd: number, start: number, end: number) {
  const span = end - start;
  return { left: `${(intervalStart - start) / span * 100}%`, width: `${(intervalEnd - intervalStart) / span * 100}%` };
}

function getTicks(hours: number,scale=1) {
  const visible=hours/scale;
  const interval = visible <= 4 ? 0.5 : visible <= 8 ? 1 : visible <= 24 ? 3 : visible <= 48 ? 6 : 12;
  const ticks = Array.from({ length: Math.floor(hours / interval) + 1 }, (_, index) => index * interval);
  if(ticks.at(-1)!==hours){
    if(ticks.length>1 && hours - ticks[ticks.length-1] < interval*0.55)ticks.pop();
    ticks.push(hours);
  }
  return ticks;
}

function plannedEnds(jobs: ScheduledJob[]) {
  return new Map(jobs.map(job => [job.id, job.plannedEnd]));
}
