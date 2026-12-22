import {it,expect} from 'vitest';
import {createEmptyState} from './defaults';
import {createJob,getBoard} from './engine';
import {startReminder} from './startReminder';
import {parseCommand,executeCommand} from './commands';

const day='2030-01-10';
function setup(){
  const state=createEmptyState();
  state.settings.dayStart='19:00';
  state.settings.availableHours=12;
  return createJob(state,{date:day,lineId:'PM1',mode:'bulk',orderNo:'QA',productCode:'5220',description:'QA feed',quantityMt:5,bagCount:null,bin:'',remarks:''});
}
it('uses the PM shift across midnight, including downtime and the 30-minute threshold',()=>{
  const state=setup();
  const line=getBoard(state,day).lines[0];
  const next=line.jobs[0];
  const start=next.plannedStart!;
  const check=(minutes:number)=>startReminder(line,state.settings,day,start+minutes*60000,next)?.kind;
  expect(check(-1)).toBeUndefined();
  expect(check(0)).toBe('waiting');
  expect(check(1)).toBe('overdue');
  expect(check(29)).toBe('overdue');
  expect(check(30)).toBe('urgent');
  state.settings.downtime=[{id:'x',date:day,lineId:'all',start:'00:00',end:'01:00',reason:'Test stop'}];
  expect(check(310)).toBe('stop');
  expect(check(380)).toBe('urgent');
  expect(check(730)).toBeUndefined();
});
it('records a missed start with a required reason and keeps the server audit timestamp',()=>{
  const state=setup();
  const actualStart='2030-01-10T11:30:00.000Z', nowIso='2030-01-10T12:00:00.000Z';
  const cmd={type:'job.startEarlier',jobId:state.jobs[0].id,actualStart,reason:'Entered after line check'};
  const result=executeCommand(state,parseCommand(cmd),{nowIso});
  expect(result.jobs[0]).toMatchObject({status:'running',actualStart,updatedAt:nowIso});
  expect(result.events.slice(-2).map(e=>e.type)).toEqual(['job.started','job.actualTimesCorrected']);
  expect(()=>parseCommand({...cmd,reason:' '})).toThrow();
  expect(()=>executeCommand(state,parseCommand({...cmd,actualStart:nowIso}),{nowIso})).toThrow();
  expect(state.jobs[0].status).toBe('pending');
});
