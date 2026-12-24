import type {Job} from './types';

export type VersionInfo={revision:number;at:string;actor:string;action:string;count:number};
export type CardSnapshot={job:Job;start:number|null;end:number|null};
export type VersionPreview={revision:number;versions:VersionInfo[];changes:VersionChange[];blocked:string;target:number|null};
export type VersionChange={before?:CardSnapshot;after?:CardSnapshot};

import {isDeepStrictEqual} from 'node:util';
export function comparable(job:Job){
  const {updatedAt,...data}=job;
  return data;
}
export function changes(before:CardSnapshot[],after:CardSnapshot[]):VersionChange[]{
  const left=new Map(before.map(r=>[r.job.id,r])),right=new Map(after.map(r=>[r.job.id,r]));
  const result:VersionChange[]=[];
  for(const id of new Set([...left.keys(),...right.keys()])){
    const a=left.get(id),b=right.get(id);
    if(!a||!b||a.start!==b.start||a.end!==b.end||!isDeepStrictEqual(comparable(a.job),comparable(b.job)))result.push({before:a,after:b});
  }
  return result;
}
