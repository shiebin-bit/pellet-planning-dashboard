import { useEffect, useMemo, useRef, useState } from 'react';
import { Upload, X, ArrowLeft, Check } from 'lucide-react';
import { useWorkspace } from '../lib/workspace';
import { IMPORT_FIELDS, cellText, readImportBook, suggestHeader, suggestMapping } from '../lib/excelImport';
import type { ColumnMapping, DateOrder, ImportBook } from '../lib/excelImport';
import type { SourceImportInput, SourceImportPreview } from '../domain/sourceTypes';
import { previewSourceImport, readSapImportContext, type SapImportContext } from '../lib/dataApi';
import { useModal } from './useModal';
import './ProductionEditor.css';
import '../pages/Data.css';
import { parseSapSelection } from '../lib/sapPair';
import { hasSapOrderWorksheets, parseMappedSapNextDayWorkbook, type SapNextDayCounts } from '../lib/feedWorkbook';
import type { DailyReportInput } from '../domain/dailyImport';
import { FeedImportDialog } from './FeedImportDialog';
import {compareSap,type SapEntry} from '../domain/sapPresence';
import {readInventoryOrders} from '../lib/inventoryApi';
import { ImportChanges } from './ImportChanges';

function columnName(index: number): string { let value = ''; while (index) { index--; value = String.fromCharCode(65 + index % 26) + value; index = Math.floor(index / 26); } return value; }
export function ImportDialog() {
  const { closeImport, commit, mutationLocked, hasConflict, resolveConflict, refresh, storageWarning, toast, confirmedRetry, navigate } = useWorkspace();
  const [book, setBook] = useState<ImportBook | null>(null);
  const [mode, setMode] = useState<'baseline'|'sap'>('baseline');
  const [reports, setReports] = useState<DailyReportInput[]>([]);
  const [manualMapping, setManualMapping] = useState(false);
  const [useExistingStock, setUseExistingStock] = useState(true);
  const [files,setFiles]=useState<Array<{book:ImportBook;name:string}>>([]);
  const [dragging,setDragging]=useState(false);
  const [fileName, setFileName] = useState('');
  const [sheetIndex, setSheetIndex] = useState(0);
  const [header, setHeader] = useState(1);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [dateOrder, setDateOrder] = useState<DateOrder>('MDY');
  const [context, setContext] = useState<SapImportContext | null>(null);
  const [contextError, setContextError] = useState('');
  const asOfDate = context?.asOfDate ?? '';
  async function updateContext() { try { const value = await readSapImportContext(); setContext(value); setContextError(''); return value; } catch (reason) { setContextError(reason instanceof Error ? reason.message : 'The server import date could not be checked.'); return null; } }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [comparison,setComparison]=useState<{revision:number;missing:SapEntry[];tracked:number}>();
  const [preview, setPreview] = useState<SourceImportPreview | null>(null);
  const [choices,setChoices]=useState<Record<string,string>>({});
  const candidates=preview?.rows.filter(row=>row.manualMatches?.length)??[];
  const matchKey=(row:{doNo:string;materialCode:string})=>JSON.stringify([row.doNo,row.materialCode]);
  const decisions=candidates.map(({fields})=>({doNo:fields.doNo,materialCode:fields.materialCode,
    sourceOrderId:choices[matchKey(fields)]==='separate'?null:choices[matchKey(fields)]}));
  const linked=decisions.flatMap(row=>row.sourceOrderId?[row.sourceOrderId]:[]);
  const repeated=new Set(linked).size!==linked.length;
  const unresolved=decisions.some(row=>row.sourceOrderId===undefined)||repeated;
  const [inputs, setInputs] = useState<SourceImportInput[]>([]);
  const input = inputs[0];
  const [confirmed, setConfirmed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(1);
  const fileInput = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const retryAtMount = useRef(confirmedRetry?.nonce ?? 0);
  const dialog = useModal(() => { if (!busy && !mutationLocked) closeImport(); });
  const standardSap = !!book && hasSapOrderWorksheets(book) && !manualMapping;
  const sheet = book?.sheets[sheetIndex];
  useEffect(() => { void updateContext(); return () => { request.current++; }; }, []);
  useEffect(() => { if (confirmedRetry && confirmedRetry.nonce > retryAtMount.current && ['data.import', 'data.importBatch', 'inventory.importStockReports'].includes(confirmedRetry.type)) { closeImport(); navigate(confirmedRetry.type === 'inventory.importStockReports' ? 'stock' : 'data'); } }, [confirmedRetry?.nonce]);
  const parsed = useMemo(() => {
    const counts: SapNextDayCounts = { matched: 0, bag: 0, bulk: 0, old: 0, future: 0, invalidDate: 0 };
    if (!book || !context) return { rows: [], inputs: [] as SourceImportInput[], counts, error: '' };
    try {
      if (standardSap) {
        const value = parseSapSelection(files, context.asOfDate, context.targetIssueDate);
        return { ...value, rows: value.inputs.flatMap(batch => batch.rows.map((data, index) => ({ rowNumber: data.sourceRow ?? index + 1, data, errors: [] as string[] }))), error: '' };
      }
      if (!sheet || !mapping) return { rows: [], inputs: [] as SourceImportInput[], counts, error: '' };
      return { ...parseMappedSapNextDayWorkbook(book, fileName, sheetIndex, header, mapping, dateOrder, context.asOfDate, context.targetIssueDate), error: '' };
    } catch (reason) { return { rows: [], inputs: [] as SourceImportInput[], counts, error: reason instanceof Error ? reason.message : 'The worksheet could not be parsed.' }; }
  }, [sheet, sheetIndex, mapping, header, dateOrder, book, standardSap, fileName, files, context]);
  const invalid = parsed.rows.filter(row => row.errors.length);
  const columns = sheet ? Array.from({ length: Math.min(256, Math.max(sheet.columnCount, 13)) }, (_, index) => {
    let text = ''; try { text = cellText(sheet.getRow(header).getCell(index + 1)); } catch { text = 'Invalid header'; }
    return { column: index + 1, label: columnName(index + 1) + (text ? ' · ' + text : '') };
  }) : [];
  function resetPreview() { setChoices({}); setPreview(null); setInputs([]); setConfirmed(false); setError(''); setFailed(false); setPage(1); }
  async function read(selected: File[]) {
    if (!selected.length || busy || mutationLocked || hasConflict) return;
    const version = ++request.current; resetPreview(); setBook(null); setFiles([]); setBusy(true); setFileName('');
    try {
      if(selected.length>2)throw new Error('Select one workbook or a pair of SAP exports.');
      const loaded=[];
      for(const file of selected){
        const book=await readImportBook(file);
        if(selected.length>1&&!hasSapOrderWorksheets(book)) throw new Error(file.name+' needs manual mapping. Import this file separately.');
        loaded.push({name:file.name,book});
      }
      const value = loaded[0].book;
      if (version !== request.current) return;
      setFiles(loaded); setFileName(loaded.map(f=>f.name).join(' + ')); setManualMapping(false);
      const row = suggestHeader(value.sheets[0]);
      setBook(value); setSheetIndex(0); setHeader(row); setMapping(suggestMapping(value.sheets[0], row));
    } catch (reason) { if (version === request.current) setError(reason instanceof Error ? reason.message : 'The workbook could not be read.'); }
    finally { if (version === request.current) setBusy(false); }
  }
  async function review() {
    if (!sheet || !book || invalid.length || parsed.error || !parsed.rows.length || !context) return;
    setBusy(true); setError('');
    const values = parsed.inputs.map(value=>({...value,useExistingStock}));
    try {
      const latest = await updateContext();
      if (!latest) return;
      if (latest.targetIssueDate !== context!.targetIssueDate) { resetPreview(); setError('The import day changed. Your file is preserved. Review the future orders before importing.'); return; }
      const [previews,snapshot]=await Promise.all([Promise.all(values.map(value=>previewSourceImport(value))),readInventoryOrders()]);
      if(snapshot.revision!==latest.revision)throw Error('Orders changed while comparing. Review the files again.');
      const tracked=snapshot.orders.filter(o=>o.sapPresence).map(o=>({id:o.sourceOrderId,doNo:o.doNo,materialCode:o.materialCode,presence:o.sapPresence,
        active:o.planningControl==='active'&&o.historicalStatus!=='out'&&o.delivered<o.ordered}));
      const {missing}=compareSap(values,tracked);
      setComparison({revision:snapshot.revision,missing,tracked:tracked.length});
      setPreview(previews.reduce((total, value) => ({added: total.added + value.added, skipped: total.skipped + value.skipped, unchanged: total.unchanged + value.unchanged, changed: total.changed + value.changed, rows: [...total.rows, ...value.rows]}), {added: 0, skipped: 0, unchanged: 0, changed: 0, rows: []}));
      setChoices({}); setInputs(values); setConfirmed(false); setPage(1);
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The import preview could not be generated.'); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!inputs.length || !preview || !confirmed || unresolved) return;
    setBusy(true);
    try {
      const latest = await updateContext();
      if (!latest) return;
      if (latest.asOfDate !== inputs[0].asOfDate) { resetPreview(); setError('The import day changed. Your file is preserved. Review the future orders before importing.'); return; }
      if(latest.revision!==comparison?.revision){resetPreview();setError('Orders changed. Preview the selected files again.');return;}
      if (await commit({ type: 'data.importBatch', inputs, ...(decisions.length?{decisions}:{}) }, `Imported ${preview.added-linked.length} new orders. ${linked.length} linked. Existing orders were retained.`)) { closeImport(); navigate('data'); }
      else { setFailed(true); const refreshed = await updateContext(); if (refreshed && refreshed.asOfDate !== inputs[0].asOfDate) { resetPreview(); setError('The import day changed. Your file is preserved. Review the future orders before importing.'); } }
    } finally { setBusy(false); }
  }
  const entries = preview?.rows ?? [];
  const rows = preview ? entries.slice((page - 1) * 50, page * 50) : parsed.rows.slice((page - 1) * 50, page * 50);
  const count = preview ? entries.length : parsed.rows.length;
  return <div className="editor-layer"><button className="editor-scrim" disabled={mutationLocked || busy} onClick={closeImport} aria-label="Close Excel import"/><section ref={dialog} tabIndex={-1} className="production-editor import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title"><header className="editor-header"><div><h2 id="import-title">Import Excel</h2><p>Choose the source of the data before importing.</p></div><button className="icon-button" disabled={mutationLocked || busy} onClick={closeImport} aria-label="Close Excel import"><X size={21}/></button></header><div className="import-mode-switch" role="group" aria-label="Import type"><button type="button" aria-pressed={mode === 'baseline'} disabled={busy || mutationLocked} onClick={() => setMode('baseline')}><strong>Baseline import</strong><span>Daily worksheet - stock only</span></button><button type="button" aria-pressed={mode === 'sap'} disabled={busy || mutationLocked} onClick={() => setMode('sap')}><strong>SAP orders</strong><span>SAP export / bag order / bulk order - Issue Dates from tomorrow onward</span></button></div><div className="import-mode-pane" hidden={mode !== 'baseline'}><FeedImportDialog reports={reports} onReportsChange={setReports} onBusyChange={setBusy}/></div><div className="import-mode-pane" hidden={mode !== 'sap'}><div className="editor-body">
    {hasConflict && <div className="notice warning" role="alert">The workspace changed. Your file is preserved. <button className="text-link" disabled={mutationLocked} onClick={() => { resolveConflict(); resetPreview(); }}>Reload latest data and review again</button></div>}
    {storageWarning && <div className="notice warning">{storageWarning}<button className="text-link" disabled={mutationLocked && !storageWarning} onClick={() => void refresh()}>Retry connection</button></div>}
    <div className="notice"><strong>Goods Issue Date from: {context?.targetIssueDate ?? 'Checking server date…'}</strong><p>Malaysia today: {context?.asOfDate ?? '—'}. All dates from tomorrow onward are accepted. Today and earlier orders are excluded.</p><button className="text-link" disabled={busy || mutationLocked} onClick={() => {resetPreview(); void updateContext();}}>Refresh import date</button></div>
    {contextError && <p className="data-error" role="alert">{contextError}</p>}
    <div className="import-stock-choice"><label className="checkbox-label"><input type="checkbox" checked={useExistingStock} disabled={busy||mutationLocked||hasConflict} onChange={event=>{resetPreview();setUseExistingStock(event.target.checked);}}/>Use existing stock to fulfil new orders</label><p className="field-help">{useExistingStock?'Compatible available stock will be reserved for new orders. Fully reserved orders show Stock ready; this does not record production or delivery.':'New orders will need their own production. Existing stock is kept, but will not reduce these orders’ production requirement.'} This choice only applies to newly added orders. Existing orders keep their saved choice.</p></div>
    {!preview && <div inert={mutationLocked || hasConflict || busy}><div className={'import-file sap-drop'+(dragging?' dragging':'')} onDragOver={e=>{e.preventDefault();setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);void read(Array.from(e.dataTransfer.files));}}><Upload size={22}/><div><strong>{fileName || 'Choose the Excel export'}</strong><p>Drop one or two SAP exports here · .xlsx / .xlsm · 5 MB per file</p></div><button className="button secondary" onClick={() => fileInput.current?.click()}>{book ? 'Choose another file' : 'Choose file'}</button><input ref={fileInput} type="file" multiple hidden accept=".xlsx,.xlsm" aria-label="Excel order file" onChange={event => { const selected = Array.from(event.target.files??[]); event.target.value = ''; void read(selected); }}/></div>{book && sheet && mapping && <>{standardSap ? <><p className="notice">Recognised SAP tables: {parsed.inputs.map(batch => `${batch.sheetName} (${batch.rows.length})`).join(' · ')}. Dated daily worksheets are excluded.</p>{files.length===1&&<button className="text-link" onClick={() => setManualMapping(true)}>Use manual column mapping</button>}</> : <><div className="import-options"><label className="field">Worksheet<select value={sheetIndex} onChange={event => { const index = +event.target.value; const row = suggestHeader(book.sheets[index]); setSheetIndex(index); setHeader(row); setMapping(suggestMapping(book.sheets[index], row)); resetPreview(); }}>{book.sheets.map((item, index) => <option key={item.id} value={index}>{item.name}</option>)}</select></label><label className="field">Header row<input type="number" min="1" max={sheet.rowCount || 1} value={header} onChange={event => { const row = Math.max(1, Math.min(sheet.rowCount || 1, +event.target.value)); setHeader(row); setMapping(suggestMapping(sheet, row)); resetPreview(); }}/></label><label className="field">Text date format<select value={dateOrder} onChange={event => { setDateOrder(event.target.value as DateOrder); resetPreview(); }}><option value="MDY">MM/DD/YYYY</option><option value="DMY">DD/MM/YYYY</option><option value="YMD">YYYY/MM/DD</option></select></label></div><details className="import-mapping" open={Object.values(mapping).some(value => !value)}><summary>Column mapping · {Object.values(mapping).filter(Boolean).length} / 13 matched</summary><div className="import-mapping-grid">{IMPORT_FIELDS.map(([key, label]) => <label className="field" key={key}>{key === 'deliveryDate' ? 'Goods Issue Date' : label}<select value={mapping[key]} onChange={event => { setMapping(previous => ({ ...previous!, [key]: +event.target.value })); resetPreview(); }}><option value={0}>Choose a column</option>{columns.map(column => <option key={column.column} value={column.column}>{column.label}</option>)}</select></label>)}</div></details></>}<p className="data-note">DO no + full Material code identifies an order. Existing dates, quantities, statuses and manual fields remain unchanged. Missing orders are kept. Formula cells need saved results; formulas and links are never executed.</p></>}</div>}
    {book && !parsed.error && <><div className="import-summary" aria-label="SAP date filter summary"><div><strong>{parsed.counts.matched}</strong><span>Matching future orders</span></div><div><strong>{parsed.counts.bag} / {parsed.counts.bulk}</strong><span>Bags / Bulk</span></div><div><strong>{parsed.counts.old} / {parsed.counts.invalidDate}</strong><span>Excluded: today or earlier / invalid date</span></div></div>{!parsed.rows.length && !preview && <p className="notice">No orders have a future Goods Issue Date. Nothing will be saved. Check the file or import again on the appropriate day.</p>}</>}
    {'summaries' in parsed && parsed.summaries && files.length>1 && <div className="sap-pair">
      {parsed.summaries.map((item,index)=><p key={index}><strong>{item.name}</strong> · {item.bag} Bags / {item.bulk} Bulk · {item.old+item.invalidDate} excluded</p>)}
      <table aria-label="Combined SAP orders"><thead><tr><th>Packaging</th><th>Excel rows</th><th>Excluded</th><th>Repeated in files</th>{preview?<><th>New</th><th>Unchanged</th><th>Differences</th><th>Link</th></>:<th>To review</th>}</tr></thead>
        <tbody>{(['Bags','MT'] as const).map(unit=>{
          const group=entries.filter(row=>row.fields.unit===unit);
          const repeated=parsed.duplicates[unit], excluded=parsed.excluded[unit], accepted=unit==='Bags'?parsed.counts.bag:parsed.counts.bulk;
          const links=group.filter(row=>linked.includes(choices[matchKey(row.fields)])).length;
          return <tr key={unit}><th>{unit==='MT'?'Bulk':'Bags'}</th><td>{accepted+repeated+excluded}</td><td>{excluded}</td><td>{repeated}</td>{preview?<><td>{group.filter(r=>r.disposition==='added').length-links}</td><td>{group.filter(r=>r.disposition==='unchanged').length}</td><td>{group.filter(r=>r.disposition==='changed').length}</td><td>{links}</td></>:<td>{accepted}</td>}</tr>;
        })}</tbody></table>
      {!!parsed.excluded.unknown&&<p>{parsed.excluded.unknown} excluded rows had an unknown unit.</p>}
    </div>}
    {busy && <p role="status">{book ? 'Comparing the import with PostgreSQL…' : 'Reading the workbook…'}</p>}
    {(error || parsed.error) && <p className="data-error" role="alert">{error || parsed.error}</p>}
    {invalid.length > 0 && !preview && <div className="data-error" role="alert"><strong>{invalid.length} rows need correction.</strong> Nothing will be imported until every row is valid.</div>}
    {preview&&comparison&&<details className="sap-comparison"><summary>Missing from latest files · {comparison.missing.length} · Possible manual matches · {candidates.length}</summary>
      <p>{comparison.tracked?'Only active orders inside each packaging group’s overlapping Issue Date range are checked.':'This import starts SAP tracking.'} Missing orders stay active. Verify them in Orders → SAP follow-up.</p>
      <div className="daily-scroll">{comparison.missing.map(row=><p key={row.id}><strong>{row.doNo}</strong> · {row.materialCode} · Issue {row.presence?.issueDate} · last seen {row.presence?.lastSeen} · missing {row.presence?.misses} time(s)</p>)}</div>
    </details>}
    {candidates.length>0&&<section className="manual-matches" aria-label="Possible manual orders">
      <strong>Possible manual orders ({candidates.length})</strong>
      <p>Link the same request to keep its original production and reservations. Review any differences in the import queue. Choose separate for a different request.</p>
      {candidates.map(({fields:f,manualMatches})=>{
        const key=matchKey(f);
        return <label className="field" key={key}>SAP {f.doNo} / {f.shipToParty||f.soldToParty} / {f.description} / {f.quantity} {f.unit} / {f.deliveryDate}
          <select value={choices[key]??''} disabled={busy||mutationLocked} onChange={event=>{setConfirmed(false);setChoices({...choices,[key]:event.target.value});}}>
            <option value="">Choose how to import</option>
            {manualMatches?.map(row=><option key={row.sourceOrderId} value={row.sourceOrderId}>Link {row.origin} {row.doNo} / {row.customer} / {row.quantity} {f.unit} / {row.issueDate}</option>)}
            <option value="separate">Separate request - add a new order</option>
          </select>
        </label>;
      })}
      {repeated&&<p role="alert">Link each manual order only once.</p>}
    </section>}
    {preview && <><div className="import-summary"  aria-label="Import preview summary"><div><strong>{preview.added-linked.length}</strong><span>New orders</span>{linked.length>0&&<small>{linked.length} to link</small>}</div><div><strong>{preview.unchanged}</strong><span>Existing · unchanged</span></div><div><strong>{preview.changed}</strong><span>Existing · Excel differs</span></div></div><p className="data-note"><strong>{fileName}</strong> · {inputs.map(i=>i.sheetName).join(' / ')} · Excel as-of {input?.asOfDate}. Existing dates, quantities, statuses, manual fields and production cards stay unchanged. Goods Issue Dates from tomorrow onward are included.</p></>}
    {count > 0 && <><div className="table-scroll import-preview" role="region" aria-label="Excel import comparison" tabIndex={0}><table><colgroup>{[9,12,21,12,10,36].map((width,index)=><col key={index} style={{width:`${width}%`}}/>)}</colgroup><thead><tr><th>ROW / RESULT</th><th>DO NO</th><th>MATERIAL</th><th>GOODS ISSUE DATE</th><th>QUANTITY</th><th>{preview ? 'CHANGES' : 'CHECKS'}</th></tr></thead><tbody>{rows.map((item, index) => {
      const data = 'data' in item ? item.data : item.fields;
      const errors = 'errors' in item ? item.errors : [];
      return <tr key={index} className={errors.length ? 'import-invalid' : ''}><td>{'rowNumber' in item ? item.rowNumber : <span className={'source-tag ' + item.disposition}>{linked.includes(choices[matchKey(data)])?'Link':item.disposition === 'added' ? 'New' : 'Skipped'}</span>}</td><td>{data.doNo || '—'}</td><td><strong>{data.materialCode || '—'}</strong><small>{data.description}</small></td><td>{data.deliveryDate || '—'}</td><td>{data.quantity ?? '—'} {data.unit}</td><td>{'changedFields' in item ? <><ImportChanges row={item} asOfDate={input?.asOfDate ?? asOfDate}/>{item.disposition === 'added' && data.deliveryDate < asOfDate && <span className="source-tag review">Status check before planning</span>}</> : errors.length ? errors.join(' · ') : 'Valid'}</td></tr>;
    })}</tbody></table></div><div className="data-pagination"><span>{(page - 1) * 50 + 1}–{Math.min(page * 50, count)} of {count} rows</span><div><button className="button secondary" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button><button className="button secondary" disabled={page * 50 >= count} onClick={() => setPage(value => value + 1)}>Next</button></div></div></>}
    {preview && <label className="checkbox-label import-confirm"><input type="checkbox" checked={confirmed} disabled={unresolved || mutationLocked || hasConflict} onChange={event => setConfirmed(event.target.checked)}/>I reviewed the new orders. {candidates.length?'Apply the selected links and retain existing quantities and production cards.':'Add them without updating existing orders or creating production cards.'}</label>}
    {failed && toast?.error && <p className="data-error" role="alert">{toast.message}</p>}
  </div><footer className="editor-footer">{preview && <button className="button secondary" disabled={mutationLocked || busy} onClick={resetPreview}><ArrowLeft size={15}/>Back to worksheet</button>}<div className="toolbar-spacer"/><button className="button secondary" disabled={mutationLocked || busy} onClick={closeImport}>Cancel</button>{preview ? <button className="button primary" disabled={unresolved || !confirmed || mutationLocked || hasConflict || busy} onClick={() => void save()}><Check size={16}/>{mutationLocked ? 'Saving…' : 'Confirm import'}</button> : <button className="button primary" disabled={!book || !parsed.rows.length || !!invalid.length || !!parsed.error || !context || !!contextError || busy || mutationLocked || hasConflict} onClick={() => void review()}>Review import</button>}</footer></div></section></div>;
}
