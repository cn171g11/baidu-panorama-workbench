// A source occurrence is not a new primary. Preserve the owner's payload/identity and only
// promote a classification backed by a successful response for this *same* target.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {categoryFor} from '../../city-viewer/js/classification.js';

export const sha=b=>createHash('sha256').update(b).digest('hex');
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])):v;
export const sourceFingerprint=raw=>sha(JSON.stringify(sorted(raw)));
export function primaryState(row){
  const m=row[9]??{},a=m.extra?.hiddenAudit,result=a?.result??null;
  return {sourceType:m.sourceType??null,isHidden:m.isHidden??null,hiddenAuditResult:result,category:categoryFor(row),audited:Boolean(a),
    receiptVerdict:!a?'no-audit':result==='confirmed'||result==='time-machine'?result:'not-confirmed'};
}
export function mergeObservation(row,oldRaw,variant,t,sourceSha,{protectedPrimary=false}={}){
  assert.equal(row[0],t.id);assert.equal(variant[0],t.id);const m=row[9],incoming=variant[9],x=incoming.extra;
  const previous=primaryState(row),beforeHash=sha(oldRaw),rawSha256=sourceFingerprint(x.originalRecord),sourceId=incoming.sourceId;
  const ownerSource=m.extra?.originalRecord??m.originalRecord??row;
  const primaryOriginalRecordSha256=sourceFingerprint(ownerSource);
  const duplicateKind=primaryOriginalRecordSha256===rawSha256?'exactDuplicates':'differingDuplicates';
  assert(!(m.observations??[]).some(o=>o.sourceId===sourceId));
  (m.observations??=[]).push({source:t.name,sourceFile:t.name,sourceId,rawSha256,variant});
  if(!protectedPrimary&&x.hiddenAudit&&(!previous.audited||previous.category!==incoming.sourceType)){
    m.sourceType=incoming.sourceType;m.isHidden=incoming.isHidden;m.extra??={};
    m.extra.hiddenAudit={...x.hiddenAudit,responseSha256:x.sdataResponseSha256};m.extra.sdataResponseSha256=x.sdataResponseSha256;
  }
  const current=primaryState(row),newRaw=JSON.stringify(row);
  return {row,newRaw,detail:{panoid:t.id,city:t.city,sourceFile:t.name,sourceRecordIndex:t.idx,sourceSha256:sourceSha,sourceId,rawSha256,duplicateKind,
    previous,current,sourceVerdict:JSON.parse(t.e).verdict,sourceResponseSha256:x.sdataResponseSha256??null,
    primaryPreviousRowSha256:beforeHash,primaryCurrentRowSha256:sha(newRaw),primaryOriginalRecordSha256}};
}
