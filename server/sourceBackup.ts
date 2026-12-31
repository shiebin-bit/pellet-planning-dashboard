import { createHash } from "node:crypto";
import type pg from "pg";
import { validateWorkspaceBackup } from "../src/domain/backup";
import type { AppState } from "../src/domain/types";
import type { PortableSourceData, PortableSourceDataWithReviews, PortableSourceDiscrepancy, PortableWorkspaceBackupV3, SourceOrderFieldName, SourceOrderFields } from "../src/domain/sourceTypes";
import type { PortableInventoryData, PortableWorkspaceBackupV4 } from "../src/domain/inventoryTypes";
import type { PortableProductionProgress, PortableWorkspaceBackupV5 } from "../src/domain/productionProgress";
import { getJobSourceAllocations } from "../src/domain/jobSources";
import { SOURCE_REVIEWABLE_FIELD_NAMES } from "../src/domain/importReview";
import type { PortableBaselineHistory, PlanningControl } from "../src/domain/dailyImport";
import type { PortableWorkspaceBackupV6, PortableWorkspaceBackupV7, PortableWorkspaceBackupV8, PortableWorkspaceBackupV9, PortableWorkspaceBackupV10 } from "../src/domain/baselineBackup";
import type { PortableDailyPlanning } from '../src/domain/dailyPlanning';
import type { PortableHandoverData } from '../src/domain/handover';
import { validatePortableHandoverData } from '../src/domain/handover';

import type { OrderContext } from '../src/domain/sourceTypes';
import type { PortableCurrentBackup } from '../src/domain/baselineBackup';

export function currentBackup(...args: Parameters<typeof portableBackupV10>):PortableCurrentBackup {
  const result=portableBackupV10(...args);
  return result.sourceData.orders.some(row=>row.orderContext) ? {...result,schemaVersion:11} : result;
}

export function validateCurrentBackup(value:unknown):PortableCurrentBackup {
  const root=record(value,'backup');
  if(root.schemaVersion!==11) return validatePortableBackupV10(value);
  const source=record(root.sourceData,'sourceData');
  const contexts=new Map<string,OrderContext>();
  const orders=array(source.orders,'orders',100000).map(raw=>{
    const {orderContext,...order}=record(raw,'order');
    if(orderContext===undefined) return order;
    const ctx=record(orderContext,'order context');
    const origin=ctx.origin;
    if(origin!=='SAP' && origin!=='Manual' && origin!=='WhatsApp') throw new Error('Invalid order origin.');
    const context:OrderContext={origin};
    if(origin!=='SAP'){
      context.enteredBy=text(ctx.enteredBy,'entered by',200);
      context.originalDo=text(ctx.originalDo,'original DO',120);
      if(ctx.sapDo!==undefined) context.sapDo=text(ctx.sapDo,'SAP DO',120);
      if((context.sapDo??context.originalDo).toLowerCase()!==text(order.doNo,'DO',120).toLowerCase()) throw new Error('Order reference mismatch.');
    }
    if(ctx.verified!==undefined){
      const check=record(ctx.verified,'verification');
      exact(check,['by','at','action','reason'],'verification');
      context.verified={by:text(check.by,'verified by',200),at:timestamp(check.at,'verified at'),
        action:text(check.action,'action',120),reason:text(check.reason,'reason',1000)};
    }
    if(ctx.actualMt!==undefined){
      const mt=ctx.actualMt;
      if(origin!=='SAP'||(mt!==null&&(typeof mt!=='number'||mt<=0||!Number.isSafeInteger(Math.round(mt*1000))||Math.round(mt*1000)/1000!==mt)))throw new Error('Invalid SAP Bulk confirmation.');
      context.actualMt=mt;
    }
    if(ctx.actualBags!==undefined){
      if(origin!=='SAP'||typeof ctx.actualBags!=='number'||!Number.isSafeInteger(ctx.actualBags)||ctx.actualBags<=0||ctx.actualMt!==undefined)
        throw new Error('Invalid SAP bag quantity.');
      context.actualBags=ctx.actualBags;
    }
    if(ctx.edits!==undefined)context.edits=array(ctx.edits,'order edits',100000).map(raw=>{
      const e=record(raw,'order edit');exact(e,['by','at','reason','before','after'],'order edit');
      return {by:text(e.by,'editor',200),at:timestamp(e.at,'edit time'),reason:text(e.reason,'edit reason',1000),
        before:text(e.before,'previous details',32000),after:text(e.after,'updated details',32000)};
    });
    exact(ctx,Object.keys(context),'order context');
    contexts.set(text(order.id,'order ID',200),context);
    return order;
  });
  const legacy=validatePortableBackupV10({...root,schemaVersion:10,sourceData:{...source,orders}});
  const projections=new Map(legacy.inventory.orders.map(o=>[o.sourceOrderId,o]));
  const latest=new Map(legacy.sourceData.versions.map(v=>[v.sourceOrderId+'|'+v.version,v.fields]));
  for(const row of legacy.sourceData.orders) if(contexts.has(row.id)){
    row.orderContext=contexts.get(row.id);
    const actual=row.orderContext?.actualMt;
    const bags=row.orderContext?.actualBags;
    const fields=latest.get(row.id+'|'+row.latestVersion);
    const projection=projections.get(row.id);
    if(bags!==undefined && (fields?.unit!=='Bags'||projection?.orderedQuantityScaled!==bags))
      throw new Error('Bag quantity and effective demand disagree.');
    if(actual===undefined)continue;
    if(!fields||fields.unit!=='MT'||(actual??0)>fields.quantity||!projection||projection.orderedQuantityScaled!==Math.round((actual??0)*1000))
      throw new Error('Bulk confirmation and effective demand disagree.');
  }
  return {...legacy,schemaVersion:11};
}

export function validatePortableBackupV10(value:unknown):PortableWorkspaceBackupV10{
  const root=record(value,'backup');
  exact(root,['schemaVersion','exportedAt','planning','sourceData','inventory','productionProgress','baselineHistory','dailyPlanning','handoverNotes'],'backup');
  if(root.schemaVersion!==10)throw new Error('backup.schemaVersion must be 10.');
  const inventory=record(root.inventory,'backup.inventory');
  const rawOrders=array(inventory.orders,'backup.inventory.orders',100_000).map((value,index)=>{const row=record(value,`backup.inventory.orders[${index}]`);if(typeof row.useExistingStock!=="boolean")throw new Error(`backup.inventory.orders[${index}].useExistingStock must be boolean.`);return row;});
  const strippedOrders=rawOrders.map(({useExistingStock:_policy,...row})=>row);
  const legacy=validatePortableBackupV9({...root,schemaVersion:9,inventory:{...inventory,orders:strippedOrders}});
  return{...legacy,schemaVersion:10,inventory:{...legacy.inventory,orders:legacy.inventory.orders.map((row,index)=>({...row,useExistingStock:rawOrders[index].useExistingStock as boolean}))}};
}

export function validatePortableBackupV9(value:unknown):PortableWorkspaceBackupV9{
  const root=record(value,'backup');
  exact(root,['schemaVersion','exportedAt','planning','sourceData','inventory','productionProgress','baselineHistory','dailyPlanning','handoverNotes'],'backup');
  if(root.schemaVersion!==9)throw new Error('backup.schemaVersion must be 9.');
  const legacy=validatePortableBackupV8({schemaVersion:8,exportedAt:root.exportedAt,planning:root.planning,sourceData:root.sourceData,inventory:root.inventory,productionProgress:root.productionProgress,baselineHistory:root.baselineHistory,dailyPlanning:root.dailyPlanning});
  return{...legacy,schemaVersion:9,handoverNotes:validatePortableHandoverData(root.handoverNotes)};
}

export function validatePortableBackupV8(value:unknown):PortableWorkspaceBackupV8{
  const root=record(value,'backup');
  exact(root,['schemaVersion','exportedAt','planning','sourceData','inventory','productionProgress','baselineHistory','dailyPlanning'],'backup');
  if(root.schemaVersion!==8)throw new Error('backup.schemaVersion must be 8.');
  const source=record(root.sourceData,'backup.sourceData');
  exact(source,['imports','orders','versions','discrepancies'],'backup.sourceData');
  const notes=new Map<string,string>();
  const presence=new Map<string,import('../src/domain/sapPresence').SapPresence>();
  const legacyOrders=array(source.orders,'backup.sourceData.orders',100_000).map((value,index)=>{
    const path=`backup.sourceData.orders[${index}]`,row=record(value,path);
    exact(row,['id','doNo','materialCode','latestVersion','latestImportId','deliveryStatus','deliverySource','deliveryRecordedAt','deliveryReason','needsReview','manualNotes','updatedAt',...(row.sapPresence!==undefined?['sapPresence']:[])],path);
    const id=text(row.id,`${path}.id`,200),manualNotes=string(row.manualNotes,`${path}.manualNotes`,2_000);
    notes.set(id,manualNotes);
    if(row.sapPresence!==undefined){
      const p=record(row.sapPresence,'SAP presence');
      exact(p,['lastSeen','issueDate','unit','misses','comparedOn','fileKey',...(p.verifiedAt!==undefined?['verifiedAt']:[])],'SAP presence');
      if(p.unit!=='Bags'&&p.unit!=='MT')throw Error('Invalid SAP presence unit.');
      presence.set(id,{lastSeen:date(p.lastSeen,'last seen'),issueDate:date(p.issueDate,'issue date'),unit:p.unit,
        misses:integer(p.misses,'missing files',0),comparedOn:date(p.comparedOn,'comparison date'),fileKey:text(p.fileKey,'files',16384),
        ...(p.verifiedAt!==undefined?{verifiedAt:timestamp(p.verifiedAt,'verified at')}:{})});
    }
    const {manualNotes:_ignored,sapPresence:_presence,...legacy}=row;
    return legacy;
  });
  const legacy=validatePortableBackupV7({schemaVersion:7,exportedAt:root.exportedAt,planning:root.planning,
    sourceData:{...source,orders:legacyOrders},inventory:root.inventory,productionProgress:root.productionProgress,
    baselineHistory:root.baselineHistory,dailyPlanning:root.dailyPlanning});
  return{...legacy,schemaVersion:8,sourceData:{...legacy.sourceData,orders:legacy.sourceData.orders.map(order=>({...order,manualNotes:notes.get(order.id)!,...(presence.has(order.id)?{sapPresence:presence.get(order.id)}:{})}))}};
}

export function validatePortableBackupV7(value:unknown):PortableWorkspaceBackupV7{
  const root=record(value,'backup');
  exact(root,['schemaVersion','exportedAt','planning','sourceData','inventory','productionProgress','baselineHistory','dailyPlanning'],'backup');
  if(root.schemaVersion!==7)throw new Error('backup.schemaVersion must be 7.');
  const legacy=validatePortableBackupV6({schemaVersion:6,exportedAt:root.exportedAt,planning:root.planning,sourceData:root.sourceData,inventory:root.inventory,productionProgress:root.productionProgress,baselineHistory:root.baselineHistory});
  if(legacy.planning.jobs.some(job=>job.continuationPlan))throw new Error('backup.planning must not duplicate V7 continuation reservations.');
  return{...legacy,schemaVersion:7,dailyPlanning:validatePortableDailyPlanning(root.dailyPlanning,legacy)};
}

export function validatePortableBackupV6(value: unknown): PortableWorkspaceBackupV6 {
  const root=record(value,"backup");
  exact(root,["schemaVersion","exportedAt","planning","sourceData","inventory","productionProgress","baselineHistory"],"backup");
  if(root.schemaVersion!==6)throw new Error("backup.schemaVersion must be 6.");
  const legacy=validatePortableBackupV5Internal({schemaVersion:5,exportedAt:root.exportedAt,planning:root.planning,sourceData:root.sourceData,inventory:root.inventory,productionProgress:root.productionProgress},true);
  return{...legacy,schemaVersion:6,baselineHistory:validatePortableBaselineHistory(root.baselineHistory,legacy)};
}

