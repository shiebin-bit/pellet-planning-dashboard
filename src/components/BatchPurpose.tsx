import type { Job } from '../domain/types';
import { batchPurpose } from '../domain/jobSources';
import { dateLabel } from '../lib/format';
import './BatchPurpose.css';

export function purposeText(purpose: ReturnType<typeof batchPurpose>) {
  const {label, count, issueDate} = purpose;
  return label + (count ? ' · ' + count + (count===1?' order':' orders') : '')
    + (issueDate ? ' · Earliest Issue Date ' + dateLabel(issueDate,true) : '');
}

export function BatchPurpose({job, metadata, timeline=false}:{
  job: Job; metadata?: Record<string,{deliveryDate?:string}>; timeline?:boolean;
}) {
  const summary = batchPurpose(job,metadata);
  const {kind, label, count, issueDate} = summary;
  return <span className={'batch-purpose '+kind} title={purposeText(summary)}>
    <span className="purpose-name">{label}{!timeline && count>0 && ' · '+count+(count===1?' order':' orders')}</span>
    {timeline && <span className="purpose-abbr">{kind==='stock'?'Stock':kind==='orders'?'Orders':'Manual'}</span>}
    {issueDate && <time dateTime={issueDate}><span>Issue </span>{dateLabel(issueDate,true).replace(/ \d{4}$/, '')}</time>}
  </span>;
}
