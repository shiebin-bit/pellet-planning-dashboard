import type { AppState,Job,LineId } from './types';
import { getScheduledJobs, getShiftWindow, getWorkingHoursForDate, updateJob } from './engine';
import { getJobSourceAllocations, isTransferableOrderBatch } from './jobSources';

export type IssueDates = Map<string,string>;
export function issueChanges(job:Job, dates:IssueDates) {
  if(job.status!=='pending'&&job.status!=='running')return [];
  return getJobSourceAllocations(job).flatMap(a=>{
    const before=a.sourceSnapshot.deliveryDate, after=dates.get(a.sourceOrderId);
    return before && after && before!==after ? [{before,after,doNo:a.sourceSnapshot.doNo}] : [];
  });
}

export function reviewPlacement(state:AppState, job:Job, date:string, lineId:LineId, now:number) {
  if(!isTransferableOrderBatch(job)||job.continuationPlan) throw new Error('Started or recorded batches stay on their existing PM and date.');
  const changed=date!==job.date||lineId!==job.lineId;
  if(!changed)return {state,job:getScheduledJobs(state).find(j=>j.id===job.id)!};
  const hours=getWorkingHoursForDate(state.settings,date,lineId);
  if(!hours.availableHours)throw new Error('The selected PM is closed on this date.');
  const shift=getShiftWindow(hours,date);
  const floor=Math.max(shift.start,now,!job.calendarManagedRelease&&job.notBefore?Date.parse(job.notBefore):0);
  if(floor>=shift.end)throw new Error('No remaining shift time on this PM and date.');
  const sequence=1+state.jobs.reduce((n,j)=>j.lineId===lineId&&j.date===date?Math.max(n,j.sequence):n,0);
  const jobs=state.jobs.map(j=>j.id===job.id?{...j,sequence}:j);
  const next=updateJob({...state,jobs},job.id,{date,lineId,notBefore:new Date(floor).toISOString()});
  const schedule=getScheduledJobs(next);
  const placed=schedule.find(j=>j.id===job.id)!;
  if(placed.plannedStart==null||placed.plannedEnd==null||placed.plannedEnd>shift.end)throw new Error('The whole batch does not fit this shift. Choose another date or PM.');
  const original=new Map(getScheduledJobs(state).map(j=>[j.id,j]));
  for(const other of schedule){
    if(other.id===job.id||other.status==='cancelled')continue;
    const old=original.get(other.id)!;
    if(other.plannedEnd!==old.plannedEnd||other.plannedStart!==old.plannedStart){
      if(other.status!=='pending'||other.lineId!==job.lineId||other.date!==job.date||(other.plannedEnd??0)>(old.plannedEnd??0))
        throw new Error('This change would displace another scheduled batch. Choose another PM or date.');
    }
  }
  return {state:next,job:placed};
}