export function validatePortableBackupV4(value: unknown): PortableWorkspaceBackupV4 {
  return validatePortableBackupV4Internal(value,false);
}
function validatePortableBackupV4Internal(value: unknown,allowReportedDifferences:boolean): PortableWorkspaceBackupV4 {
  const root = record(value, "backup");
  exact(root, ["schemaVersion", "exportedAt", "planning", "sourceData", "inventory"], "backup");
  if (root.schemaVersion !== 4) throw new Error("backup.schemaVersion must be 4.");
  const legacy = validatePortableBackupV3({ schemaVersion: 3, exportedAt: root.exportedAt, planning: root.planning, sourceData: root.sourceData });
  return { schemaVersion: 4, exportedAt: legacy.exportedAt, planning: legacy.planning, sourceData: legacy.sourceData,
    inventory: validatePortableInventoryData(root.inventory, legacy.sourceData, legacy.planning,allowReportedDifferences) };
}

export function validatePortableBackupV5(value: unknown): PortableWorkspaceBackupV5 {
  return validatePortableBackupV5Internal(value,false);
}
function validatePortableBackupV5Internal(value: unknown,allowReportedDifferences:boolean): PortableWorkspaceBackupV5 {
  const root = record(value, "backup");
  exact(root, ["schemaVersion", "exportedAt", "planning", "sourceData", "inventory", "productionProgress"], "backup");
  if (root.schemaVersion !== 5) throw new Error("backup.schemaVersion must be 5.");
  const rawSource = record(root.sourceData, "backup.sourceData");
  exact(rawSource, ["imports", "orders", "versions", "discrepancies"], "backup.sourceData");
  const legacy = validatePortableBackupV4Internal({ schemaVersion: 4, exportedAt: root.exportedAt, planning: root.planning,
    sourceData: { imports: rawSource.imports, orders: rawSource.orders, versions: rawSource.versions }, inventory: root.inventory },allowReportedDifferences);
  const discrepancies = validatePortableDiscrepancies(rawSource.discrepancies, legacy.sourceData);
  const productionProgress = validatePortableProductionProgress(root.productionProgress, legacy.planning);
  return { schemaVersion: 5, exportedAt: legacy.exportedAt, planning: legacy.planning,
    sourceData: { ...legacy.sourceData, discrepancies }, inventory: legacy.inventory, productionProgress };
}

function validatePortableDiscrepancies(value: unknown, sourceData: PortableSourceData): PortableSourceDiscrepancy[] {
  const importIds = new Set(sourceData.imports.map(row => row.id));
  const orderById = new Map(sourceData.orders.map(row => [row.id, row]));
  const versions = new Map(sourceData.versions.map(row => [`${row.sourceOrderId}\0${row.version}`, row]));
  const rows = array(value, "backup.sourceData.discrepancies", 500_000).map((item, index) => {
    const path = `backup.sourceData.discrepancies[${index}]`; const row = record(item, path);
    exact(row, ["id","sourceOrderId","importId","observedSourceVersion","candidateFields","candidateHash","changedFields","status","createdAt","resolvedAt","resolutionReason","selectedFields","appliedSourceVersion"], path);
    if (row.status !== "pending" && row.status !== "applied" && row.status !== "dismissed") throw new Error(`${path}.status is invalid.`);
    const status = row.status;
    const candidateFields = sourceFields(row.candidateFields, `${path}.candidateFields`);
    const changedFields = array(row.changedFields, `${path}.changedFields`, SOURCE_REVIEWABLE_FIELD_NAMES.length).map((field, fieldIndex) => {
      if (typeof field !== "string" || !(SOURCE_REVIEWABLE_FIELD_NAMES as readonly string[]).includes(field)) throw new Error(`${path}.changedFields[${fieldIndex}] is invalid.`);
      return field as SourceOrderFieldName;
    });
    if (!changedFields.length || new Set(changedFields).size !== changedFields.length) throw new Error(`${path}.changedFields must be nonempty and unique.`);
    const selectedFields = row.selectedFields === null ? null : array(row.selectedFields, `${path}.selectedFields`, SOURCE_REVIEWABLE_FIELD_NAMES.length).map((field, fieldIndex) => {
      if (typeof field !== "string" || !(SOURCE_REVIEWABLE_FIELD_NAMES as readonly string[]).includes(field)) throw new Error(`${path}.selectedFields[${fieldIndex}] is invalid.`);
      return field as SourceOrderFieldName;
    });
    if (selectedFields && (!selectedFields.length || new Set(selectedFields).size !== selectedFields.length || selectedFields.some(field => !changedFields.includes(field)))) throw new Error(`${path}.selectedFields must be a nonempty unique subset of changedFields.`);
    const result: PortableSourceDiscrepancy = { id: text(row.id, `${path}.id`, 200), sourceOrderId: text(row.sourceOrderId, `${path}.sourceOrderId`, 200),
      importId: text(row.importId, `${path}.importId`, 200), observedSourceVersion: integer(row.observedSourceVersion, `${path}.observedSourceVersion`, 1),
      candidateFields, candidateHash: sha256(row.candidateHash, `${path}.candidateHash`), changedFields, status,
      createdAt: timestamp(row.createdAt, `${path}.createdAt`), resolvedAt: nullableTimestamp(row.resolvedAt, `${path}.resolvedAt`),
      resolutionReason: nullableText(row.resolutionReason, `${path}.resolutionReason`, 1_000), selectedFields,
      appliedSourceVersion: row.appliedSourceVersion === null ? null : integer(row.appliedSourceVersion, `${path}.appliedSourceVersion`, 1) };
    if (result.candidateHash !== reviewFieldsHash(result.candidateFields)) throw new Error(`${path}.candidateHash does not match reviewable candidate fields.`);
    if (status === "pending" && (result.resolvedAt || result.resolutionReason || result.selectedFields || result.appliedSourceVersion)) throw new Error(`${path} pending resolution fields must be null.`);
    if (status === "applied" && (!result.resolvedAt || !result.resolutionReason?.trim() || !result.selectedFields || result.appliedSourceVersion === null)) throw new Error(`${path} applied resolution is incomplete.`);
    if (status === "dismissed" && (!result.resolvedAt || !result.resolutionReason?.trim() || result.selectedFields || result.appliedSourceVersion !== null)) throw new Error(`${path} dismissed resolution is invalid.`);
    return result;
  });
  unique(rows.map(row => row.id), "source discrepancy id");
  unique(rows.map(row => `${row.sourceOrderId}\0${row.importId}\0${row.candidateHash}`), "source discrepancy identity");
  for (const row of rows) {
    const order = orderById.get(row.sourceOrderId);
    const observed = versions.get(`${row.sourceOrderId}\0${row.observedSourceVersion}`);
    if (!order || !observed || !importIds.has(row.importId)) throw new Error("A source discrepancy contains an orphan reference.");
    const differences = SOURCE_REVIEWABLE_FIELD_NAMES.filter(field => JSON.stringify(observed.fields[field]) !== JSON.stringify(row.candidateFields[field]));
    if (differences.length !== row.changedFields.length || differences.some(field => !row.changedFields.includes(field))) throw new Error("A source discrepancy changedFields value does not match its observed source version.");
    if (row.appliedSourceVersion !== null) {
      const applied = versions.get(`${row.sourceOrderId}\0${row.appliedSourceVersion}`);
      if (!applied || applied.importId !== row.importId || row.appliedSourceVersion > order.latestVersion) throw new Error("An applied source discrepancy does not match an applied source version.");
    }
  }
  return rows;
}

function validatePortableProductionProgress(value: unknown, planning: AppState): PortableProductionProgress {
  const root = record(value, "backup.productionProgress"); exact(root, ["samples", "resets"], "backup.productionProgress");
  const jobIds = new Set(planning.jobs.map(job => job.id));
  const samples = array(root.samples, "backup.productionProgress.samples", 1_000_000).map((item,index) => {
    const path=`backup.productionProgress.samples[${index}]`,row=record(item,path);
    exact(row,["id","jobId","commandId","cumulativeScaled","sampledAt","recordedAt","source","trustworthy","untrustedReason"],path);
    if(row.source!=="operator-live"&&row.source!=="completion")throw new Error(`${path}.source is invalid.`);
    const trustworthy=bool(row.trustworthy,`${path}.trustworthy`),untrustedReason=nullableText(row.untrustedReason,`${path}.untrustedReason`,1000);
    if(trustworthy ? untrustedReason!==null : !untrustedReason?.trim())throw new Error(`${path} trust metadata is invalid.`);
    const cumulativeScaled=text(row.cumulativeScaled,`${path}.cumulativeScaled`,30);if(!/^\d+$/.test(cumulativeScaled)||BigInt(cumulativeScaled)>BigInt(Number.MAX_SAFE_INTEGER))throw new Error(`${path}.cumulativeScaled is invalid.`);
    const sampledAt=timestamp(row.sampledAt,`${path}.sampledAt`),recordedAt=timestamp(row.recordedAt,`${path}.recordedAt`);if(sampledAt>recordedAt)throw new Error(`${path}.sampledAt cannot be after recordedAt.`);
    return{id:text(row.id,`${path}.id`,200),jobId:text(row.jobId,`${path}.jobId`,200),commandId:text(row.commandId,`${path}.commandId`,200),cumulativeScaled,
      sampledAt,recordedAt,source:row.source as "operator-live"|"completion",trustworthy,untrustedReason};
  });
  const resets=array(root.resets,"backup.productionProgress.resets",1_000_000).map((item,index)=>{const path=`backup.productionProgress.resets[${index}]`,row=record(item,path);
    exact(row,["id","jobId","commandId","resetAt","reason"],path);return{id:text(row.id,`${path}.id`,200),jobId:text(row.jobId,`${path}.jobId`,200),commandId:text(row.commandId,`${path}.commandId`,200),resetAt:timestamp(row.resetAt,`${path}.resetAt`),reason:text(row.reason,`${path}.reason`,1000)};});
  unique(samples.map(row=>row.id),"progress sample id");unique(resets.map(row=>row.id),"progress reset id");unique([...samples,...resets].map(row=>row.commandId),"progress command id");
  for(const row of [...samples,...resets])if(!jobIds.has(row.jobId))throw new Error("Production progress refers to a missing production card.");
  return{samples,resets};
}

