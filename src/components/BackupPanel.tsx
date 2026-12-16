import type { PortableWorkspaceBackupV6, PortableWorkspaceBackupV7, PortableWorkspaceBackupV8, PortableWorkspaceBackupV9, PortableCurrentBackup } from '../domain/baselineBackup';
import type { PortableWorkspaceBackupV4 } from '../domain/inventoryTypes';
import { useEffect,useRef,useState } from 'react';
import { HardDrive,Upload,Download } from 'lucide-react';
import type { PortableWorkspaceBackupV3 } from '../domain/sourceTypes';
import type { AppState } from '../domain/types';
import type { PortableWorkspaceBackupV5 } from '../domain/productionProgress';
import { parseWorkspaceBackup } from '../domain/backup';
import { exportBackup, exportDatabaseBackup } from '../lib/export';
import { dateLabel } from '../lib/format';
import { useWorkspace } from '../lib/workspace';
import './ReportDialog.css';
import { AutomaticBackupStatus } from './AutomaticBackupStatus';

export function BackupPanel(){
  const {state,restoreBackup,previousBackup,toast,storageMode,mutationLocked,hasConflict,confirmedRetry,notify}=useWorkspace();
  const [candidate,setCandidate]=useState<AppState|PortableWorkspaceBackupV3|PortableWorkspaceBackupV4|PortableWorkspaceBackupV5|PortableWorkspaceBackupV6|PortableWorkspaceBackupV7|PortableWorkspaceBackupV8|PortableWorkspaceBackupV9|PortableCurrentBackup|null>(null);
  const [legacy,setLegacy]=useState(false);
  const [missingOperations,setMissingOperations]=useState(false);
  const [missingDailyHistory,setMissingDailyHistory]=useState(false);
  const [missingAdmissions,setMissingAdmissions]=useState(false);
  const [missingManualNotes,setMissingManualNotes]=useState(false);
  const [missingHandover,setMissingHandover]=useState(false);
  const [missingStockChoice,setMissingStockChoice]=useState(false);
  const [filename,setFilename]=useState('');
  const [reading,setReading]=useState(false);
  const [error,setError]=useState('');
  const [failed,setFailed]=useState(false);
  const [failureMessage,setFailureMessage]=useState('');
  useEffect(()=>{if(failed&&toast?.error)setFailureMessage(toast.message);},[failed,toast]);
  const input=useRef<HTMLInputElement>(null);
  const request=useRef(0);
  useEffect(()=>()=>{request.current++;},[]);
  useEffect(()=>{if(confirmedRetry?.type==='workspace.restore'){setCandidate(null);setFilename('');setFailed(false);}},[confirmedRetry?.nonce]);
  const planning=candidate?('planning' in candidate?candidate.planning:candidate):null;
  const dates=planning?[...new Set(planning.jobs.map(job=>job.date))].sort():[];
  const sourceOrders=candidate&&'planning' in candidate?candidate.sourceData.orders.length:0;
  async function download(previous=false){try{if(storageMode==='database')await exportDatabaseBackup(previous);else exportBackup(previous?previousBackup!:state,previous?'millplan-workspace-before-restore.json':undefined);}catch(reason){notify(reason instanceof Error?reason.message:'The backup could not be downloaded.',true);}}
  async function read(file:File){
    const version=++request.current;setCandidate(null);setLegacy(false);setMissingOperations(false);setMissingDailyHistory(false);setMissingAdmissions(false);setMissingManualNotes(false);setMissingHandover(false);setMissingStockChoice(false);setError('');setFailed(false);setFilename(file.name);setReading(true);
    try{
      if(file.size>64*1024*1024)throw new Error('Choose a JSON backup smaller than 64 MB.');
      const text=await file.text();
      const raw=JSON.parse(text.replace(/^\uFEFF/,''));
      let parsed:AppState|PortableWorkspaceBackupV3|PortableWorkspaceBackupV4|PortableWorkspaceBackupV5|PortableWorkspaceBackupV6|PortableWorkspaceBackupV7|PortableWorkspaceBackupV8|PortableWorkspaceBackupV9|PortableCurrentBackup;
      if(raw.schemaVersion===3||raw.schemaVersion===4||raw.schemaVersion===5||raw.schemaVersion===6||raw.schemaVersion===7||raw.schemaVersion===8||raw.schemaVersion===9||raw.schemaVersion===10||raw.schemaVersion===11){
        if(!raw.sourceData||!Array.isArray(raw.sourceData.orders)||!Array.isArray(raw.sourceData.imports)||!Array.isArray(raw.sourceData.versions))throw new Error('This backup has invalid order data.');
        if(storageMode==='offline'&&raw.schemaVersion>=4)throw new Error('Restore inventory backups in the PostgreSQL workspace.');
        if(storageMode==='offline'&&(raw.sourceData.orders.length||raw.sourceData.imports.length||raw.sourceData.versions.length))throw new Error('Restore this backup in the PostgreSQL workspace to retain imported order data.');
        parsed={...raw,planning:parseWorkspaceBackup(JSON.stringify(raw.planning))};
      }else parsed=parseWorkspaceBackup(text);
      if(version===request.current){setCandidate(parsed);setLegacy(raw.schemaVersion<4);setMissingOperations(raw.schemaVersion<5);setMissingDailyHistory(raw.schemaVersion<6);setMissingAdmissions(raw.schemaVersion<7);setMissingManualNotes(raw.schemaVersion<8);setMissingHandover(raw.schemaVersion<9);setMissingStockChoice(raw.schemaVersion<10);}
    }catch(reason){if(version===request.current)setError(reason instanceof Error?reason.message:'This backup could not be read.');}
    finally{if(version===request.current)setReading(false);}
  }
  return <div className="panel settings-info backup-panel"><HardDrive size={21}/><h3>Workspace backup</h3>{storageMode==='database'&&<p>Importing replaces this PostgreSQL workspace. To migrate browser records, export JSON from the offline file first, then select it here.</p>}<p>Save all production records, imported orders, manual order notes, import versions, stock, production receipts, collections, products, settings, import reviews, production-progress samples, dated order observations, planning-control history, accepted order batches, continuation plans and shift handover notes and per-order stock choices as JSON (V11 with order sources and verification, otherwise V10). Choose a backup to preview it before replacing this workspace.</p>
    {storageMode==='database'&&<AutomaticBackupStatus/>}
    <div className="backup-controls"><button type="button" className="button secondary full-width" onClick={()=>void download()}><Download size={15}/>Download backup</button><button type="button" className="button secondary full-width" disabled={reading||mutationLocked||hasConflict} onClick={()=>input.current?.click()}><Upload size={15}/>{reading?'Reading backup…':'Restore JSON backup'}</button><input ref={input} type="file" accept=".json,application/json" hidden aria-label="Backup JSON file" onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void read(file);}}/></div>
    {error&&<p role="alert" className="backup-error">{error}</p>}
    {candidate&&<section className="backup-preview" aria-label="Backup preview"><h4>Review before restoring</h4><dl><div><dt>File</dt><dd>{filename}</dd></div><div><dt>Site</dt><dd>{planning!.settings.siteName}</dd></div><div><dt>Production records</dt><dd>{planning!.jobs.length}</dd></div><div><dt>Planning dates</dt><dd>{dates.length?`${dateLabel(dates[0],true)} – ${dateLabel(dates[dates.length-1],true)}`:'No production records'}</dd></div><div><dt>Catalog products</dt><dd>{planning!.catalog.length}</dd></div><div><dt>Imported orders</dt><dd>{sourceOrders}</dd></div><div><dt>Activity entries</dt><dd>{planning!.events.length}</dd></div><div><dt>Handover notes</dt><dd>{'handoverNotes' in candidate ? candidate.handoverNotes.notes.length : 0}</dd></div></dl>{legacy&&<p className="backup-error" role="alert">This older backup has no inventory ledger. Restoring it clears current stock and reservations; a full recovery copy is retained. Versions 1–2 also have no SAP order data.</p>}{missingOperations&&<p className="backup-error" role="alert">This older backup has no saved import reviews or production-progress samples. Restoring it clears those records; inventory receipts are retained when the backup contains them. A full recovery copy is kept.</p>}{missingDailyHistory&&<p className="backup-error" role="alert">This older backup has no dated order observations or planning-control history. Restoring it clears those records; a complete recovery copy is kept.</p>}<p hidden={!missingAdmissions} className="backup-error" role="alert">This older backup has no accepted SAP batches or continuation plans. Its old orders will not automatically enter the new-demand planning queue. A complete recovery copy is kept.</p>{missingManualNotes&&<p className="backup-error" role="alert">This older backup does not contain manual order notes. Restored orders will have blank manual notes; a complete recovery copy is kept.</p>}{missingHandover&&<p className="backup-error" role="alert">This older backup does not contain shift handover notes. Restoring it clears current handover notes; a complete recovery copy is kept.</p>}<p hidden={!missingStockChoice} className="backup-error" role="alert">This older backup does not contain per-order stock choices. Restored orders will use compatible existing stock. A complete recovery copy is kept.</p><p>This replaces the current {state.jobs.length} records, imported orders, products, settings, activity and handover notes. Final validation runs before saving. Records are not merged. A copy of the current workspace is kept for download after restoring.</p>{failed&&failureMessage&&<p role="alert" className="backup-error">{failureMessage}</p>}<button type="button" className="button danger" disabled={mutationLocked||hasConflict} onClick={async()=>{if(await restoreBackup(candidate)){setCandidate(null);setFilename('');setFailed(false);}else setFailed(true);}}>Replace workspace with this backup</button><button type="button" className="text-link" disabled={mutationLocked} onClick={()=>{setCandidate(null);setFilename('');setFailed(false);}}>Cancel restore</button></section>}
    {previousBackup&&<div className="backup-previous"><p>The workspace saved immediately before the latest workspace replacement is available here.</p><button type="button" className="text-link" onClick={()=>void download(true)}><Download size={14}/>Download previous workspace</button></div>}
  </div>;
}
