import type pg from 'pg';
import {isDeepStrictEqual} from 'node:util';
import type {AppState,Job} from '../src/domain/types';
import {getScheduledJobs} from '../src/domain/engine';
import {changes,comparable,type CardSnapshot,type VersionInfo,type VersionPreview} from '../src/domain/versionHistory';
import {getJobSourceAllocations} from '../src/domain/jobSources';
import {validateWorkspaceBackup} from '../src/domain/backup';
import {orderProgressInTransaction,validateInventoryJobs} from './inventory';
import {ApiError} from './errors';

function snapshots(state:AppState){
  const days=new Map<string,CardSnapshot[]>();
  const schedule=new Map(getScheduledJobs(state).map(j=>[j.id,j]));
  for(const job of state.jobs){
    if(job.status==='cancelled')continue;
    const plan=schedule.get(job.id);
    if(!days.has(job.date))days.set(job.date,[]);
    days.get(job.date)!.push({job,start:plan?.plannedStart??null,end:plan?.plannedEnd??null});
  }
  return days;
}

export async function recordVersions(client:pg.PoolClient,old:AppState,next:AppState,revision:number,actor:string,action:string,at:string){
  if(['workspace.restore','workspace.resetDemo','workspace.clearBusinessData'].includes(action)){
    await client.query('DELETE FROM planning_versions WHERE workspace_id=1');return;
  }
  if(isDeepStrictEqual(old.jobs,next.jobs)&&isDeepStrictEqual(old.settings,next.settings))return;
  const before=snapshots(old),after=snapshots(next);
  for(const date of new Set([...before.keys(),...after.keys()])){
    const a=before.get(date)??[],b=after.get(date)??[];
    if(!changes(a,b).length)continue;
    await client.query(`INSERT INTO planning_versions(workspace_id,plan_date,revision,saved_at,actor,action,cards)
      SELECT 1,$1::date,$2::bigint,$3::timestamptz,'System','Starting plan',$4::jsonb
      WHERE NOT EXISTS (SELECT 1 FROM planning_versions WHERE workspace_id=1 AND plan_date=$1)`,[date,revision-1,at,JSON.stringify(a)]);
    await client.query('INSERT INTO planning_versions VALUES(1,$1,$2,$3,$4,$5,$6::jsonb)',[date,revision,at,actor,action,JSON.stringify(b)]);
    await client.query(`DELETE FROM planning_versions WHERE workspace_id=1 AND plan_date=$1 AND revision IN
      (SELECT revision FROM planning_versions WHERE workspace_id=1 AND plan_date=$1 ORDER BY revision DESC OFFSET 30)`,[date]);
  }
}

function protectedCard(j:Job,posted:Set<string>){
  return !['pending','cancelled'].includes(j.status)||!!(posted.has(j.id)||j.issue||j.positionLocked||j.lockedSegments?.length||
    j.continuationPlan||j.actualStart||j.actualEnd||j.actualQuantityMt!=null||j.pauseIntervals?.length);
}

async function candidate(client:pg.PoolClient,state:AppState,date:string,rows:CardSnapshot[],now:string){
  const posted=new Set((await client.query<{job_id:string}>('SELECT DISTINCT job_id FROM inventory_ledger WHERE job_id IS NOT NULL')).rows.map(r=>r.job_id));
  const targets=new Map(rows.map(r=>[r.job.id,r.job]));
  const touched=new Set<string>();
  const jobs=state.jobs.map(j=>{
    const previous=targets.get(j.id);
    if(j.date!==date){
      if(previous&&j.status==='pending')throw new Error('A batch moved to another date. Review it before restoring this day.');
      return j;
    }
    if(protectedCard(j,posted))return j;
    if(previous&&(previous.status!=='pending'||previous.actualStart||previous.issue||previous.continuationPlan))return j;
    if(!previous&&j.status==='cancelled')return j;
    if(previous&&isDeepStrictEqual(comparable(j),comparable(previous)))return j;
    touched.add(j.id);
    if(!previous)return {...j,status:'cancelled' as const,updatedAt:now};
    return {...previous,updatedAt:now};
  });
  if(!touched.size)throw new Error('No eligible unstarted cards would change.');
  const next=validateWorkspaceBackup({...state,jobs});
  const original=new Map(getScheduledJobs(state).map(j=>[j.id,j.segments]));
  for(const j of getScheduledJobs(next)){
    if((j.date!==date||protectedCard(j,posted))&&!isDeepStrictEqual(j.segments,original.get(j.id)))
      throw new Error('This version would move protected work or a batch on another date.');
  }
  const balances=new Map((await orderProgressInTransaction(client,state)).orders.map(o=>[o.sourceOrderId,o]));
  const delta=new Map<string,number>();
  for(const [group,sign] of [[state.jobs,-1],[next.jobs,1]] as const)for(const job of group){
    if(!touched.has(job.id)||job.status!=='pending')continue;
    for(const a of getJobSourceAllocations(job)){
      const o=balances.get(a.sourceOrderId);
      if(sign===1&&(!o||o.version!==a.sourceOrderVersion||o.needsReview||o.historicalStatus!=='pending'||o.planningControl!=='active'))
        throw new Error('An order changed, is unavailable or needs review. Check '+a.sourceSnapshot.doNo+'.');
      delta.set(a.sourceOrderId,(delta.get(a.sourceOrderId)??0)+sign*a.plannedQuantity);
    }
  }
  for(const [id,n] of delta)if(n>(balances.get(id)?.netToPlan??0)+1e-7)throw new Error('Restoring would over-plan '+balances.get(id)?.doNo+'. Check stock and other batches.');
  await validateInventoryJobs(client,next);
  return next;
}

export async function versionReview(client:pg.PoolClient,current:{state:AppState;revision:number},date:string,target?:number,base?:number,now=new Date().toISOString()){
  const versions=(await client.query<VersionInfo>(`SELECT revision::int,saved_at AS at,actor,action,jsonb_array_length(cards) AS count
    FROM planning_versions WHERE workspace_id=1 AND plan_date=$1 ORDER BY revision DESC`,[date])).rows;
  const selected=target??versions[1]?.revision??null;
  const preview:VersionPreview={revision:current.revision,versions,target:selected,changes:[],blocked:''};
  if(selected===null)return {preview};
  async function read(n:number){
    const result=await client.query<{cards:CardSnapshot[]}>('SELECT cards FROM planning_versions WHERE workspace_id=1 AND plan_date=$1 AND revision=$2',[date,n]);
    if(!result.rowCount)throw new ApiError(409,'VERSION_EXPIRED','This version is no longer available.');
    return result.rows[0].cards;
  }
  const saved=await read(selected);
  if(base!==undefined){
    preview.changes=changes(await read(base),saved);
    preview.blocked='Select Current plan on the left to preview a restore.';
    return {preview};
  }
  const before=snapshots(current.state).get(date)??[];
  try{
    const next=await candidate(client,current.state,date,saved,now);
    preview.changes=changes(before,snapshots(next).get(date)??[]);
    return {preview,next};
  }catch(e){
    if(e instanceof Error&&'severity' in e)throw e;
    preview.changes=changes(before,saved);
    preview.blocked=(e as Error).message;
    return {preview};
  }
}
