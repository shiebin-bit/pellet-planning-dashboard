import { authFetch } from './authFetch';
import { getJobSourceAllocations } from '../domain/jobSources';
import { productLabel } from './productLabel';
import type { Workbook } from 'exceljs';
import type { AppState, Board, Job } from '../domain/types';
import type { ProductionReport } from '../domain/reports';
import { getDowntimeMinutesForWindow, getProductionResult } from '../domain/production-results';
import { dateLabel, fullDateTime, numberLabel, jobStatusLabel } from './format';

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
export async function exportDatabaseBackup(previous = false) {
  const response = await authFetch(previous ? '/api/backup/previous' : '/api/backup', { cache: 'no-store' });
  if (!response.ok) throw new Error('The database backup could not be downloaded.');
  const backup = await response.json();
  if (!backup || ![3,4,5,6,7,8,9,10,11].includes(backup.schemaVersion)) throw new Error('No database recovery backup is available.');
  saveBlob(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }), previous ? 'millplan-workspace-before-restore.json' : 'millplan-workspace-backup.json');
}
export function exportBackup(state: AppState,filename='millplan-workspace-backup.json') {
  saveBlob(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }), filename);
}
export async function exportExcel(board: Board, state: AppState) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const asOf = Date.now();
  workbook.creator = 'Millplan'; workbook.created = new Date();
  const sheet = workbook.addWorksheet('Daily production', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  sheet.views = [{ state: 'frozen', ySplit: 7 }];
  sheet.mergeCells(1, 1, 1, 36); sheet.getCell(1, 1).value = state.settings.siteName;
  sheet.getCell(1, 1).font = { bold: true, size: 18 };
  sheet.mergeCells(2, 1, 2, 36); sheet.getCell(2, 1).value = 'FEEDMILL DAILY PRODUCTION SCHEDULE — ' + dateLabel(board.date);
  sheet.mergeCells(3, 1, 3, 36); sheet.getCell(3, 1).value = 'Planned production: ' + numberLabel(board.lines.reduce((sum, line) => sum + line.plannedMt, 0)) + ' MT · Local workspace export';
  const headings = ['Order no.', 'Product & description', 'Bin', 'Bags', 'MT', 'Planned start', 'Planned end', 'Status', 'Remarks'];
  board.lines.forEach((line, index) => {
    const offset = index * 9;
    sheet.mergeCells(5, offset + 1, 5, offset + 9);
    sheet.getCell(5, offset + 1).value = 'PELLET MILL ' + line.lineId.slice(-1);
    sheet.mergeCells(6, offset + 1, 6, offset + 9);
    sheet.getCell(6, offset + 1).value = 'Production ' + (line.productionMinutes / 60).toFixed(1) + 'h / Available ' + (line.availableMinutes / 60).toFixed(1) + 'h · Utilisation ' + (line.utilisation === null ? 'n/a' : Math.round(line.utilisation * 100) + '%');
    headings.forEach((heading, column) => {
      const cell = sheet.getCell(7, offset + column + 1);
      cell.value = heading; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF22382A' } };
      cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
      sheet.getColumn(offset + column + 1).width = [10, 25, 11, 10, 10, 20, 20, 13, 26][column];
    });
    const rows = [
      ...line.jobs.map(job => ({ ...job, exportStart: fullDateTime(job.plannedStart), exportEnd: fullDateTime(job.plannedEnd), exportStatus: jobStatusLabel(job) })),
      ...board.backlog.filter(job => job.lineId === line.lineId).map(job => ({ ...job, exportStart: '', exportEnd: '', exportStatus: job.issue ? 'Issue / awaiting quantity' : 'Awaiting quantity' })),
    ];
    rows.forEach((job, rowIndex) => {
      [job.orderNo, productLabel(job) + ' · ' + job.productCode + ' ' + job.description, job.bin, job.bagCount, job.quantityMt, job.exportStart, job.exportEnd, job.exportStatus, job.remarks + (job.issue ? ' · Issue: ' + job.issue.reason : '') + (job.binNeedsReview ? ' · Review destination bin' : '')].forEach((value, column) => {
        const cell = sheet.getCell(8 + rowIndex, offset + column + 1);
        // Values beginning with "=" stay literal text, never executable spreadsheet formulas.
        cell.value = value;
        cell.alignment = { vertical: 'top', wrapText: true };
        if (column === 4) cell.numFmt = '#,##0.00';
      });
    });
  });
  sheet.eachRow(row => { row.height = 32; });
  sheet.getRow(1).height = 28; sheet.getRow(2).height = 24;
  const actuals = workbook.addWorksheet('Actual production');
  actuals.columns = [
    { header: 'Line', key: 'line', width: 12 }, { header: 'Product', key: 'product', width: 24 },
    { header: 'Order reference', key: 'order', width: 22 }, { header: 'Planning date', key: 'date', width: 16 },
    { header: 'Planned MT', key: 'planned', width: 14 }, { header: 'Actual MT', key: 'actual', width: 14 },
    { header: 'Actual - planned MT', key: 'variance', width: 22 }, { header: 'Actual start', key: 'start', width: 24 },
    { header: 'Actual end (Done)', key: 'end', width: 24 }, { header: 'Planned production hrs', key: 'plannedHours', width: 24 },
    { header: 'Actual elapsed hrs (includes stops)', key: 'elapsedHours', width: 34 }, { header: 'Status', key: 'status', width: 22 },
    { header: 'Completion note', key: 'note', width: 48 }, { header: 'Issue details', key: 'issue', width: 40 },
    { header: 'Whole-task recorded downtime hrs', key: 'downtimeHours', width: 26 },
    { header: 'Whole-task elapsed minus recorded stops hrs', key: 'netHours', width: 36 },
    { header: 'Recorded downtime inside selected planning day hrs', key: 'dailyDowntimeHours', width: 40 },
  ];
  [...new Map(board.lines.flatMap(line => line.jobs).map(job => [job.id, job])).values()].forEach(job => {
    const result=getProductionResult(job, asOf);
    actuals.addRow({ line: job.lineId, product: productLabel(job), order:job.orderNo, date:job.date, planned:job.quantityMt,
      actual:result.actualQuantityMt??'',variance:result.varianceMt??'',plannedHours:job.durationMinutes/60,
      elapsedHours:result.elapsedMinutes===null?'':result.elapsedMinutes/60,
      start:job.actualStart?fullDateTime(job.actualStart):'',end:job.actualEnd?fullDateTime(job.actualEnd):'',
      downtimeHours:result.downtimeMinutes/60,netHours:result.netProductionMinutes===null?'':result.netProductionMinutes/60,
      dailyDowntimeHours:getDowntimeMinutesForWindow([job],board.start,board.end,asOf)/60,
      status:jobStatusLabel(job),note:job.completionNote??'',issue:job.issue?.reason||'' });
  });
  actuals.views=[{state:'frozen',ySplit:1}];
  actuals.autoFilter='A1:Q1';
  for(const column of ['planned','actual','variance','plannedHours','elapsedHours','downtimeHours','netHours','dailyDowntimeHours'])actuals.getColumn(column).numFmt='#,##0.00';
  actuals.getRow(1).font={bold:true};
  actuals.eachRow(row=>{row.alignment={vertical:'top',wrapText:true};});
  addStopsSheet(workbook, state.jobs, asOf, { start: board.start, end: board.end });
  addAllocationsSheet(workbook, [...new Map([...board.lines.flatMap(l=>l.jobs),...board.backlog].map(job=>[job.id,job])).values()]);
  const buffer = await workbook.xlsx.writeBuffer();
  saveBlob(new Blob([buffer as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'Millplan_' + board.date + '.xlsx');
}
export function printReport() { window.print(); }

export async function exportRangeExcel(report:ProductionReport,state:AppState) {
  const {default:ExcelJS}=await import('exceljs');
  const workbook=new ExcelJS.Workbook();const asOf=Date.now();workbook.creator='Millplan';workbook.created=new Date();
  const summary=workbook.addWorksheet('Summary');
  summary.addRow([state.settings.siteName]);
  summary.addRow(['Planning dates',report.selection.from,report.selection.to,'Line',report.selection.lineId]);
  summary.addRow([report.scope ? 'Filtered History records, across all pages. Cancelled quantities are excluded from planned totals.' : 'Records are selected by planning date. Carry-over is listed once. Cancelled quantities are excluded from planned totals.']);
  summary.addRow(['Actual output',report.recordedCount?report.actualMt:'Not recorded','MT',`${report.recordedCount} / ${report.completedCount} completed records have actual output`]);
  summary.addRow([report.scope ? 'Filtered report: capacity and utilisation are omitted; see Report filters for the selected conditions.' : 'Capacity includes production inside each daily window, including carry-over. It is planned utilisation, not OEE.']);
  summary.addRow(['Planning date','Line','Planned MT','Production hrs in day','Available hrs','Planned utilisation','Completed tasks','Actuals recorded','Actual MT']);
  for(const day of report.days)for(const line of day.lines){
    const jobs=report.jobs.filter(job=>job.date===day.date&&job.lineId===line.lineId);
    const completed=jobs.filter(job=>job.status==='completed');
    const recorded=completed.map(job => getProductionResult(job, asOf)).filter(result=>result.actualQuantityMt!==null);
    summary.addRow([day.date,line.lineId,line.plannedMt,report.scope?'':line.productionMinutes/60,report.scope?'':line.availableMinutes/60,report.scope?'':line.utilisation??'',completed.length,recorded.length,recorded.length?recorded.reduce((sum,result)=>sum+result.actualQuantityMt!,0):'']);
  }
  summary.columns.forEach((column,index)=>{column.width=[18,14,17,24,19,22,20,20,18][index]??20;});
  summary.getRow(1).font={bold:true,size:16};summary.getRow(6).font={bold:true};
  summary.views=[{state:'frozen',ySplit:6}];summary.autoFilter='A6:I6';
  for(const column of [3,4,5,9])summary.getColumn(column).numFmt='#,##0.00';summary.getColumn(6).numFmt='0%';
  const records=workbook.addWorksheet('Production records');
  records.columns=[
    {header:'Planning date',key:'date',width:17},{header:'Line',key:'line',width:10},{header:'Order reference',key:'order',width:24},
    {header:'Product',key:'product',width:20},{header:'Description',key:'description',width:30},{header:'Destination bin',key:'bin',width:20},
    {header:'Delivery mode',key:'mode',width:15},{header:'Bags',key:'bags',width:12},{header:'Planned MT',key:'planned',width:16},
    {header:'Actual MT',key:'actual',width:16},{header:'Actual - planned MT',key:'variance',width:23},
    {header:'Planned start (MYT)',key:'plannedStart',width:25},{header:'Planned end (MYT)',key:'plannedEnd',width:25},
    {header:'Actual start (MYT)',key:'actualStart',width:25},{header:'Actual end (MYT)',key:'actualEnd',width:25},
    {header:'Planned production hrs',key:'plannedHours',width:25},{header:'Actual elapsed hrs (includes stops)',key:'elapsedHours',width:35},
    {header:'Status',key:'status',width:22},{header:'Completion note',key:'note',width:45},{header:'Remarks',key:'remarks',width:40},{header:'Issue details',key:'issue',width:40},
    {header:'Recorded downtime hrs',key:'downtimeHours',width:26},{header:'Elapsed minus recorded stops hrs',key:'netHours',width:36},
  ];
  for(const job of report.jobs){
    const result=getProductionResult(job, asOf);
    records.addRow({date:job.date,line:job.lineId,order:job.orderNo,product:productLabel(job),description:job.description,bin:job.bin,mode:job.mode,bags:job.bagCount??'',planned:job.quantityMt,actual:result.actualQuantityMt??'',variance:result.varianceMt??'',
      plannedStart:job.plannedStart===null?'':fullDateTime(job.plannedStart),plannedEnd:job.plannedEnd===null?'':fullDateTime(job.plannedEnd),actualStart:job.actualStart?fullDateTime(job.actualStart):'',actualEnd:job.actualEnd?fullDateTime(job.actualEnd):'',
      plannedHours:job.durationMinutes/60,elapsedHours:result.elapsedMinutes===null?'':result.elapsedMinutes/60,
      downtimeHours:result.downtimeMinutes/60,netHours:result.netProductionMinutes===null?'':result.netProductionMinutes/60,
      status:job.quantityMt===0&&job.status==='pending'&&!job.issue?'Awaiting quantity':jobStatusLabel(job),note:job.completionNote??'',remarks:job.remarks,issue:job.issue?.reason??''});
  }
  records.views=[{state:'frozen',ySplit:1}];records.autoFilter='A1:W1';records.getRow(1).font={bold:true};
  for(const key of ['planned','actual','variance','plannedHours','elapsedHours','downtimeHours','netHours'])records.getColumn(key).numFmt='#,##0.00';
  records.eachRow(row=>{row.alignment={vertical:'top',wrapText:true};});
  if(report.scope){
    const filters=workbook.addWorksheet('Report filters');filters.addRow(['Filtered production history']);
    filters.addRow(['Matching records',report.jobs.length]);filters.addRow(['Exported at (MYT)',fullDateTime(asOf)]);
    for(const condition of report.scope.filters)filters.addRow([condition]);
    filters.columns=[{width:90},{width:25}];filters.getRow(1).font={bold:true};filters.eachRow(row=>{row.alignment={wrapText:true,vertical:'top'};});
  }
  addStopsSheet(workbook,report.jobs,asOf);
  addAllocationsSheet(workbook,report.jobs);
  const buffer=await workbook.xlsx.writeBuffer();
  saveBlob(new Blob([buffer as BlobPart],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),report.scope?`Millplan_History_${report.selection.from}_${report.selection.to}.xlsx`:`Millplan_${report.selection.from}_${report.selection.to}_${report.selection.lineId}.xlsx`);
}

/** Daily exports clip totals to the business-day window; range exports list each selected job's full stops. */
function addStopsSheet(workbook: Workbook, jobs: readonly Job[], asOf: number, window?: { start: number; end: number }) {
  const sheet = workbook.addWorksheet('Production stops');
  sheet.columns = [
    { header: 'Planning date', key: 'date', width: 17 }, { header: 'Line', key: 'line', width: 10 },
    { header: 'Product', key: 'product', width: 22 }, { header: 'Order reference', key: 'order', width: 24 },
    { header: 'Pause start (MYT)', key: 'start', width: 26 }, { header: 'Resumed / completed (MYT)', key: 'end', width: 29 },
    { header: window ? 'Minutes inside selected planning day' : 'Recorded stop minutes', key: 'minutes', width: 37 },
    { header: 'Reason', key: 'reason', width: 60 }, { header: 'State', key: 'state', width: 16 },
    { header: 'As of (MYT)', key: 'asOf', width: 26 },
  ];
  for (const job of jobs) for (const pause of job.pauseIntervals ?? []) {
    const start = Date.parse(pause.pausedAt);
    const end = pause.resumedAt ? Date.parse(pause.resumedAt) : asOf;
    const left = Math.max(start, window?.start ?? start);
    const right = Math.min(end, window?.end ?? end);
    if (window && (start >= window.end || end <= window.start)) continue;
    sheet.addRow({ date: job.date, line: job.lineId, product: productLabel(job), order: job.orderNo,
      start: fullDateTime(pause.pausedAt), end: pause.resumedAt ? fullDateTime(pause.resumedAt) : '',
      minutes: Math.max(0, right - left) / 60_000, reason: pause.reason, state: pause.resumedAt ? 'Closed' : 'Ongoing', asOf: fullDateTime(asOf) });
  }
  sheet.getColumn('minutes').numFmt = '#,##0.00';
  sheet.views = [{ state: 'frozen', ySplit: 1 }]; sheet.autoFilter = 'A1:J1';
  sheet.getRow(1).font = { bold: true };
  sheet.eachRow(row => { row.alignment = { vertical: 'top', wrapText: true }; });
}

/** Detail rows explain the card total; they are not additional production. */
function addAllocationsSheet(workbook: Workbook, jobs: readonly Job[]) {
  const sheet = workbook.addWorksheet('Order allocations');
  sheet.columns = [
    {header:'Card ID',key:'card',width:40}, {header:'Planning date',key:'date',width:16},
    {header:'Line',key:'line',width:10}, {header:'Product',key:'product',width:16},
    {header:'Full material code',key:'material',width:25}, {header:'DO no',key:'order',width:22},
    {header:'Customer / ship to',key:'customer',width:38}, {header:'Delivery date',key:'delivery',width:16},
    {header:'Planned allocation',key:'quantity',width:20}, {header:'Unit',key:'unit',width:12},
    {header:'Status',key:'status',width:18}, {header:'Source version',key:'version',width:16},
    {header:'Source quantity',key:'sourceQty',width:20},{header:'Confirmed demand (MT)',key:'confirmedMt',width:25},
    {header:'Effective order quantity',key:'effective',width:25},
  ];
  for (const job of jobs) for (const allocation of getJobSourceAllocations(job)) {
    const source = allocation.sourceSnapshot;
    sheet.addRow({card:job.id,date:job.date,line:job.lineId,product:productLabel(job),material:source.materialCode,
      order:source.doNo,customer:source.shipToParty||source.soldToParty||'',delivery:source.deliveryDate||'',
      sourceQty:source.quantity,confirmedMt:source.actualMt??"",effective:source.actualBags??source.actualMt??source.quantity,quantity:allocation.plannedQuantity,unit:source.unit,status:jobStatusLabel(job),version:allocation.sourceOrderVersion});
  }
  sheet.getRow(1).font={bold:true}; sheet.views=[{state:'frozen',ySplit:1}]; sheet.autoFilter='A1:O1';
  sheet.eachRow(row=>{row.alignment={vertical:'top',wrapText:true};});
}
