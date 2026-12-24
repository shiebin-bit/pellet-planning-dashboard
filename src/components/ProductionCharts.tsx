import {useState} from 'react';
import {createPortal} from 'react-dom';
import {LINE_IDS} from '../domain/types';
import {pareto,sheets,type ReportData,type Daily} from '../domain/productionCharts';
import {dateLabel,quantityLabel} from '../lib/format';
import './ProductionCharts.css';

const fmt=(n:number|null)=>n===null?'—':quantityLabel(n);
const short=(d:string)=>dateLabel(d,true).split(',')[0].replace(/ \d{4}$/,'');
function OutputTrend({days}:{days:Daily}){
  const max=Math.max(1,...days.map(d=>d.actual??0));
  const [hover,point]=useState<number|null>(null);
  const index=hover??days.reduce((last,d,i)=>d.actual!==null?i:last,-1);
  const focus=days[index];
  const x=(i:number)=>44+i*464/Math.max(days.length-1,1);
  const y=(n:number)=>134-n*112/max;
  return <section className="perf-figure">
    <h3>Daily actual output</h3>
    {focus?<p>{short(focus.day)} · <b>{fmt(focus.actual)} MT</b></p>:<p>No completed output recorded in this period.</p>}
    <svg viewBox="0 0 525 167" role="img" aria-label="Daily recorded output in metric tonnes">
      {[0,.5,1].map(v=><g key={v}><text x={37} y={y(v*max)+4} textAnchor="end">{Number((v*max).toFixed(1))}</text><line x1="44" x2="508" y1={y(v*max)} y2={y(v*max)} stroke="#dbe3e8"/></g>)}
      {days.map(({day,actual},i)=>{
        const prior=days[i-1]?.actual;
        return <g key={day}>
          {actual!==null&&<>{prior!=null&&<line x1={x(i-1)} y1={y(prior)} x2={x(i)} y2={y(actual)} stroke="#167163" strokeWidth="2.5"/>}
            <circle cx={x(i)} cy={y(actual)} r={i===index?5:3.5} fill="#14695d" tabIndex={0} aria-label={day+' · '+fmt(actual)+' MT'} onFocus={()=>point(i)} onMouseEnter={()=>point(i)}><title>{day} · {fmt(actual)} MT</title></circle></>}
          {(i===0||i===days.length-1||i%Math.ceil(days.length/5)===0&&days.length-i>2)&&<text x={x(i)} y={155} textAnchor={i===days.length-1?'end':'middle'}>{short(day)}</text>}
        </g>;
      })}
    </svg>
    <small>Gaps indicate missing actuals. Recorded zero is shown at zero.</small>
  </section>;
}

function PmBars({summary}:{summary:ReportData['summary']}){
  const max=Math.max(1,...summary.lines.flatMap(l=>[l.planned,l.actual??0]));
  return <section className="perf-figure"><h3>Planned vs actual · MT</h3>
    <p><span className="plan-dot"/> Planned <span className="actual-dot"/> Actual</p>
    {summary.lines.map(l=><div className="pm-pair" key={l.line}><strong>{l.line}</strong>
      {[l.planned,l.actual].map((n,i)=><div key={i}><i style={{width:(n??0)/max*100+'%'}}/><span>{fmt(n)}</span></div>)}
    </div>)}
  </section>;
}

function Stops({summary}:{summary:ReportData['summary']}){
  const rows=pareto(summary.reasons);
  const n=rows.length;
  if(!n)return <section className="perf-figure"><h3>Downtime Pareto</h3><p>No lost minutes in this period.</p></section>;
  const width=Math.max(470,88*n);
  const center=(i:number)=>48+(width-90)*(i+.5)/n;
  return <section className="perf-figure"><h3>Downtime Pareto</h3>
    <p>Minutes lost by reason · <b>{Math.round(rows[0].cumulative*100)}% from {rows[0].reason}</b></p>
    <div className="pareto-scroll"><svg viewBox={'0 0 '+width+' 208'} style={{minWidth:width}} role="img" aria-label="Downtime in minutes and cumulative percentage">
      {[0,.5,1].map(v=><g key={v}><text x={40} y={154-v*126} textAnchor="end">{Math.round(rows[0].minutes*v)}</text><line x1={45} y1={150-v*126} x2={width-43} y2={150-v*126} stroke="#dbe3e8"/><text x={width-39} y={154-v*126} fill="#99410a">{100*v}%</text></g>)}
      {rows.map((r,i)=><g key={i}><title>{r.reason} · {fmt(r.minutes)} min · {Math.round(r.cumulative*100)}% cumulative</title>
        <rect x={center(i)-22} y={150-r.minutes/rows[0].minutes*126} width={44} height={r.minutes/rows[0].minutes*126} fill="#6386a3"/>
        <text x={center(i)} y={170} textAnchor="middle">{r.reason.length>12?r.reason.slice(0,11)+'…':r.reason}</text>
        <text x={center(i)} y={188} textAnchor="middle">{Math.round(r.minutes)} min</text>
      </g>)}
      <polyline points={rows.map((r,i)=>center(i)+','+(150-r.cumulative*126)).join(' ')} fill="none" stroke="#ae4a0b" strokeWidth="2.6"/>
      {rows.map((r,i)=><circle key={i} cx={center(i)} cy={150-r.cumulative*126} r={4} fill="#ae4a0b"/>)}
    </svg></div><small>Blue bars show minutes. Orange shows the cumulative share of lost time.</small>
  </section>;
}

