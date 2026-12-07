import { describe, it, expect } from 'vitest';
import { createEmptyState } from './defaults';
import { createJob, startJob, pauseJob, resumeJob, completeJob, correctActualTimes } from './engine';
import { parseCommand } from './commands';

const at=(time:string)=>`2026-12-07T${time}:00+08:00`;
function running(){
 const state=createJob(createEmptyState(),{date:'2026-12-07',lineId:'PM1',orderNo:'FICTION-TIME',productCode:'5999',description:'Fictional test',mode:'bulk',bagCount:null,quantityMt:1,bin:'',remarks:''});
 return startJob(state,state.jobs[0].id,at('08:00'));
}
describe('actual-time correction constraints',()=>{
 it('requires a reason while permitting a running start-only command',()=>{
  expect(parseCommand({type:'job.correctActualTimes',jobId:'fiction',actualStart:at('07:30'),reason:'Late Start'})).not.toHaveProperty('actualEnd');
  expect(()=>parseCommand({type:'job.correctActualTimes',jobId:'fiction',actualStart:at('07:30')})).toThrow();
 });
 it('retains pauses and locked plans, rejects pause truncation and same-PM actual overlap',()=>{
  let state=running();const id=state.jobs[0].id;
  state=pauseJob(state,id,'Fictional stop',at('08:15'));state=resumeJob(state,id,at('08:30'));state=completeJob(state,id,1,'',at('09:00'));
  const corrected=correctActualTimes(state,id,at('07:30'),at('09:15'),'Late record',at('10:00'));
  expect(corrected.jobs[0].pauseIntervals).toEqual(state.jobs[0].pauseIntervals);expect(corrected.jobs[0].lockedSegments).toEqual(state.jobs[0].lockedSegments);
  expect(()=>correctActualTimes(state,id,at('08:20'),at('09:00'),'Bad pause',at('10:00'))).toThrow(/pauses/);
  const other={...state.jobs[0],id:'other',actualStart:at('09:00'),actualEnd:at('09:30')};
  expect(()=>correctActualTimes({...state,jobs:[...state.jobs,other]},id,at('07:30'),at('09:15'),'Overlap',at('10:00'))).toThrow(/overlaps/);
  expect(correctActualTimes({...state,jobs:[...state.jobs,{...other,lineId:'PM2'}]},id,at('07:30'),at('09:15'),'Other line',at('10:00')).jobs[0].actualEnd).toBe(new Date(at('09:15')).toISOString());
 });
});
