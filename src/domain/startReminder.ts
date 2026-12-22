import type {LineSchedule,ScheduledJob,Settings} from './types';
import {getWorkingHoursForDate} from './engine';
import {downtimeRange,durationLabel} from '../lib/format';

export function lineStops(settings:Settings,day:string,lineId:LineSchedule['lineId']){
  const {dayStart}=getWorkingHoursForDate(settings,day,lineId);
  return settings.downtime.filter(d=>d.date===day&&(d.lineId==='all'||d.lineId===lineId))
    .map(d=>({...downtimeRange(d,dayStart),reason:d.reason}));
}
export function startReminder(line:LineSchedule,settings:Settings,day:string,now:number,next?:ScheduledJob){
  const w=line.workingWindow;
  if(now<w.start||now>=w.end)return null;
  const stop=lineStops(settings,day,line.lineId).find(d=>d.start<=now&&now<d.end);
  if(stop)return {kind:'stop',text:'Scheduled downtime · '+stop.reason} as const;
  if(!next||next.plannedStart===null)return null;
  const minutes=Math.floor((now-next.plannedStart)/60000);
  if(minutes<=0)return {kind:'waiting',text:minutes<0?'Starts in '+durationLabel(-minutes):'Due to start now'} as const;
  return {kind:minutes>=30?'urgent':'overdue',text:'Start overdue · '+durationLabel(minutes)} as const;
}