function Heat({days}:{days:Daily}){
  return <section className="perf-figure heat-chart"><h3>Planned utilisation</h3>
    <p>Production time divided by available time after downtime. Changeovers excluded.</p>
    {[days.slice(0,15),days.slice(15)].filter(row=>row.length).map(group=><div key={group[0].day}><table><thead><tr><th>PM</th>{group.map(d=><th key={d.day}>{short(d.day)}</th>)}</tr></thead>
      <tbody>{LINE_IDS.map((line,i)=><tr key={line}><th>{line}</th>{group.map(d=>{
        const n=d.utilisation[i],value=n===null?'—':Math.round(n*100)+'%';
        return <td key={d.day} title={line+' · '+d.day+' · '+value} data-level={n===null?'off':n>=.9?'high':n>=.65?'mid':n>0?'low':'zero'}>{value}</td>;
      })}</tr>)}</tbody></table></div>)}<small>Darker cells mean more planned time. — means the PM was unavailable.</small>
  </section>;
}

function Visuals({report}:{report:ReportData}){
  const {summary,daily}=report;
  const days=daily.slice(-30);
  return <div className="production-charts">
    {daily.length>30&&<p>Trend and utilisation show the last 30 days in the range. Totals and exports cover the full selection.</p>}
    {Date.parse(report.to)-Date.parse(report.from)>365*86400000&&<p>Daily exports for ranges longer than a year omit empty dates before the final 30 days.</p>}
    <div className="chart-pair"><OutputTrend key={days[0]?.day} days={days}/><PmBars summary={summary}/></div>
    <Heat days={days}/><Stops summary={summary}/>
  </div>;
}

export function ProductionCharts({report,printing}:{report:ReportData;printing:boolean}){
  return <><Visuals report={report}/>{printing&&createPortal(<article className="perf-print">
    <h1>{report.site} · Production performance</h1><p>{report.from} – {report.to} · Planning dates · Completed output in MT. A dash means unavailable.</p>
    <p>{report.readiness}</p><Visuals report={report}/>
    {sheets(report).slice(0,4).map(s=><section key={s.title}><h2>{s.title}</h2><table><thead><tr>{s.headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{s.rows.map((row,i)=><tr key={i}>{row.map((v,k)=><td key={k}>{typeof v==='number'?fmt(v):v??'—'}</td>)}</tr>)}</tbody></table></section>)}
  </article>,document.body)}</>;
}

export async function downloadPerformance(report:ReportData){
  const {default:Excel}=await import('exceljs');
  const book=new Excel.Workbook();
  for(const section of sheets(report)){
    const sheet=book.addWorksheet(section.title,{views:[{state:'frozen',ySplit:3}]});
    sheet.addRow([report.site+' · '+section.title]);
    sheet.addRow([report.from+' – '+report.to+' · Planning dates. Actual MT uses completed cards. Blank cells indicate missing values.']);
    sheet.addRow(section.headers);
    sheet.addRows(section.rows);
    sheet.columns.forEach((col,k)=>{col.width=section.headers.length===1?110:k?23:36;});
    for(const n of [1,2])if(section.headers.length>1)sheet.mergeCells(n,1,n,section.headers.length);
    sheet.getRow(1).font={bold:true,size:14,color:{argb:'FF25475C'}};
    sheet.getRow(3).eachCell(cell=>{cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF234D61'}};cell.font={bold:true,color:{argb:'FFFFFFFF'}};});
    sheet.eachRow((row,i)=>{if(i>3)row.eachCell(cell=>{if(typeof cell.value==='number')cell.numFmt='#,##0.000';else cell.alignment={wrapText:true};});});
    sheet.autoFilter={from:{row:3,column:1},to:{row:3,column:section.headers.length}};
  }
  const url=URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const a=document.createElement('a');a.href=url;a.download='Millplan-performance-'+report.from+'-'+report.to+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
