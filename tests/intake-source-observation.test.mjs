import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeObservation, primaryState, sha, sourceFingerprint} from '../tools/intakes/source_observation.mjs';

const id='test-target';
const legacy=[id,101,34,'road','2021-07-04',81,false,false,'baidu',{
  source:'baidu_pano',sourceType:'regular',extra:{originalRecord:[id,'upstream'],sourceFile:'old-js'}
}];
function incoming(verified=true){
  const record={panoId:id,isHidden:true,source:'baidu'};
  const extra={originalRecord:record,sourceBatch:'test-batch'};
  if(verified){extra.sdataResponseSha256='new-response';extra.hiddenAudit={policy:'test',result:'not-confirmed',providerPresent:true,providerCode:9,fields:{Roads:3,Links:2,HasTopo:1,TimeLine:1}};}
  else extra.classificationPending={reason:'no verified target'};
  return [id,101,34,'road','',null,false,true,'baidu',{sourceType:'unknown',isHidden:false,sourceId:'new@sha',extra}];
}
function merge(row,variant,verdict,options){return mergeObservation(row,JSON.stringify(row),variant,{id,name:'new',idx:8,city:'540100',e:JSON.stringify({verdict})},'memberSHA',options);}
test('successful same-target observation audits an old primary but preserves original identity and source bytes',()=>{
  const v=incoming(),vWas=structuredClone(v),{row,detail}=merge(structuredClone(legacy),v,'unknown');
  assert.deepEqual(row.slice(0,9),legacy.slice(0,9));assert.deepEqual(row[9].extra.originalRecord,legacy[9].extra.originalRecord);assert.equal(row[9].extra.sourceFile,'old-js');assert(!Object.hasOwn(row[9].extra,'sourceBatch'));
  assert.equal(row[9].observations.length,1);assert.deepEqual(row[9].observations[0].variant,vWas);assert.equal(row[9].observations[0].rawSha256,sourceFingerprint(v[9].extra.originalRecord));assert.equal(detail.primaryPreviousRowSha256,sha(JSON.stringify(legacy)));assert.equal(detail.primaryCurrentRowSha256,sha(JSON.stringify(row)));
  assert.equal(detail.duplicateKind,'differingDuplicates');assert.equal(detail.sourceSha256,'memberSHA');assert.equal(detail.previous.receiptVerdict,'no-audit');assert.equal(detail.previous.category,'regular');assert.equal(detail.current.receiptVerdict,'not-confirmed');assert.equal(detail.current.category,'unknown');assert.equal(row[9].extra.hiddenAudit.responseSha256,'new-response');assert.equal(row[9].extra.sdataResponseSha256,'new-response');
});
test('missing evidence never demotes, promotes or claims to audit a legacy primary',()=>{
  const {row,detail}=merge(structuredClone(legacy),incoming(false),null);
  assert.deepEqual(detail.previous,detail.current);assert(!Object.hasOwn(row[9].extra,'hiddenAudit'));assert(!Object.hasOwn(row[9],'isHidden'));assert.equal(row[9].observations[0].variant[9].extra.classificationPending.reason,'no verified target');
});
test('already audited matching primary keeps its own audit, while observation binds its own source response',()=>{
  const base=incoming();base[9].extra.sdataResponseSha256='older-response';const prior=structuredClone(base),variant=incoming();const {row,detail}=merge(base,variant,'unknown');
  assert.equal(row[9].extra.sdataResponseSha256,'older-response');assert.deepEqual(primaryState(row),primaryState(prior));assert.equal(row[9].observations[0].variant[9].extra.sdataResponseSha256,'new-response');assert.equal(detail.duplicateKind,'exactDuplicates');
});
test('protected primary keeps its reviewed category but records the source-specific successful audit',()=>{
  const reviewed=structuredClone(legacy);reviewed[9].sourceType='regular';reviewed[9].extra.manualReview={policy:'fixture'};
  const before=primaryState(reviewed),variant=incoming();const {row,detail}=merge(reviewed,variant,'unknown',{protectedPrimary:true});
  assert.deepEqual(primaryState(row),before);assert.equal(row[9].observations[0].variant[9].extra.sdataResponseSha256,'new-response');
  assert.equal(detail.previous.category,'regular');assert.equal(detail.current.category,'regular');assert.equal(detail.sourceVerdict,'unknown');
});
test('raw observation fingerprints sort object keys recursively but retain array order',()=>{
  assert.equal(sourceFingerprint({b:[3,{d:4,c:3}],a:1}),sourceFingerprint({a:1,b:[3,{c:3,d:4}]}));assert.notEqual(sourceFingerprint([1,2]),sourceFingerprint([2,1]));
});