export function validatePortableInventoryData(value: unknown, sourceData: PortableSourceData, planning: AppState,allowReportedDifferences=false): PortableInventoryData {
  const root = record(value, "backup.inventory");
  exact(root, ["items", "imports", "baselineReports", "orders", "ledger", "reservations"], "backup.inventory");
  const items = array(root.items, "backup.inventory.items", 10_000).map((value,index)=>{
    const p=`backup.inventory.items[${index}]`,r=record(value,p);exact(r,["id","catalogId","materialCode","description","unit","bagWeightKg","strategy","targetQuantityScaled","extraType","extraValueScaled","needsReview","createdAt","updatedAt"],p);
    if(r.unit!=="Bags"&&r.unit!=="MT")throw new Error(`${p}.unit is invalid.`);if(r.bagWeightKg!==null&&r.bagWeightKg!==25&&r.bagWeightKg!==50)throw new Error(`${p}.bagWeightKg is invalid.`);if(r.strategy!==null&&r.strategy!=="mto"&&r.strategy!=="mts")throw new Error(`${p}.strategy is invalid.`);if(r.extraType!==null&&r.extraType!=="fixed"&&r.extraType!=="percent")throw new Error(`${p}.extraType is invalid.`);
    return{id:text(r.id,`${p}.id`,200),catalogId:r.catalogId===null?null:text(r.catalogId,`${p}.catalogId`,200),materialCode:text(r.materialCode,`${p}.materialCode`,120),description:string(r.description,`${p}.description`,200),unit:r.unit,bagWeightKg:r.bagWeightKg,strategy:r.strategy,targetQuantityScaled:r.targetQuantityScaled===null?null:safeInteger(r.targetQuantityScaled,`${p}.targetQuantityScaled`,0),extraType:r.extraType,extraValueScaled:r.extraValueScaled===null?null:safeInteger(r.extraValueScaled,`${p}.extraValueScaled`,1),needsReview:bool(r.needsReview,`${p}.needsReview`),createdAt:timestamp(r.createdAt,`${p}.createdAt`),updatedAt:timestamp(r.updatedAt,`${p}.updatedAt`)} as PortableInventoryData["items"][number];
  });
  const imports = array(root.imports,"backup.inventory.imports",10_000).map((value,index)=>{const p=`backup.inventory.imports[${index}]`,r=record(value,p);exact(r,["id","fileName","digest","semanticDigest","asOfDate","includedBaseline","packingBinTotalScaled","importedAt"],p);return{id:text(r.id,`${p}.id`,200),fileName:text(r.fileName,`${p}.fileName`,255),digest:sha256(r.digest,`${p}.digest`),semanticDigest:sha256(r.semanticDigest,`${p}.semanticDigest`),asOfDate:date(r.asOfDate,`${p}.asOfDate`),includedBaseline:bool(r.includedBaseline,`${p}.includedBaseline`),packingBinTotalScaled:r.packingBinTotalScaled===null?null:safeInteger(r.packingBinTotalScaled,`${p}.packingBinTotalScaled`,0),importedAt:timestamp(r.importedAt,`${p}.importedAt`)}});
  const baselineReports = array(root.baselineReports,"backup.inventory.baselineReports",100_000).map((value,index)=>{const p=`backup.inventory.baselineReports[${index}]`,r=record(value,p);exact(r,["importId","itemId","medication","fmrOmed","openingScaled","productionScaled","receivedScaled","salesReturnScaled","reworkScaled","issueScaled","closingScaled"],p);return{importId:text(r.importId,`${p}.importId`,200),itemId:text(r.itemId,`${p}.itemId`,200),medication:string(r.medication,`${p}.medication`,200),fmrOmed:string(r.fmrOmed,`${p}.fmrOmed`,200),openingScaled:safeInteger(r.openingScaled,`${p}.openingScaled`,0),productionScaled:safeInteger(r.productionScaled,`${p}.productionScaled`,0),receivedScaled:safeInteger(r.receivedScaled,`${p}.receivedScaled`,0),salesReturnScaled:safeInteger(r.salesReturnScaled,`${p}.salesReturnScaled`,0),reworkScaled:safeInteger(r.reworkScaled,`${p}.reworkScaled`,0),issueScaled:safeInteger(r.issueScaled,`${p}.issueScaled`,0),closingScaled:safeInteger(r.closingScaled,`${p}.closingScaled`,0)}});
  const orders = array(root.orders,"backup.inventory.orders",100_000).map((value,index)=>{const p=`backup.inventory.orders[${index}]`,r=record(value,p);exact(r,["sourceOrderId","itemId","dueDate","orderedQuantityScaled","medication","fmrOmed","historicalStatus","manualMedication","manualFmrOmed","manualDueDate","needsReview","createdAt","updatedAt"],p);if(r.historicalStatus!=="pending"&&r.historicalStatus!=="done"&&r.historicalStatus!=="out")throw new Error(`${p}.historicalStatus is invalid.`);return{sourceOrderId:text(r.sourceOrderId,`${p}.sourceOrderId`,200),itemId:text(r.itemId,`${p}.itemId`,200),dueDate:date(r.dueDate,`${p}.dueDate`),orderedQuantityScaled:safeInteger(r.orderedQuantityScaled,`${p}.orderedQuantityScaled`,0),medication:string(r.medication,`${p}.medication`,200),fmrOmed:string(r.fmrOmed,`${p}.fmrOmed`,200),historicalStatus:r.historicalStatus,manualMedication:bool(r.manualMedication,`${p}.manualMedication`),manualFmrOmed:bool(r.manualFmrOmed,`${p}.manualFmrOmed`),manualDueDate:bool(r.manualDueDate,`${p}.manualDueDate`),needsReview:bool(r.needsReview,`${p}.needsReview`),createdAt:timestamp(r.createdAt,`${p}.createdAt`),updatedAt:timestamp(r.updatedAt,`${p}.updatedAt`)} as PortableInventoryData["orders"][number];});
  const movementTypes=new Set(["baseline","production","received","return","rework","dispatch","adjustment","reversal"]);
  const ledger = array(root.ledger,"backup.inventory.ledger",1_000_000).map((value,index)=>{const p=`backup.inventory.ledger[${index}]`,r=record(value,p);exact(r,["id","itemId","medication","fmrOmed","movementType","quantityDeltaScaled","occurredOn","recordedAt","postingKey","sourceOrderId","jobId","reversesMovementId","importId","note","metadata"],p);if(typeof r.movementType!=="string"||!movementTypes.has(r.movementType))throw new Error(`${p}.movementType is invalid.`);const metadata=record(r.metadata,`${p}.metadata`);return{id:text(r.id,`${p}.id`,200),itemId:text(r.itemId,`${p}.itemId`,200),medication:string(r.medication,`${p}.medication`,200),fmrOmed:string(r.fmrOmed,`${p}.fmrOmed`,200),movementType:r.movementType as PortableInventoryData["ledger"][number]["movementType"],quantityDeltaScaled:nonzeroSafeInteger(r.quantityDeltaScaled,`${p}.quantityDeltaScaled`),occurredOn:date(r.occurredOn,`${p}.occurredOn`),recordedAt:timestamp(r.recordedAt,`${p}.recordedAt`),postingKey:text(r.postingKey,`${p}.postingKey`,200),sourceOrderId:r.sourceOrderId===null?null:text(r.sourceOrderId,`${p}.sourceOrderId`,200),jobId:r.jobId===null?null:text(r.jobId,`${p}.jobId`,200),reversesMovementId:r.reversesMovementId===null?null:text(r.reversesMovementId,`${p}.reversesMovementId`,200),importId:r.importId===null?null:text(r.importId,`${p}.importId`,200),note:r.note===null?null:string(r.note,`${p}.note`,1000),metadata}});
  const reservations = array(root.reservations,"backup.inventory.reservations",100_000).map((value,index)=>{const p=`backup.inventory.reservations[${index}]`,r=record(value,p);exact(r,["sourceOrderId","itemId","medication","fmrOmed","quantityScaled","updatedAt"],p);return{sourceOrderId:text(r.sourceOrderId,`${p}.sourceOrderId`,200),itemId:text(r.itemId,`${p}.itemId`,200),medication:string(r.medication,`${p}.medication`,200),fmrOmed:string(r.fmrOmed,`${p}.fmrOmed`,200),quantityScaled:safeInteger(r.quantityScaled,`${p}.quantityScaled`,0),updatedAt:timestamp(r.updatedAt,`${p}.updatedAt`)}});
  unique(items.map(r=>r.id),"inventory item id");unique(items.map(r=>r.materialCode.trim().toLowerCase()),"inventory material code");unique(imports.map(r=>r.id),"inventory import id");unique(imports.map(r=>r.semanticDigest),"inventory import digest");unique(orders.map(r=>r.sourceOrderId),"inventory order");unique(ledger.map(r=>r.id),"inventory movement id");unique(ledger.map(r=>r.postingKey),"inventory posting key");unique(reservations.map(r=>r.sourceOrderId),"inventory reservation");
  const itemIds=new Set(items.map(r=>r.id)),importIds=new Set(imports.map(r=>r.id)),sourceIds=new Set(sourceData.orders.map(r=>r.id)),jobIds=new Set(planning.jobs.map(r=>r.id)),movementIds=new Set(ledger.map(r=>r.id));
  const baselineKeys=new Set<string>();for(const r of baselineReports){if(!itemIds.has(r.itemId)||!importIds.has(r.importId))throw new Error("Inventory baseline refers to a missing item or import.");const key=`${r.importId}\0${r.itemId}\0${r.medication}\0${r.fmrOmed}`;if(baselineKeys.has(key))throw new Error("Backup contains a duplicate inventory baseline row.");baselineKeys.add(key);if(!allowReportedDifferences&&r.openingScaled+r.productionScaled+r.receivedScaled+r.salesReturnScaled-r.reworkScaled-r.issueScaled!==r.closingScaled)throw new Error("An inventory baseline row does not balance.");}
  for(const r of orders)if(!itemIds.has(r.itemId)||!sourceIds.has(r.sourceOrderId))throw new Error("Inventory order refers to a missing item or source order.");
  const movementById=new Map(ledger.map(r=>[r.id,r]));const balances=new Map<string,number>();
  const inventoryById=new Map(items.map(item=>[item.id,item]));
  for(const job of planning.jobs){if(!job.inventoryItemId)continue;const item=inventoryById.get(job.inventoryItemId);if(!item||item.materialCode.trim().toUpperCase()!==job.productCode.trim().toUpperCase()||(item.unit==='Bags')!==(job.mode==='bags'))throw new Error('A planning card refers to a missing or mismatched inventory product.');}
  for(const order of orders){const source=sourceData.orders.find(row=>row.id===order.sourceOrderId),item=inventoryById.get(order.itemId);const latest=sourceData.versions.find(row=>row.sourceOrderId===order.sourceOrderId&&row.version===source?.latestVersion);if(!source||!item||!latest||latest.fields.materialCode.trim().toUpperCase()!==item.materialCode.trim().toUpperCase()||latest.fields.unit!==item.unit)throw new Error('An inventory order does not match its latest source product.');}
  const reversedDispatch=new Map<string,number>();
  for(const row of ledger){
    if(row.jobId){const job=planning.jobs.find(job=>job.id===row.jobId);const sources=job?new Set(getJobSourceAllocations(job).map(allocation=>allocation.sourceOrderId)):new Set<string>();if(!job||job.inventoryItemId!==row.itemId||(row.sourceOrderId!==null&&!sources.has(row.sourceOrderId))||(job.medication??'')!==row.medication||(job.fmrOmed??'')!==row.fmrOmed)throw new Error('A production movement does not match its card.');}
    if(!row.reversesMovementId)continue;
    const original=movementById.get(row.reversesMovementId);
    if(!original||original.id===row.id||original.recordedAt>row.recordedAt||original.sourceOrderId!==row.sourceOrderId||original.jobId!==row.jobId||!['production','dispatch'].includes(original.movementType))throw new Error('A correction refers to an invalid original movement.');
    const seen=new Set([row.id]);let cursor:typeof original|undefined=original;while(cursor){if(seen.has(cursor.id))throw new Error('Inventory corrections contain a cycle.');seen.add(cursor.id);cursor=cursor.reversesMovementId?movementById.get(cursor.reversesMovementId):undefined;}
    if(original.movementType==='dispatch'){if(row.movementType!=='reversal'||row.quantityDeltaScaled<=0)throw new Error('A delivery reversal must return stock.');const total=(reversedDispatch.get(original.id)??0)+row.quantityDeltaScaled;if(total>-original.quantityDeltaScaled)throw new Error('Delivery reversals exceed the original pickup.');reversedDispatch.set(original.id,total);}
    else if(row.movementType!=='production'&&row.movementType!=='reversal')throw new Error('A production correction has an invalid type.');
  }
  const dailyBalances=new Map<string,number>();
  for(const r of ledger){if(!itemIds.has(r.itemId)||r.importId&&!importIds.has(r.importId)||r.sourceOrderId&&!sourceIds.has(r.sourceOrderId)||r.jobId&&!jobIds.has(r.jobId)||r.reversesMovementId&&!movementIds.has(r.reversesMovementId))throw new Error("Inventory movement contains an orphan reference.");if(["baseline","production","received","return"].includes(r.movementType)&&r.quantityDeltaScaled<0)throw new Error("A positive inventory movement has a negative quantity.");if(["dispatch","rework"].includes(r.movementType)&&r.quantityDeltaScaled>0)throw new Error("An outbound inventory movement has a positive quantity.");if(r.movementType==="reversal"&&!r.reversesMovementId)throw new Error("An inventory reversal must refer to its original movement.");if(r.reversesMovementId){const original=movementById.get(r.reversesMovementId);if(!original||original.itemId!==r.itemId||original.medication!==r.medication||original.fmrOmed!==r.fmrOmed)throw new Error("An inventory correction does not match its original bucket.");}const dailyKey=`${r.occurredOn}\0${r.itemId}\0${r.medication}\0${r.fmrOmed}`;dailyBalances.set(dailyKey,(dailyBalances.get(dailyKey)??0)+r.quantityDeltaScaled);}
  for(const [dailyKey,delta] of [...dailyBalances].sort(([left],[right])=>left.localeCompare(right))){const [,itemId,medication,fmrOmed]=dailyKey.split('\0'),key=`${itemId}\0${medication}\0${fmrOmed}`,next=(balances.get(key)??0)+delta;if(next<0)throw new Error("Inventory backup replays to negative physical stock.");balances.set(key,next);}
  const orderBySource=new Map(orders.map(r=>[r.sourceOrderId,r])),reservedByBucket=new Map<string,number>();for(const r of reservations){const order=orderBySource.get(r.sourceOrderId);if(!itemIds.has(r.itemId)||!sourceIds.has(r.sourceOrderId)||!order||order.itemId!==r.itemId||order.medication!==r.medication||order.fmrOmed!==r.fmrOmed)throw new Error("Inventory reservation contains an orphan or mismatched reference.");const key=`${r.itemId}\0${r.medication}\0${r.fmrOmed}`;reservedByBucket.set(key,(reservedByBucket.get(key)??0)+r.quantityScaled);}for(const [key,reserved] of reservedByBucket)if(reserved>(balances.get(key)??0))throw new Error("Inventory reservations exceed physical stock.");
  return{items,imports,baselineReports,orders,ledger,reservations};
}

