import { useState } from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';
import type { ProductionReport } from '../domain/reports';
import type { AppState } from '../domain/types';
import { exportRangeExcel } from '../lib/export';
import { numberLabel } from '../lib/format';
import { useWorkspace } from '../lib/workspace';
import { DetailDialog } from './DetailDialog';
import './ReportDialog.css';

export function HistoryExportDialog({report,state,onClose,onPrint}: {
  report:ProductionReport;state:AppState;onClose:()=>void;onPrint:(report:ProductionReport)=>void;
}) {
  const {notify}=useWorkspace();
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const excel=async()=>{
    setBusy(true);setError('');
    try{await exportRangeExcel(report,state);notify('Filtered History Excel report downloaded.');onClose();}
    catch{setError('The report could not be generated. Your filters are retained; please try again.');}
    finally{setBusy(false);}
  };
  return <DetailDialog title="Export filtered History" subtitle="All matching production records, across every page." closeLabel="Close filtered export" onClose={onClose} closeDisabled={busy}>
    <ul className="history-report-filters">{report.scope?.filters.map((filter,index)=><li key={index}>{filter}</li>)}</ul>
    <div className="report-preview"><div><span>Matching records</span><strong>{report.jobs.length}</strong></div><div><span>Planned output</span><strong>{numberLabel(report.plannedMt,2)} MT</strong></div><div><span>Recorded actual output</span><strong>{report.recordedCount?`${numberLabel(report.actualMt,2)} MT`:'Not recorded'}</strong><small>{report.recordedCount} / {report.completedCount} completed tasks recorded</small></div></div>
    <p className="field-help">This is a snapshot of the matching records when you opened this dialog. Pagination does not limit the export. Cancelled quantities are excluded from planned totals. Capacity and utilisation are omitted from this filtered report.</p>
    {error&&<p className="report-error" role="alert">{error}</p>}
    <div className="history-report-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancel</button><button type="button" className="button secondary" disabled={busy} onClick={()=>onPrint(report)}><Printer size={16}/>Print / PDF</button><button type="button" className="button primary" disabled={busy} onClick={()=>void excel()}><FileSpreadsheet size={16}/>{busy?'Exporting…':'Download Excel'}</button></div>
  </DetailDialog>;
}
