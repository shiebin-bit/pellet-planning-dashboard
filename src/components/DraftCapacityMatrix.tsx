import { useMemo } from 'react';
import { getBoard } from '../domain/engine';
import { LINE_IDS, type AppState } from '../domain/types';
import { dateLabel, numberLabel } from '../lib/format';
import './DraftCapacityMatrix.css';

export function DraftCapacityMatrix({before,after,dates}: {before:AppState;after:AppState;dates:string[]}) {
  const rows=useMemo(()=>[...new Set(dates)].sort().map(date=>({date,before:getBoard(before,date),after:getBoard(after,date)})),[before,after,dates]);
  return <section className="draft-capacity" aria-label="Proposed line capacity">
    <div className="draft-capacity-heading"><h3>Line capacity</h3><span>Existing plan → with draft · all confirmed work included</span></div>
    <div className="draft-capacity-scroll" role="region" aria-label="Capacity by date and PM — scroll for more columns" tabIndex={0}>
      <table><caption className="sr-only">Proposed line capacity</caption><thead><tr><th scope="col">Planning date</th>{LINE_IDS.map(id=><th key={id} scope="col">{id}</th>)}</tr></thead><tbody>{rows.map(row=><tr key={row.date}><th scope="row">{dateLabel(row.date,true)}</th>{row.after.lines.map(line=>{
        const previous=row.before.lines.find(item=>item.lineId===line.lineId)!;
        const percent=line.availableMinutes>0?line.productionMinutes/line.availableMinutes*100:null;
        const existing=previous.availableMinutes>0?previous.productionMinutes/previous.availableMinutes*100:null;
        const open=Math.max(0,line.availableMinutes-line.productionMinutes-line.changeoverMinutes)/60;
        return <td key={line.lineId} data-capacity-date={row.date} data-capacity-pm={line.lineId} className={line.overflowMinutes>0?'has-overflow':percent===null?'is-unavailable':percent>=90?'is-busy':''}>
          <div className="capacity-comparison"><span>{existing===null?'—':numberLabel(existing,0)+'%'}</span><span aria-hidden="true">→</span><strong>{percent===null?'Unavailable':numberLabel(percent,0)+'%'}</strong></div>
          <div className="draft-capacity-bar" aria-hidden="true"><i style={{width:`${Math.max(0,Math.min(100,percent??0))}%`}}/></div>
          <small>{percent===null?'No available working hours':`${numberLabel(open,1)} h unallocated after changeovers`}</small>
          <small>{numberLabel(line.productionMinutes/60,1)} / {numberLabel(line.availableMinutes/60,1)} h production</small>
          {line.overflowMinutes>0&&<b className="capacity-overflow">Continues beyond shift</b>}
        </td>;
      })}</tr>)}</tbody></table>
    </div>
    <p className="field-help">Whole-shift figures include elapsed time. Draft validation checks what fits in the remaining usable time.</p>
  </section>;
}