export function validatePortableBackupV3(value: unknown): PortableWorkspaceBackupV3 {
  const root = record(value, "backup");
  exact(root, ["schemaVersion", "exportedAt", "planning", "sourceData"], "backup");
  if (root.schemaVersion !== 3) throw new Error("backup.schemaVersion must be 3.");
  const exportedAt = timestamp(root.exportedAt, "backup.exportedAt");
  const planning = validateWorkspaceBackup(root.planning);
  const source = record(root.sourceData, "backup.sourceData");
  exact(source, ["imports", "orders", "versions"], "backup.sourceData");
  const imports = array(source.imports, "backup.sourceData.imports", 10_000).map((item, index) => {
    const path = `backup.sourceData.imports[${index}]`; const row = record(item, path);
    exact(row, ["id", "fileName", "sheetName", "digest", "semanticDigest", "asOfDate", "rowCount", "importedAt"], path);
    return { id: text(row.id, `${path}.id`, 200), fileName: text(row.fileName, `${path}.fileName`, 255), sheetName: text(row.sheetName, `${path}.sheetName`, 120), digest: sha256(row.digest, `${path}.digest`), semanticDigest: sha256(row.semanticDigest, `${path}.semanticDigest`), asOfDate: date(row.asOfDate, `${path}.asOfDate`), rowCount: integer(row.rowCount, `${path}.rowCount`, 0), importedAt: timestamp(row.importedAt, `${path}.importedAt`) };
  });
  const orders = array(source.orders, "backup.sourceData.orders", 100_000).map((item, index) => {
    const path = `backup.sourceData.orders[${index}]`; const row = record(item, path);
    exact(row, ["id", "doNo", "materialCode", "latestVersion", "latestImportId", "deliveryStatus", "deliverySource", "deliveryRecordedAt", "deliveryReason", "needsReview", "updatedAt"], path);
    if (row.deliveryStatus !== "pending" && row.deliveryStatus !== "delivered") throw new Error(`${path}.deliveryStatus is invalid.`);
    if (row.deliverySource !== null && row.deliverySource !== "import" && row.deliverySource !== "manual") throw new Error(`${path}.deliverySource is invalid.`);
    const deliveryStatus = row.deliveryStatus as "pending" | "delivered";
    const deliverySource = row.deliverySource as "import" | "manual" | null;
    const deliveryRecordedAt = nullableTimestamp(row.deliveryRecordedAt, `${path}.deliveryRecordedAt`);
    if (deliveryStatus === "delivered" && (!deliverySource || !deliveryRecordedAt)) throw new Error(`${path} delivered orders require a delivery source and recorded time.`);
    if (deliveryStatus === "pending" && (deliverySource !== null || deliveryRecordedAt !== null)) throw new Error(`${path} pending orders cannot have a delivery source or recorded time.`);
    return { id: text(row.id, `${path}.id`, 200), doNo: text(row.doNo, `${path}.doNo`, 120).trim(), materialCode: text(row.materialCode, `${path}.materialCode`, 120).trim(), latestVersion: integer(row.latestVersion, `${path}.latestVersion`, 1), latestImportId: text(row.latestImportId, `${path}.latestImportId`, 200), deliveryStatus, deliverySource, deliveryRecordedAt, deliveryReason: nullableText(row.deliveryReason, `${path}.deliveryReason`, 1_000), needsReview: bool(row.needsReview, `${path}.needsReview`), updatedAt: timestamp(row.updatedAt, `${path}.updatedAt`) };
  });
  const versions = array(source.versions, "backup.sourceData.versions", 500_000).map((item, index) => {
    const path = `backup.sourceData.versions[${index}]`; const row = record(item, path);
    exact(row, ["sourceOrderId", "version", "importId", "fields", "contentHash", "createdAt"], path);
    return { sourceOrderId: text(row.sourceOrderId, `${path}.sourceOrderId`, 200), version: integer(row.version, `${path}.version`, 1), importId: text(row.importId, `${path}.importId`, 200), fields: sourceFields(row.fields, `${path}.fields`), contentHash: sha256(row.contentHash, `${path}.contentHash`), createdAt: timestamp(row.createdAt, `${path}.createdAt`) };
  });
  unique(imports.map(row => row.id), "import id"); unique(orders.map(row => row.id), "source order id");
  const importIds = new Set(imports.map(row => row.id)); const orderIds = new Set(orders.map(row => row.id));
  for (const row of orders) if (!importIds.has(row.latestImportId)) throw new Error(`Source order ${row.id} refers to a missing import.`);
  const versionKeys = new Set<string>();
  const versionByKey = new Map<string, (typeof versions)[number]>();
  for (const row of versions) {
    if (!orderIds.has(row.sourceOrderId) || !importIds.has(row.importId)) throw new Error("A source version refers to a missing order or import.");
    if (row.contentHash !== fieldsHash(row.fields)) throw new Error("A source version content hash does not match its fields.");
    const key = `${row.sourceOrderId}\u0000${row.version}`;
    if (versionKeys.has(key)) throw new Error("Backup contains a duplicate source order version.");
    versionKeys.add(key);
    versionByKey.set(key, row);
  }
  const businessKeys = new Set<string>();
  for (const order of orders) {
    const key = businessKey(order.doNo, order.materialCode);
    if (businessKeys.has(key)) throw new Error("Backup contains a duplicate DO number and material code.");
    businessKeys.add(key);
    const latest = versionByKey.get(`${order.id}\u0000${order.latestVersion}`);
    if (!latest) throw new Error(`Source order ${order.id} has no matching latest version.`);
    if (businessKey(latest.fields.doNo, latest.fields.materialCode) !== businessKey(order.doNo, order.materialCode)) throw new Error(`Source order ${order.id} does not match its latest version key.`);
  }
  const orderById = new Map(orders.map(order => [order.id, order]));
  for (const job of planning.jobs) for (const allocation of getJobSourceAllocations(job)) {
    if (!orderIds.has(allocation.sourceOrderId)) throw new Error(`Job ${job.id} refers to a missing source order.`);
    const order = orderById.get(allocation.sourceOrderId)!;
    if (allocation.sourceOrderVersion > order.latestVersion) throw new Error(`Job ${job.id} has an invalid source version.`);
    const sourceVersion = versionByKey.get(`${allocation.sourceOrderId}\u0000${allocation.sourceOrderVersion}`);
    if (!sourceVersion) throw new Error(`Job ${job.id} refers to a missing source version.`);
    const snapshot = allocation.sourceSnapshot;
    const fields = sourceVersion.fields;
    if (!snapshot || snapshot.doNo !== fields.doNo || snapshot.materialCode !== fields.materialCode || snapshot.description !== fields.description || snapshot.quantity !== fields.quantity || snapshot.unit !== fields.unit) {
      throw new Error(`Job ${job.id} source snapshot does not match its source version.`);
    }
    if (job.productCode !== snapshot.materialCode) {
      throw new Error(`Job ${job.id} planning fields do not match its source snapshot.`);
    }
    if (fields.unit === "Bags") {
      if (job.mode !== "bags" || job.bagCount === null || !job.bagWeightKgSnapshot || Math.abs(job.quantityMt - job.bagCount * job.bagWeightKgSnapshot / 1_000) > 1e-9) throw new Error(`Job ${job.id} bag conversion snapshot is inconsistent.`);
    } else if (job.mode !== "bulk" || job.bagCount !== null || job.bagWeightKgSnapshot !== undefined) {
      throw new Error(`Job ${job.id} bulk quantity snapshot is inconsistent.`);
    }
  }
  return { schemaVersion: 3, exportedAt, planning, sourceData: { imports, orders, versions } };
}

export async function exportSourceData(client: pg.Pool | pg.PoolClient): Promise<PortableSourceDataWithReviews> {
  // A PoolClient must not execute concurrent queries; pg 9 will reject that pattern.
  const imports = await client.query<any>("SELECT id, file_name, sheet_name, digest, semantic_digest, as_of_date::text AS as_of_date, row_count, imported_at FROM source_imports WHERE workspace_id = 1 ORDER BY imported_at, id");
  const orders = await client.query<any>("SELECT id, do_no, material_code, latest_version, latest_import_id, delivery_status, delivery_source, delivery_recorded_at, delivery_reason, needs_review, manual_notes, order_context, sap_presence, updated_at FROM source_orders WHERE workspace_id = 1 ORDER BY id");
  const versions = await client.query<any>("SELECT source_order_id, version, import_id, fields, content_hash, created_at FROM source_order_versions WHERE source_order_id IN (SELECT id FROM source_orders WHERE workspace_id = 1) ORDER BY source_order_id, version");
  const discrepancies = await client.query<any>("SELECT * FROM source_order_discrepancies WHERE workspace_id=1 ORDER BY created_at,id");
  return {
    imports: imports.rows.map((row: any) => ({ id: row.id, fileName: row.file_name, sheetName: row.sheet_name, digest: row.digest, semanticDigest: row.semantic_digest, asOfDate: dbDate(row.as_of_date), rowCount: row.row_count, importedAt: new Date(row.imported_at).toISOString() })),
    orders: orders.rows.map((row: any) => ({ id: row.id, doNo: row.do_no, materialCode: row.material_code, latestVersion: row.latest_version, latestImportId: row.latest_import_id, deliveryStatus: row.delivery_status, deliverySource: row.delivery_source, deliveryRecordedAt: row.delivery_recorded_at ? new Date(row.delivery_recorded_at).toISOString() : null, deliveryReason: row.delivery_reason, needsReview: row.needs_review, manualNotes: row.manual_notes, ...(row.order_context ? {orderContext:row.order_context} : {}), ...(row.sap_presence?{sapPresence:row.sap_presence}:{}), updatedAt: new Date(row.updated_at).toISOString() })),
    versions: versions.rows.map((row: any) => ({ sourceOrderId: row.source_order_id, version: row.version, importId: row.import_id, fields: row.fields, contentHash: row.content_hash, createdAt: new Date(row.created_at).toISOString() })),
    discrepancies: discrepancies.rows.map((row:any)=>({id:row.id,sourceOrderId:row.source_order_id,importId:row.import_id,observedSourceVersion:row.observed_source_version,candidateFields:row.candidate_fields,candidateHash:row.candidate_hash,changedFields:row.changed_fields,status:row.status,createdAt:new Date(row.created_at).toISOString(),resolvedAt:row.resolved_at?new Date(row.resolved_at).toISOString():null,resolutionReason:row.resolution_reason,selectedFields:row.selected_fields,appliedSourceVersion:row.applied_source_version})),
  };
}

