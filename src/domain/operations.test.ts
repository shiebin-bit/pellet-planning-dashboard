import {describe,it,expect} from 'vitest';
import {createEmptyState} from './defaults';
import {freeSlots,gapPlacement} from './gaps';
import {getBoard,createJob,moveJob,getScheduledJobs,cancelJob,setPositionLock,startJob} from './engine';
import {validateWorkspaceBackup} from './backup';
import {optimise} from './reoptimise';
import {parsePaste} from './pasteOrders';
import {dailyPerformance,pareto} from './productionCharts';
import {performanceReport} from './performance';
import type {Job} from './types';

const date='2027-01-01',now='2026-12-31T20:00:00.000Z';
it('fills only a free interval without crossing downtime or moving the next locked job',()=>{
  const state=sample();
  const board=getBoard(state,date);
  const pinned=setPositionLock(state,state.jobs[2].id,true,now);
  const opening={...pinned,jobs:[pinned.jobs[2]]};
  opening.settings.downtime=[{id:'stop',lineId:'PM1',date,start:'08:00',end:'08:30',reason:'Maintenance'}];
  const slots=freeSlots(opening.settings,date,getBoard(opening,date).lines[0],Date.parse(now));
  expect(slots[0]).toMatchObject({start:board.start,end:board.start+3600000});
  expect(slots[1].start).toBe(board.start+5400000);
  const place=gapPlacement(opening,slots[0]);
  const inserted=place(state.jobs[0])!;
  expect(inserted.placed.plannedEnd).toBe(slots[0].end);
  expect(getScheduledJobs({...opening,jobs:inserted.jobs}).find(j=>j.id===pinned.jobs[2].id)?.segments).toEqual(pinned.jobs[2].lockedSegments);
  expect(place({...state.jobs[0],quantityMt:11})).toBeNull();
  expect(freeSlots(opening.settings,date,getBoard(opening,date).lines[0],board.end)).toEqual([]);
});

it('keeps unrecorded output distinct from zero and ranks downtime by minutes',()=>{
  const state=sample();
  const days=dailyPerformance(state,'2026-12-31',date);
  expect(days.map(d=>d.actual)).toEqual([null,null]);
  expect(days[1].utilisation[0]).toBeCloseTo(3/12);
  const stops=pareto([{reason:'Brief',minutes:20,count:10},{reason:'Long',minutes:80,count:1}]);
  expect(stops.map(r=>[r.reason,r.cumulative])).toEqual([['Long',.8],['Brief',1]]);
});

function sample(){
  let state=createEmptyState();
  state.settings.rates={PM1:10,PM2:10,PM3:10,PM4:10};
  for(const orderNo of ['ONE','TWO','THREE'])state=createJob(state,{date,lineId:'PM1',orderNo,productCode:'5220',
    description:'FS 5220',bin:'A',mode:'bulk',bagCount:null,quantityMt:10,remarks:''});
  return state;
}
describe('position locks and re-optimisation',()=>{
  it('protects a slot across changes, restoration, and the first start',()=>{
    const state=sample(),[first,second]=state.jobs;
    const pinned=setPositionLock(state,second.id,true,now);
    const saved=validateWorkspaceBackup(JSON.parse(JSON.stringify(pinned)));
    const changed=moveJob(saved,first.id,'PM2',undefined,now);
    const lock=saved.jobs[1].lockedSegments!;
    expect(getScheduledJobs(changed).find(j=>j.id===second.id)?.segments).toEqual(lock);
    expect(()=>moveJob(changed,second.id,'PM3')).toThrow(/Unlock/);
    expect(()=>cancelJob(changed,second.id)).toThrow(/Unlock/);
    expect(()=>validateWorkspaceBackup({...saved,settings:{...saved.settings,downtime:[
      {id:'stop',lineId:'PM1',date,start:'08:05',end:'08:30',reason:'Test stop'}]}})).toThrow(/locked position/);
    const started=validateWorkspaceBackup(startJob(saved,second.id,now));
    expect(started.jobs[1].positionLocked).toBeUndefined();
    expect(started.jobs[1].lockedSegments).toEqual(lock);
    expect(setPositionLock(saved,second.id,false,now).jobs[1].lockedSegments).toBeUndefined();
  });
  it('improves the finish without touching locked work, stops, identities or quantity',()=>{
    const state=sample();
    state.settings.downtime=[{id:'stop',lineId:'PM2',date,start:'07:00',end:'19:00',reason:'Maintenance'}];
    const pinned=setPositionLock(state,state.jobs[0].id,true,now);
    const result=optimise(pinned,date,now,new Set(),new Map());
    expect(result.after.finish!).toBeLessThan(result.before.finish!);
    expect(result.changes.some(j=>j.to==='PM2'||j.id===state.jobs[0].id)).toBe(false);
    expect(result.jobs.map(j=>[j.id,j.quantityMt])).toEqual(state.jobs.map(j=>[j.id,j.quantityMt]));
    expect(optimise(pinned,date,now,new Set(pinned.jobs.map(j=>j.id)),new Map()).changes).toEqual([]);
    expect(optimise(pinned,date,'2027-01-01T12:00:00Z',new Set(),new Map()).changes).toEqual([]);
  });
});
it('checks exact product, date, batch duplicates, unit and bag integrity',()=>{
  const items=[{itemId:'a',description:'FS 5220M',materialCode:'full-code',unit:'Bags' as const,bagWeightKg:50 as const,
    strategy:null,targetQuantity:null,defaultExtra:null,needsReview:false}];
  const rows=parsePaste('Customer\tProduct\tQuantity\tUnit\tIssue Date\nA\t5220m\t20\tBags\t23 Jan\tD1\nB\tfull-code\t20.5\tBags\t23/01/2027\td1\nC\t5220\t1\tMT\t31/02/2027',items,[],date,'Manual',true);
  expect(rows[0].errors).toEqual({});
  expect(rows[0].command.issueDate).toBe('2027-01-23');
  expect(Object.keys(rows[1].errors)).toEqual(['2','5']);
  expect(Object.keys(rows[2].errors)).toEqual(['1','4']);
});
it('weights actual rates by net minutes and counts overlapping pauses and stops only once',()=>{
  const state=sample();
  const j:Job={...state.jobs[0],status:'completed',actualQuantityMt:15,actualStart:'2027-01-01T07:00:00+08:00',actualEnd:'2027-01-01T09:00:00+08:00',
    pauseIntervals:[{pausedAt:'2027-01-01T08:00:00+08:00',resumedAt:'2027-01-01T08:30:00+08:00',reason:'Stop'}]};
  state.settings.downtime=[{id:'test',date,lineId:'PM1',start:'08:20',end:'08:40',reason:'Test'}];
  const report=performanceReport([j,{...j,id:'brief',actualEnd:'2027-01-01T07:00:03+08:00',pauseIntervals:[]}],state.settings,date,date,date,Date.parse('2027-01-01T03:00:00Z'));
  expect(report.lines[0]).toMatchObject({actual:30,rate:10,downtime:40,suggestion:null,runs:1});
  expect(report.lines[1].actual).toBeNull();
});
