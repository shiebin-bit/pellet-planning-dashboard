import {expect,it} from 'vitest';
import {delayedQueue, liveEstimate} from './linePace';
import type {ScheduledJob} from './types';
import type {JobProductionProgress} from './productionProgress';

it('absorbs a delay across gaps and counts split orders once',()=>{
  const job=(id:string,start:number)=>({status:'pending',sourceOrderId:id,plannedStart:start,plannedEnd:start+20,segments:[]}) as unknown as ScheduledJob;
  const queue=[job('a',10),job('a',30),job('b',65)];
  expect(delayedQueue(10,queue)).toEqual({orders:0,batches:0});
  expect(delayedQueue(15,queue)).toEqual({orders:1,batches:2});
  expect(delayedQueue(30,queue)).toEqual({orders:2,batches:3});
});

it('suppresses stale, paused and disconnected forecasts',()=>{
  const now=Date.parse('2030-01-02T10:00:00Z');
  const progress={status:'running',samples:[{sampledAt:new Date(now).toISOString(),trustworthy:true}],estimate:{status:'ahead'}} as JobProductionProgress;
  expect(liveEstimate(progress,now,false)?.status).toBe('ahead');
  expect(liveEstimate(progress,now+21*60000,false)).toBeNull();
  expect(liveEstimate(progress,now,true)).toBeNull();
  expect(liveEstimate({...progress,paused:true},now,false)).toBeNull();
});