export async function restoreSourceData(client: pg.PoolClient, data: PortableSourceData | PortableSourceDataWithReviews): Promise<void> {
  for (const rows of chunks(data.imports, 1_000)) await client.query(
    `INSERT INTO source_imports(id, workspace_id, file_name, sheet_name, digest, semantic_digest, as_of_date, row_count, imported_at)
     SELECT id, 1, file_name, sheet_name, digest, semantic_digest, as_of_date::date, row_count, imported_at::timestamptz
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, file_name text, sheet_name text, digest text, semantic_digest text, as_of_date text, row_count integer, imported_at text)`,
    [JSON.stringify(rows.map(row => ({ id: row.id, file_name: row.fileName, sheet_name: row.sheetName, digest: row.digest, semantic_digest: row.semanticDigest, as_of_date: row.asOfDate, row_count: row.rowCount, imported_at: row.importedAt })))],
  );
  for (const rows of chunks(data.orders, 1_000)) await client.query(
    `INSERT INTO source_orders(id, workspace_id, do_no, material_code, latest_version, latest_import_id, delivery_status, delivery_source, delivery_recorded_at, delivery_reason, needs_review, manual_notes, order_context, sap_presence, updated_at)
     SELECT id, 1, do_no, material_code, latest_version, latest_import_id, delivery_status, delivery_source, delivery_recorded_at::timestamptz, delivery_reason, needs_review, COALESCE(manual_notes,''), order_context, sap_presence, updated_at::timestamptz
       FROM jsonb_to_recordset($1::jsonb) AS x(id text, do_no text, material_code text, latest_version integer, latest_import_id text, delivery_status text, delivery_source text, delivery_recorded_at text, delivery_reason text, needs_review boolean, manual_notes text, order_context jsonb, sap_presence jsonb, updated_at text)`,
    [JSON.stringify(rows.map(row => ({ id: row.id, do_no: row.doNo, material_code: row.materialCode, latest_version: row.latestVersion, latest_import_id: row.latestImportId, delivery_status: row.deliveryStatus, delivery_source: row.deliverySource, delivery_recorded_at: row.deliveryRecordedAt, delivery_reason: row.deliveryReason, needs_review: row.needsReview, order_context: row.orderContext, sap_presence:row.sapPresence, manual_notes: row.manualNotes ?? '', updated_at: row.updatedAt })))],
  );
  for (const rows of chunks(data.versions, 1_000)) await client.query(
    `INSERT INTO source_order_versions(source_order_id, version, import_id, fields, content_hash, created_at)
     SELECT source_order_id, version, import_id, fields, content_hash, created_at::timestamptz
       FROM jsonb_to_recordset($1::jsonb) AS x(source_order_id text, version integer, import_id text, fields jsonb, content_hash text, created_at text)`,
    [JSON.stringify(rows.map(row => ({ source_order_id: row.sourceOrderId, version: row.version, import_id: row.importId, fields: row.fields, content_hash: row.contentHash, created_at: row.createdAt })))],
  );
  if ("discrepancies" in data) {
    for (const rows of chunks(data.discrepancies, 1_000)) await client.query(
      `INSERT INTO source_order_discrepancies(id,workspace_id,source_order_id,import_id,observed_source_version,candidate_fields,candidate_hash,changed_fields,status,created_at,resolved_at,resolution_reason,selected_fields,applied_source_version)
       SELECT id,1,source_order_id,import_id,observed_source_version,candidate_fields,candidate_hash,changed_fields,status,created_at::timestamptz,resolved_at::timestamptz,resolution_reason,selected_fields,applied_source_version
         FROM jsonb_to_recordset($1::jsonb) AS x(id text,source_order_id text,import_id text,observed_source_version integer,candidate_fields jsonb,candidate_hash text,changed_fields jsonb,status text,created_at text,resolved_at text,resolution_reason text,selected_fields jsonb,applied_source_version integer)`,
      [JSON.stringify(rows.map(row=>({id:row.id,source_order_id:row.sourceOrderId,import_id:row.importId,observed_source_version:row.observedSourceVersion,candidate_fields:row.candidateFields,candidate_hash:row.candidateHash,changed_fields:row.changedFields,status:row.status,created_at:row.createdAt,resolved_at:row.resolvedAt,resolution_reason:row.resolutionReason,selected_fields:row.selectedFields,applied_source_version:row.appliedSourceVersion})))],
    );
  }
}

export async function exportInventoryData(client: pg.Pool | pg.PoolClient): Promise<PortableInventoryData> {
  const items = await client.query<any>("SELECT * FROM inventory_items WHERE workspace_id=1 ORDER BY id");
  const imports = await client.query<any>("SELECT * FROM inventory_imports WHERE workspace_id=1 ORDER BY imported_at,id");
  const baseline = await client.query<any>("SELECT * FROM inventory_baseline_reports ORDER BY import_id,item_id,medication,fmr_omed");
  const orders = await client.query<any>("SELECT * FROM inventory_orders WHERE workspace_id=1 ORDER BY source_order_id");
  const ledger = await client.query<any>("SELECT * FROM inventory_ledger WHERE workspace_id=1 ORDER BY recorded_at,id");
  const reservations = await client.query<any>("SELECT * FROM inventory_reservations ORDER BY source_order_id");
  return {
    items: items.rows.map((r:any)=>({id:r.id,catalogId:r.catalog_id,materialCode:r.material_code,description:r.description,unit:r.unit,bagWeightKg:r.bag_weight_kg,strategy:r.strategy,targetQuantityScaled:nullableDbInteger(r.target_quantity_scaled),extraType:r.extra_type,extraValueScaled:nullableDbInteger(r.extra_value_scaled),needsReview:r.needs_review,createdAt:new Date(r.created_at).toISOString(),updatedAt:new Date(r.updated_at).toISOString()})),
    imports: imports.rows.map((r:any)=>({id:r.id,fileName:r.file_name,digest:r.digest,semanticDigest:r.semantic_digest,asOfDate:dbDate(r.as_of_date),includedBaseline:r.included_baseline,packingBinTotalScaled:nullableDbInteger(r.packing_bin_total_scaled),importedAt:new Date(r.imported_at).toISOString()})),
    baselineReports: baseline.rows.map((r:any)=>({importId:r.import_id,itemId:r.item_id,medication:r.medication,fmrOmed:r.fmr_omed,openingScaled:dbInteger(r.opening_scaled),productionScaled:dbInteger(r.production_scaled),receivedScaled:dbInteger(r.received_scaled),salesReturnScaled:dbInteger(r.sales_return_scaled),reworkScaled:dbInteger(r.rework_scaled),issueScaled:dbInteger(r.issue_scaled),closingScaled:dbInteger(r.closing_scaled)})),
    orders: orders.rows.map((r:any)=>({sourceOrderId:r.source_order_id,itemId:r.item_id,dueDate:dbDate(r.due_date),orderedQuantityScaled:dbInteger(r.ordered_quantity_scaled),medication:r.medication,fmrOmed:r.fmr_omed,historicalStatus:r.historical_status,manualMedication:r.manual_medication,manualFmrOmed:r.manual_fmr_omed,manualDueDate:r.manual_due_date,needsReview:r.needs_review,useExistingStock:r.use_existing_stock,createdAt:new Date(r.created_at).toISOString(),updatedAt:new Date(r.updated_at).toISOString()})),
    ledger: ledger.rows.map((r:any)=>({id:r.id,itemId:r.item_id,medication:r.medication,fmrOmed:r.fmr_omed,movementType:r.movement_type,quantityDeltaScaled:dbInteger(r.quantity_delta_scaled),occurredOn:dbDate(r.occurred_on),recordedAt:new Date(r.recorded_at).toISOString(),postingKey:r.posting_key,sourceOrderId:r.source_order_id,jobId:r.job_id,reversesMovementId:r.reverses_movement_id,importId:r.import_id,note:r.note,metadata:r.metadata})),
    reservations: reservations.rows.map((r:any)=>({sourceOrderId:r.source_order_id,itemId:r.item_id,medication:r.medication,fmrOmed:r.fmr_omed,quantityScaled:dbInteger(r.quantity_scaled),updatedAt:new Date(r.updated_at).toISOString()})),
  };
}

export async function clearInventoryData(client: pg.PoolClient): Promise<void> {
  await client.query("DELETE FROM inventory_reservations");
  await client.query("DELETE FROM inventory_baseline_reports");
  await client.query("DELETE FROM inventory_ledger WHERE workspace_id=1");
  await client.query("DELETE FROM inventory_orders WHERE workspace_id=1");
  await client.query("DELETE FROM inventory_imports WHERE workspace_id=1");
  await client.query("DELETE FROM inventory_items WHERE workspace_id=1");
}

export async function clearInventoryBusinessData(client:pg.PoolClient):Promise<void>{
  await client.query("DELETE FROM inventory_reservations");
  await client.query("DELETE FROM inventory_baseline_reports");
  await client.query("DELETE FROM inventory_ledger WHERE workspace_id=1");
  await client.query("DELETE FROM inventory_orders WHERE workspace_id=1");
  await client.query("DELETE FROM inventory_imports WHERE workspace_id=1");
}

