import { useState } from 'react';
import './Density.css';

export type Density = 'comfortable' | 'compact';
const key='millplan-ui.density.v1';
export const densityEvent='millplan-density-change';
export function currentDensity(): Density {
  return document.documentElement.dataset.layout==='compact'?'compact':'comfortable';
}
try { document.documentElement.dataset.layout=localStorage.getItem(key)==='compact'?'compact':'comfortable'; }
catch { /* The default layout also works without storage. */ }

export function DensityControl(){
  const [value,setValue]=useState(currentDensity);
  const [failed,setFailed]=useState(false);
  function apply(choice:Density){
    setValue(choice);
    document.documentElement.dataset.layout=choice;
    setFailed(false);
    try {
      localStorage.setItem(key,choice);
      for(const name of ['orders','stock','daily-stock','history']) {
        const id='millplan-ui.table-display.v1.'+name;
        const raw=localStorage.getItem(id);
        if(!raw) continue;
        let hidden:unknown=[];
        try { hidden=JSON.parse(raw).hidden; } catch { /* Ignore malformed local preferences. */ }
        localStorage.setItem(id,JSON.stringify({density:choice,hidden:Array.isArray(hidden)?hidden:[]}));
      }
    } catch {setFailed(true);}
    window.dispatchEvent(new Event(densityEvent));
  }
  return <fieldset className="density-choice"><legend>Dashboard density</legend>
    {(['comfortable','compact'] as const).map(choice=><label key={choice}><input type="radio" name="dashboard-density" checked={choice===value} onChange={()=>apply(choice)}/>{choice==='compact'?'Compact':'Comfortable'}</label>)}
    <small>{failed?'Device storage unavailable. Applied for this session.':'Applies to tables and dialogs on this device. Use Display to adjust individual tables.'}</small>
  </fieldset>;
}