export async function restoreInventoryData(client: pg.PoolClient, data: PortableInventoryData): Promise<void> {
  for(const rows of chunks(data.items,1000))await client.query(`INSERT INTO inventory_items(id,workspace_id,catalog_id,material_code,description,unit,bag_weight_kg,strategy,target_quantity_scaled,extra_type,extra_value_scaled,needs_review,created_at,updated_at)
    SELECT id,1,catalog_id,material_code,description,unit,bag_weight_kg,strategy,target_quantity_scaled,extra_type,extra_value_scaled,needs_review,created_at::timestamptz,updated_at::timestamptz FROM jsonb_to_recordset($1::jsonb) x(id text,catalog_id text,material_code text,description text,unit text,bag_weight_kg integer,strategy text,target_quantity_scaled bigint,extra_type text,extra_value_scaled bigint,needs_review boolean,created_at text,updated_at text)`,[JSON.stringify(rows.map(r=>({id:r.id,catalog_id:r.catalogId,material_code:r.materialCode,description:r.description,unit:r.unit,bag_weight_kg:r.bagWeightKg,strategy:r.strategy,target_quantity_scaled:r.targetQuantityScaled,extra_type:r.extraType,extra_value_scaled:r.extraValueScaled,needs_review:r.needsReview,created_at:r.createdAt,updated_at:r.updatedAt})))]);
  for(const rows of chunks(data.imports,1000))await client.query(`INSERT INTO inventory_imports(id,workspace_id,file_name,digest,semantic_digest,as_of_date,included_baseline,packing_bin_total_scaled,imported_at)
    SELECT id,1,file_name,digest,semantic_digest,as_of_date::date,included_baseline,packing_bin_total_scaled,imported_at::timestamptz FROM jsonb_to_recordset($1::jsonb) x(id text,file_name text,digest text,semantic_digest text,as_of_date text,included_baseline boolean,packing_bin_total_scaled bigint,imported_at text)`,[JSON.stringify(rows.map(r=>({id:r.id,file_name:r.fileName,digest:r.digest,semantic_digest:r.semanticDigest,as_of_date:r.asOfDate,included_baseline:r.includedBaseline,packing_bin_total_scaled:r.packingBinTotalScaled,imported_at:r.importedAt})))]);
  for(const rows of chunks(data.baselineReports,1000))await client.query(`INSERT INTO inventory_baseline_reports(import_id,item_id,medication,fmr_omed,opening_scaled,production_scaled,received_scaled,sales_return_scaled,rework_scaled,issue_scaled,closing_scaled)
    SELECT * FROM jsonb_to_recordset($1::jsonb) x(import_id text,item_id text,medication text,fmr_omed text,opening_scaled bigint,production_scaled bigint,received_scaled bigint,sales_return_scaled bigint,rework_scaled bigint,issue_scaled bigint,closing_scaled bigint)`,[JSON.stringify(rows.map(r=>({import_id:r.importId,item_id:r.itemId,medication:r.medication,fmr_omed:r.fmrOmed,opening_scaled:r.openingScaled,production_scaled:r.productionScaled,received_scaled:r.receivedScaled,sales_return_scaled:r.salesReturnScaled,rework_scaled:r.reworkScaled,issue_scaled:r.issueScaled,closing_scaled:r.closingScaled})))]);
  for(const rows of chunks(data.orders,1000))await client.query(`INSERT INTO inventory_orders(source_order_id,workspace_id,item_id,due_date,ordered_quantity_scaled,medication,fmr_omed,historical_status,manual_medication,manual_fmr_omed,manual_due_date,needs_review,use_existing_stock,created_at,updated_at)
    SELECT source_order_id,1,item_id,due_date::date,ordered_quantity_scaled,medication,fmr_omed,historical_status,manual_medication,manual_fmr_omed,manual_due_date,needs_review,use_existing_stock,created_at::timestamptz,updated_at::timestamptz FROM jsonb_to_recordset($1::jsonb) x(source_order_id text,item_id text,due_date text,ordered_quantity_scaled bigint,medication text,fmr_omed text,historical_status text,manual_medication boolean,manual_fmr_omed boolean,manual_due_date boolean,needs_review boolean,use_existing_stock boolean,created_at text,updated_at text)`,[JSON.stringify(rows.map(r=>({source_order_id:r.sourceOrderId,item_id:r.itemId,due_date:r.dueDate,ordered_quantity_scaled:r.orderedQuantityScaled,medication:r.medication,fmr_omed:r.fmrOmed,historical_status:r.historicalStatus,manual_medication:r.manualMedication,manual_fmr_omed:r.manualFmrOmed,manual_due_date:r.manualDueDate,needs_review:r.needsReview,use_existing_stock:r.useExistingStock??true,created_at:r.createdAt,updated_at:r.updatedAt})))]);
  for(const rows of chunks(data.ledger,1000))await client.query(`INSERT INTO inventory_ledger(id,workspace_id,item_id,medication,fmr_omed,movement_type,quantity_delta_scaled,occurred_on,recorded_at,posting_key,source_order_id,job_id,reverses_movement_id,import_id,note,metadata)
    SELECT id,1,item_id,medication,fmr_omed,movement_type,quantity_delta_scaled,occurred_on::date,recorded_at::timestamptz,posting_key,source_order_id,job_id,NULL,import_id,note,metadata FROM jsonb_to_recordset($1::jsonb) x(id text,item_id text,medication text,fmr_omed text,movement_type text,quantity_delta_scaled bigint,occurred_on text,recorded_at text,posting_key text,source_order_id text,job_id text,import_id text,note text,metadata jsonb)`,[JSON.stringify(rows.map(r=>({id:r.id,item_id:r.itemId,medication:r.medication,fmr_omed:r.fmrOmed,movement_type:r.movementType,quantity_delta_scaled:r.quantityDeltaScaled,occurred_on:r.occurredOn,recorded_at:r.recordedAt,posting_key:r.postingKey,source_order_id:r.sourceOrderId,job_id:r.jobId,import_id:r.importId,note:r.note,metadata:r.metadata})))]);
  for(const row of data.ledger)if(row.reversesMovementId)await client.query("UPDATE inventory_ledger SET reverses_movement_id=$2 WHERE id=$1",[row.id,row.reversesMovementId]);
  for(const rows of chunks(data.reservations,1000))await client.query(`INSERT INTO inventory_reservations(source_order_id,item_id,medication,fmr_omed,quantity_scaled,updated_at)
    SELECT source_order_id,item_id,medication,fmr_omed,quantity_scaled,updated_at::timestamptz FROM jsonb_to_recordset($1::jsonb) x(source_order_id text,item_id text,medication text,fmr_omed text,quantity_scaled bigint,updated_at text)`,[JSON.stringify(rows.map(r=>({source_order_id:r.sourceOrderId,item_id:r.itemId,medication:r.medication,fmr_omed:r.fmrOmed,quantity_scaled:r.quantityScaled,updated_at:r.updatedAt})))]);
}

export function portableBackup(planning: AppState, sourceData: PortableSourceData, exportedAt = new Date().toISOString()): PortableWorkspaceBackupV3 {
  return { schemaVersion: 3, exportedAt, planning, sourceData };
}

export function portableBackupV4(planning: AppState, sourceData: PortableSourceData, inventory: PortableInventoryData, exportedAt = new Date().toISOString()): PortableWorkspaceBackupV4 {
  return { schemaVersion: 4, exportedAt, planning, sourceData, inventory };
}

export function portableBackupV5(planning: AppState, sourceData: PortableSourceDataWithReviews, inventory: PortableInventoryData,
  productionProgress: PortableProductionProgress, exportedAt = new Date().toISOString()): PortableWorkspaceBackupV5 {
  return { schemaVersion: 5, exportedAt, planning, sourceData, inventory, productionProgress };
}

export async function exportBaselineHistory(client:pg.Pool|pg.PoolClient):Promise<PortableBaselineHistory>{
  const observations=await client.query<any>("SELECT * FROM source_order_observations WHERE workspace_id=1 ORDER BY as_of_date,created_at,id");
  const controls=await client.query<any>("SELECT source_order_id,planning_control,planning_control_reason,COALESCE(planning_control_updated_at,updated_at) updated_at FROM inventory_orders WHERE workspace_id=1 ORDER BY source_order_id");
  const events=await client.query<any>("SELECT * FROM planning_control_events WHERE workspace_id=1 ORDER BY occurred_at,id");
  const sourceImports=await client.query<any>("SELECT id,import_mode,daily_sheet_name FROM source_imports WHERE workspace_id=1 ORDER BY imported_at,id");
  const inventoryImports=await client.query<any>("SELECT id,import_mode,sheet_name FROM inventory_imports WHERE workspace_id=1 ORDER BY imported_at,id");
  const diagnostics=await client.query<any>("SELECT * FROM inventory_baseline_reports ORDER BY import_id,item_id,medication,fmr_omed");
  return{
    observations:observations.rows.map((r:any)=>({id:r.id,importId:r.import_id,sourceOrderId:r.source_order_id,asOfDate:dbDate(r.as_of_date),sourceRow:r.source_row,rawStatus:r.raw_status,effectiveStatus:r.effective_status,fields:r.fields,createdAt:new Date(r.created_at).toISOString()})),
    planningControls:controls.rows.map((r:any)=>({sourceOrderId:r.source_order_id,control:r.planning_control,reason:r.planning_control_reason,updatedAt:new Date(r.updated_at).toISOString()})),
    planningControlEvents:events.rows.map((r:any)=>({id:r.id,sourceOrderId:r.source_order_id,action:r.action,beforeControl:r.before_control,afterControl:r.after_control,reason:r.reason,occurredAt:new Date(r.occurred_at).toISOString()})),
    sourceImports:sourceImports.rows.map((r:any)=>({importId:r.id,importMode:r.import_mode,dailySheetName:r.daily_sheet_name})),
    inventoryImports:inventoryImports.rows.map((r:any)=>({importId:r.id,importMode:r.import_mode,sheetName:r.sheet_name})),
    reportDiagnostics:diagnostics.rows.map((r:any)=>({importId:r.import_id,itemId:r.item_id,medication:r.medication,fmrOmed:r.fmr_omed,calculatedClosingScaled:nullableDbInteger(r.calculated_closing_scaled),formulaDifferenceScaled:dbInteger(r.formula_difference_scaled),continuityDifferenceScaled:dbInteger(r.continuity_difference_scaled),reconciliationDifferenceScaled:dbInteger(r.reconciliation_difference_scaled)})),
  };
}

export async function restoreBaselineHistory(client:pg.PoolClient,data:PortableBaselineHistory):Promise<void>{
  for(const rows of chunks(data.sourceImports,1000))await client.query(`UPDATE source_imports i SET import_mode=x.import_mode,daily_sheet_name=x.daily_sheet_name FROM jsonb_to_recordset($1::jsonb)x(import_id text,import_mode text,daily_sheet_name text) WHERE i.id=x.import_id`,[JSON.stringify(rows.map(r=>({import_id:r.importId,import_mode:r.importMode,daily_sheet_name:r.dailySheetName})))]);
  for(const rows of chunks(data.inventoryImports,1000))await client.query(`UPDATE inventory_imports i SET import_mode=x.import_mode,sheet_name=x.sheet_name FROM jsonb_to_recordset($1::jsonb)x(import_id text,import_mode text,sheet_name text) WHERE i.id=x.import_id`,[JSON.stringify(rows.map(r=>({import_id:r.importId,import_mode:r.importMode,sheet_name:r.sheetName})))]);
  for(const rows of chunks(data.reportDiagnostics,1000))await client.query(`UPDATE inventory_baseline_reports b SET calculated_closing_scaled=x.calculated_closing_scaled,formula_difference_scaled=x.formula_difference_scaled,continuity_difference_scaled=x.continuity_difference_scaled,reconciliation_difference_scaled=x.reconciliation_difference_scaled FROM jsonb_to_recordset($1::jsonb)x(import_id text,item_id text,medication text,fmr_omed text,calculated_closing_scaled bigint,formula_difference_scaled bigint,continuity_difference_scaled bigint,reconciliation_difference_scaled bigint) WHERE b.import_id=x.import_id AND b.item_id=x.item_id AND b.medication=x.medication AND b.fmr_omed=x.fmr_omed`,[JSON.stringify(rows.map(r=>({import_id:r.importId,item_id:r.itemId,medication:r.medication,fmr_omed:r.fmrOmed,calculated_closing_scaled:r.calculatedClosingScaled,formula_difference_scaled:r.formulaDifferenceScaled,continuity_difference_scaled:r.continuityDifferenceScaled,reconciliation_difference_scaled:r.reconciliationDifferenceScaled})))]);
  for(const rows of chunks(data.planningControls,1000))await client.query(`UPDATE inventory_orders o SET planning_control=x.control,planning_control_reason=x.reason,planning_control_updated_at=x.updated_at::timestamptz FROM jsonb_to_recordset($1::jsonb)x(source_order_id text,control text,reason text,updated_at text) WHERE o.source_order_id=x.source_order_id`,[JSON.stringify(rows.map(r=>({source_order_id:r.sourceOrderId,control:r.control,reason:r.reason,updated_at:r.updatedAt})))]);
  for(const rows of chunks(data.observations,1000))await client.query(`INSERT INTO source_order_observations(id,workspace_id,import_id,source_order_id,as_of_date,source_row,raw_status,effective_status,fields,fields_hash,created_at) SELECT id,1,import_id,source_order_id,as_of_date::date,source_row,raw_status,effective_status,fields,$2,created_at::timestamptz FROM jsonb_to_recordset($1::jsonb)x(id text,import_id text,source_order_id text,as_of_date text,source_row integer,raw_status text,effective_status text,fields jsonb,created_at text)`,[JSON.stringify(rows.map(r=>({id:r.id,import_id:r.importId,source_order_id:r.sourceOrderId,as_of_date:r.asOfDate,source_row:r.sourceRow,raw_status:r.rawStatus,effective_status:r.effectiveStatus,fields:r.fields,created_at:r.createdAt}))),"restored-v6"]);
  for(const rows of chunks(data.planningControlEvents,1000))await client.query(`INSERT INTO planning_control_events(id,workspace_id,source_order_id,action,before_control,after_control,reason,occurred_at) SELECT id,1,source_order_id,action,before_control,after_control,reason,occurred_at::timestamptz FROM jsonb_to_recordset($1::jsonb)x(id text,source_order_id text,action text,before_control text,after_control text,reason text,occurred_at text)`,[JSON.stringify(rows.map(r=>({id:r.id,source_order_id:r.sourceOrderId,action:r.action,before_control:r.beforeControl,after_control:r.afterControl,reason:r.reason,occurred_at:r.occurredAt})))]);
}

export function portableBackupV6(planning:AppState,sourceData:PortableSourceDataWithReviews,inventory:PortableInventoryData,productionProgress:PortableProductionProgress,baselineHistory:PortableBaselineHistory,exportedAt=new Date().toISOString()):PortableWorkspaceBackupV6{
  return{schemaVersion:6,exportedAt,planning,sourceData,inventory,productionProgress,baselineHistory};
}

export function portableBackupV7(planning:AppState,sourceData:PortableSourceDataWithReviews,inventory:PortableInventoryData,productionProgress:PortableProductionProgress,baselineHistory:PortableBaselineHistory,dailyPlanning:PortableDailyPlanning,exportedAt=new Date().toISOString()):PortableWorkspaceBackupV7{return{schemaVersion:7,exportedAt,planning,sourceData,inventory,productionProgress,baselineHistory,dailyPlanning}}

export function portableBackupV8(planning:AppState,sourceData:PortableSourceDataWithReviews,inventory:PortableInventoryData,productionProgress:PortableProductionProgress,baselineHistory:PortableBaselineHistory,dailyPlanning:PortableDailyPlanning,exportedAt=new Date().toISOString()):PortableWorkspaceBackupV8{return{schemaVersion:8,exportedAt,planning,sourceData:{...sourceData,orders:sourceData.orders.map(order=>({...order,manualNotes:order.manualNotes??''}))},inventory,productionProgress,baselineHistory,dailyPlanning}}

export function portableBackupV9(planning:AppState,sourceData:PortableSourceDataWithReviews,inventory:PortableInventoryData,productionProgress:PortableProductionProgress,baselineHistory:PortableBaselineHistory,dailyPlanning:PortableDailyPlanning,handoverNotes:PortableHandoverData,exportedAt=new Date().toISOString()):PortableWorkspaceBackupV9{return{...portableBackupV8(planning,sourceData,inventory,productionProgress,baselineHistory,dailyPlanning,exportedAt),schemaVersion:9,handoverNotes:validatePortableHandoverData(handoverNotes)}}
export function portableBackupV10(planning:AppState,sourceData:PortableSourceDataWithReviews,inventory:PortableInventoryData,productionProgress:PortableProductionProgress,baselineHistory:PortableBaselineHistory,dailyPlanning:PortableDailyPlanning,handoverNotes:PortableHandoverData,exportedAt=new Date().toISOString()):PortableWorkspaceBackupV10{return{...portableBackupV9(planning,sourceData,inventory,productionProgress,baselineHistory,dailyPlanning,handoverNotes,exportedAt),schemaVersion:10,inventory:{...inventory,orders:inventory.orders.map(row=>({...row,useExistingStock:row.useExistingStock??true}))}}}

function validatePortableDailyPlanning(value:unknown,backup:PortableWorkspaceBackupV6):PortableDailyPlanning{
  const root=record(value,'backup.dailyPlanning');exact(root,['admissionBatches','orderAdmissions','continuationReservations'],'backup.dailyPlanning');
  const batches=array(root.admissionBatches,'backup.dailyPlanning.admissionBatches',100000).map((value,index)=>{const path=`backup.dailyPlanning.admissionBatches[${index}]`,row=record(value,path);exact(row,['id','targetDate','semanticDigest','acceptedAt','rowCount'],path);return{id:text(row.id,`${path}.id`,200),targetDate:date(row.targetDate,`${path}.targetDate`),semanticDigest:sha256(row.semanticDigest,`${path}.semanticDigest`),acceptedAt:timestamp(row.acceptedAt,`${path}.acceptedAt`),rowCount:integer(row.rowCount,`${path}.rowCount`,1)}});
  unique(batches.map(row=>row.id),'admission batch id');
  const batchIds=new Set(batches.map(row=>row.id)),sourceIds=new Set(backup.sourceData.orders.map(row=>row.id)),inventoryOrderIds=new Set(backup.inventory.orders.map(row=>row.sourceOrderId)),jobs=new Map(backup.planning.jobs.map(row=>[row.id,row]));
  const orderAdmissions=array(root.orderAdmissions,'backup.dailyPlanning.orderAdmissions',500000).map((value,index)=>{const path=`backup.dailyPlanning.orderAdmissions[${index}]`,row=record(value,path);exact(row,['batchId','sourceOrderId','ordinal'],path);const result={batchId:text(row.batchId,`${path}.batchId`,200),sourceOrderId:text(row.sourceOrderId,`${path}.sourceOrderId`,200),ordinal:integer(row.ordinal,`${path}.ordinal`,0)};if(!batchIds.has(result.batchId)||!sourceIds.has(result.sourceOrderId)||!inventoryOrderIds.has(result.sourceOrderId))throw new Error(`${path} contains an orphan reference.`);return result;});
  unique(orderAdmissions.map(row=>row.sourceOrderId),'order admission source order');unique(orderAdmissions.map(row=>`${row.batchId}\0${row.ordinal}`),'order admission ordinal');
  const continuationReservations=array(root.continuationReservations,'backup.dailyPlanning.continuationReservations',100000).map((value,index)=>{
    const path=`backup.dailyPlanning.continuationReservations[${index}]`,row=record(value,path);exact(row,['jobId','remainingQuantity','unit','date','lineId','notBefore','segments','plannedAt'],path);
    if(row.unit!=='Bags'&&row.unit!=='MT')throw new Error(`${path}.unit is invalid.`);const unit=row.unit as 'Bags'|'MT';if(!['PM1','PM2','PM3','PM4'].includes(String(row.lineId)))throw new Error(`${path}.lineId is invalid.`);
    const jobId=text(row.jobId,`${path}.jobId`,200),job=jobs.get(jobId);if(!job)throw new Error(`${path} contains an orphan job.`);if((job.mode==='bags')!==(unit==='Bags')||job.lineId!==row.lineId||job.status==='completed'||job.status==='cancelled')throw new Error(`${path} does not match an active original job.`);
    const remainingQuantity=number(row.remainingQuantity,`${path}.remainingQuantity`,false),scaled=remainingQuantity*(unit==='MT'?1000:1);if(!Number.isSafeInteger(Math.round(scaled))||Math.abs(scaled-Math.round(scaled))>1e-7)throw new Error(`${path}.remainingQuantity has invalid precision.`);
    const segments=array(row.segments,`${path}.segments`,500).map((value,segmentIndex)=>{const segmentPath=`${path}.segments[${segmentIndex}]`,segment=record(value,segmentPath);exact(segment,['jobId','lineId','kind','start','end'],segmentPath);if(segment.jobId!==jobId||segment.lineId!==row.lineId||(segment.kind!=='production'&&segment.kind!=='changeover'))throw new Error(`${segmentPath} is invalid.`);const start=number(segment.start,`${segmentPath}.start`,false),end=number(segment.end,`${segmentPath}.end`,false);if(end<=start)throw new Error(`${segmentPath} time range is invalid.`);return{jobId,lineId:row.lineId as 'PM1'|'PM2'|'PM3'|'PM4',kind:segment.kind as 'production'|'changeover',start,end};});
    const ordered=[...segments].sort((a,b)=>a.start-b.start||a.end-b.end);if((remainingQuantity===0&&ordered.length>0)||(remainingQuantity>0&&!ordered.length)||ordered.some((segment,index)=>index>0&&segment.start<ordered[index-1].end))throw new Error(`${path}.segments do not match the reserved quantity or overlap.`);
    return{jobId,remainingQuantity,unit,date:date(row.date,`${path}.date`),lineId:row.lineId as 'PM1'|'PM2'|'PM3'|'PM4',notBefore:timestamp(row.notBefore,`${path}.notBefore`),segments,plannedAt:timestamp(row.plannedAt,`${path}.plannedAt`)};
  });
  unique(continuationReservations.map(row=>row.jobId),'continuation job');return{admissionBatches:batches,orderAdmissions,continuationReservations};
}

function validatePortableBaselineHistory(value:unknown,backup:PortableWorkspaceBackupV5):PortableBaselineHistory{
  const root=record(value,"backup.baselineHistory");exact(root,["observations","planningControls","planningControlEvents","sourceImports","inventoryImports","reportDiagnostics"],"backup.baselineHistory");
  const sourceIds=new Set(backup.sourceData.orders.map(r=>r.id)),sourceImportIds=new Set(backup.sourceData.imports.map(r=>r.id)),inventoryImportIds=new Set(backup.inventory.imports.map(r=>r.id)),itemIds=new Set(backup.inventory.items.map(r=>r.id));
  const controls=(['active','hold','cancel','review'] as const);
  const planningControls=array(root.planningControls,"backup.baselineHistory.planningControls",500000).map((v,i)=>{const p=`backup.baselineHistory.planningControls[${i}]`,r=record(v,p);exact(r,["sourceOrderId","control","reason","updatedAt"],p);if(!controls.includes(r.control as PlanningControl))throw new Error(`${p}.control is invalid.`);return{sourceOrderId:text(r.sourceOrderId,`${p}.sourceOrderId`,200),control:r.control as PlanningControl,reason:nullableText(r.reason,`${p}.reason`,1000),updatedAt:timestamp(r.updatedAt,`${p}.updatedAt`)};});
  const observations=array(root.observations,"backup.baselineHistory.observations",1000000).map((v,i)=>{const p=`backup.baselineHistory.observations[${i}]`,r=record(v,p);exact(r,["id","importId","sourceOrderId","asOfDate","sourceRow","rawStatus","effectiveStatus","fields","createdAt"],p);if(r.effectiveStatus!=="pending"&&r.effectiveStatus!=="done"&&r.effectiveStatus!=="out")throw new Error(`${p}.effectiveStatus is invalid.`);return{id:text(r.id,`${p}.id`,200),importId:text(r.importId,`${p}.importId`,200),sourceOrderId:text(r.sourceOrderId,`${p}.sourceOrderId`,200),asOfDate:date(r.asOfDate,`${p}.asOfDate`),sourceRow:r.sourceRow===null?null:integer(r.sourceRow,`${p}.sourceRow`,1),rawStatus:string(r.rawStatus,`${p}.rawStatus`,1000),effectiveStatus:r.effectiveStatus,fields:sourceFields(r.fields,`${p}.fields`),createdAt:timestamp(r.createdAt,`${p}.createdAt`)} as PortableBaselineHistory['observations'][number];});
  const planningControlEvents=array(root.planningControlEvents,"backup.baselineHistory.planningControlEvents",1000000).map((v,i)=>{const p=`backup.baselineHistory.planningControlEvents[${i}]`,r=record(v,p);exact(r,["id","sourceOrderId","action","beforeControl","afterControl","reason","occurredAt"],p);if(!controls.includes(r.beforeControl as PlanningControl)||!controls.includes(r.afterControl as PlanningControl))throw new Error(`${p} control is invalid.`);return{id:text(r.id,`${p}.id`,200),sourceOrderId:text(r.sourceOrderId,`${p}.sourceOrderId`,200),action:text(r.action,`${p}.action`,100),beforeControl:r.beforeControl as PlanningControl,afterControl:r.afterControl as PlanningControl,reason:text(r.reason,`${p}.reason`,1000),occurredAt:timestamp(r.occurredAt,`${p}.occurredAt`)};});
  const sourceImports=array(root.sourceImports,"backup.baselineHistory.sourceImports",10000).map((v,i)=>{const p=`backup.baselineHistory.sourceImports[${i}]`,r=record(v,p);exact(r,["importId","importMode","dailySheetName"],p);if(r.importMode!=="sap-append"&&r.importMode!=="dated-report")throw new Error(`${p}.importMode is invalid.`);return{importId:text(r.importId,`${p}.importId`,200),importMode:r.importMode,dailySheetName:nullableText(r.dailySheetName,`${p}.dailySheetName`,255)} as PortableBaselineHistory['sourceImports'][number];});
  const inventoryImports=array(root.inventoryImports,"backup.baselineHistory.inventoryImports",10000).map((v,i)=>{const p=`backup.baselineHistory.inventoryImports[${i}]`,r=record(v,p);exact(r,["importId","importMode","sheetName"],p);if(r.importMode!=="legacy"&&r.importMode!=="dated-report")throw new Error(`${p}.importMode is invalid.`);return{importId:text(r.importId,`${p}.importId`,200),importMode:r.importMode,sheetName:nullableText(r.sheetName,`${p}.sheetName`,255)} as PortableBaselineHistory['inventoryImports'][number];});
  const reportDiagnostics=array(root.reportDiagnostics,"backup.baselineHistory.reportDiagnostics",100000).map((v,i)=>{const p=`backup.baselineHistory.reportDiagnostics[${i}]`,r=record(v,p);exact(r,["importId","itemId","medication","fmrOmed","calculatedClosingScaled","formulaDifferenceScaled","continuityDifferenceScaled","reconciliationDifferenceScaled"],p);return{importId:text(r.importId,`${p}.importId`,200),itemId:text(r.itemId,`${p}.itemId`,200),medication:string(r.medication,`${p}.medication`,200),fmrOmed:string(r.fmrOmed,`${p}.fmrOmed`,200),calculatedClosingScaled:r.calculatedClosingScaled===null?null:safeInteger(r.calculatedClosingScaled,`${p}.calculatedClosingScaled`,0),formulaDifferenceScaled:signedSafeInteger(r.formulaDifferenceScaled,`${p}.formulaDifferenceScaled`),continuityDifferenceScaled:signedSafeInteger(r.continuityDifferenceScaled,`${p}.continuityDifferenceScaled`),reconciliationDifferenceScaled:signedSafeInteger(r.reconciliationDifferenceScaled,`${p}.reconciliationDifferenceScaled`)};});
  for(const r of observations)if(!sourceIds.has(r.sourceOrderId)||!sourceImportIds.has(r.importId))throw new Error("A baseline observation contains an orphan reference.");
  for(const r of [...planningControls,...planningControlEvents])if(!sourceIds.has(r.sourceOrderId))throw new Error("A planning control contains an orphan source order.");
  for(const r of sourceImports)if(!sourceImportIds.has(r.importId))throw new Error("Baseline history contains an orphan source import.");
  for(const r of inventoryImports)if(!inventoryImportIds.has(r.importId))throw new Error("Baseline history contains an orphan inventory import.");
  for(const r of reportDiagnostics)if(!inventoryImportIds.has(r.importId)||!itemIds.has(r.itemId))throw new Error("Baseline history contains an orphan report diagnostic.");
  unique(observations.map(r=>r.id),"baseline observation id");unique(planningControls.map(r=>r.sourceOrderId),"planning control source order");unique(planningControlEvents.map(r=>r.id),"planning control event id");
  return{observations,planningControls,planningControlEvents,sourceImports,inventoryImports,reportDiagnostics};
}

function sourceFields(value: unknown, path: string): SourceOrderFields {
  const row = record(value, path); const keys = ["doNo","deliveryDate","soldToParty","shipToParty","materialCode","description","quantity","unit","deliveryLeadDays","remark","daysOutstanding","medication","fmrOmed"];
  const optional = ["goodsMovementStatus","sourceSheet","sourceRow"]; const allowed=new Set([...keys,...optional]);for(const key of Object.keys(row))if(!allowed.has(key))throw new Error(`${path}.${key} is not supported.`);for(const key of keys)if(!(key in row))throw new Error(`${path}.${key} is required.`);if (row.unit !== "MT" && row.unit !== "Bags") throw new Error(`${path}.unit is invalid.`);
  const nullable = (v: unknown, p: string) => v === null ? null : number(v, p, true);
  return { ...(row.goodsMovementStatus===undefined?{}:{goodsMovementStatus:string(row.goodsMovementStatus,`${path}.goodsMovementStatus`,100)}),...(row.sourceSheet===undefined?{}:{sourceSheet:string(row.sourceSheet,`${path}.sourceSheet`,120)}),...(row.sourceRow===undefined?{}:{sourceRow:integer(row.sourceRow,`${path}.sourceRow`,1)}),doNo:text(row.doNo,`${path}.doNo`,120).trim(),deliveryDate:date(row.deliveryDate,`${path}.deliveryDate`),soldToParty:string(row.soldToParty,`${path}.soldToParty`,1000),shipToParty:string(row.shipToParty,`${path}.shipToParty`,1000),materialCode:text(row.materialCode,`${path}.materialCode`,80).trim(),description:string(row.description,`${path}.description`,200),quantity:number(row.quantity,`${path}.quantity`,false),unit:row.unit,deliveryLeadDays:nullable(row.deliveryLeadDays,`${path}.deliveryLeadDays`),remark:string(row.remark,`${path}.remark`,1000),daysOutstanding:nullable(row.daysOutstanding,`${path}.daysOutstanding`),medication:string(row.medication,`${path}.medication`,1000),fmrOmed:string(row.fmrOmed,`${path}.fmrOmed`,1000)};
}
function record(v:unknown,p:string):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw new Error(`${p} must be an object.`);return v as Record<string,unknown>}
function exact(v:Record<string,unknown>,keys:readonly string[],p:string){const allowed=new Set(keys);for(const key of Object.keys(v))if(!allowed.has(key))throw new Error(`${p}.${key} is not supported.`);for(const key of keys)if(!(key in v))throw new Error(`${p}.${key} is required.`)}
function array(v:unknown,p:string,max:number):unknown[]{if(!Array.isArray(v)||v.length>max)throw new Error(`${p} must be an array of ${max} items or fewer.`);return v}
function string(v:unknown,p:string,max:number):string{if(typeof v!=="string"||v.length>max)throw new Error(`${p} must be text of ${max} characters or fewer.`);return v}
function text(v:unknown,p:string,max:number):string{const r=string(v,p,max);if(!r.trim())throw new Error(`${p} cannot be blank.`);return r}
function nullableText(v:unknown,p:string,max:number):string|null{return v===null?null:string(v,p,max)}
function integer(v:unknown,p:string,min:number):number{if(!Number.isSafeInteger(v)||(v as number)<min||(v as number)>2_147_483_647)throw new Error(`${p} must be an integer within the PostgreSQL integer range.`);return v as number}
function safeInteger(v:unknown,p:string,min:number):number{if(!Number.isSafeInteger(v)||(v as number)<min)throw new Error(`${p} must be a safe integer of at least ${min}.`);return v as number}
function signedSafeInteger(v:unknown,p:string):number{if(!Number.isSafeInteger(v))throw new Error(`${p} must be a safe integer.`);return v as number}
function nonzeroSafeInteger(v:unknown,p:string):number{if(!Number.isSafeInteger(v)||v===0)throw new Error(`${p} must be a nonzero safe integer.`);return v as number}
function number(v:unknown,p:string,signed:boolean):number{if(typeof v!=="number"||!Number.isFinite(v)||(!signed&&v<0))throw new Error(`${p} must be a finite number.`);return v}
function bool(v:unknown,p:string):boolean{if(typeof v!=="boolean")throw new Error(`${p} must be true or false.`);return v}
function date(v:unknown,p:string):string{const r=string(v,p,10);if(!validDate(r))throw new Error(`${p} must be a date.`);return r}
function timestamp(v:unknown,p:string):string{const r=string(v,p,100);if(!Number.isFinite(Date.parse(r)))throw new Error(`${p} must be a timestamp.`);return new Date(r).toISOString()}
function nullableTimestamp(v:unknown,p:string):string|null{return v===null?null:timestamp(v,p)}
function unique(values:string[],label:string){if(new Set(values).size!==values.length)throw new Error(`Backup contains duplicate ${label}.`)}
function dbDate(value:string|Date):string{return value instanceof Date?`${value.getFullYear().toString().padStart(4,"0")}-${(value.getMonth()+1).toString().padStart(2,"0")}-${value.getDate().toString().padStart(2,"0")}`:String(value).slice(0,10)}
function sha256(value:unknown,path:string):string{const result=text(value,path,64).toLocaleLowerCase("en-US");if(!/^[a-f0-9]{64}$/.test(result))throw new Error(`${path} must be a SHA-256 digest.`);return result}
function fieldsHash(fields:SourceOrderFields):string{return createHash("sha256").update(canonicalJson(fields)).digest("hex")}
function reviewFieldsHash(fields:SourceOrderFields):string{return createHash("sha256").update(canonicalJson(Object.fromEntries(SOURCE_REVIEWABLE_FIELD_NAMES.map(
  field=>[field,fields[field]],
)))).digest("hex")}
function canonicalJson(value:unknown):string{if(value===null||typeof value!=="object")return JSON.stringify(value);if(Array.isArray(value))return `[${value.map(canonicalJson).join(",")}]`;const source=value as Record<string,unknown>;return `{${Object.keys(source).sort().map(key=>`${JSON.stringify(key)}:${canonicalJson(source[key])}`).join(",")}}`}
function businessKey(doNo:string,materialCode:string):string{return `${doNo.trim().toLocaleUpperCase("en-US")}\u0000${materialCode.trim().toLocaleUpperCase("en-US")}`}
function validDate(value:string):boolean{if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const [year,month,day]=value.split("-").map(Number);const parsed=new Date(Date.UTC(year,month-1,day));return parsed.getUTCFullYear()===year&&parsed.getUTCMonth()===month-1&&parsed.getUTCDate()===day}
function* chunks<T>(values:readonly T[],size:number):Generator<readonly T[]>{for(let index=0;index<values.length;index+=size)yield values.slice(index,index+size)}
function dbInteger(value:string|number):number{const result=Number(value);if(!Number.isSafeInteger(result))throw new Error("Stored inventory quantity exceeds JSON safe integer range.");return result}
function nullableDbInteger(value:string|number|null):number|null{return value===null?null:dbInteger(value)}
