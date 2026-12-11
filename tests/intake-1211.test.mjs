import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {newIntakeReadback,indexOriginalZip} from '../tools/verify_domestic_snapshot.mjs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {gzipSync,createGunzip} from 'node:zlib';
import {Readable} from 'node:stream';
import {streamRecords} from '../tools/audit_uploaded_streetview.mjs';

const sha=v=>createHash('sha256').update(v).digest('hex');
const ids=a=>sha([...a].sort().map(id=>id+'\n').join(''));
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const fields={hidden:{Roads:0,Links:0,HasTopo:0,TimeLine:1},'time-machine':{Roads:1,Links:1,HasTopo:1,TimeLine:2},unknown:{Roads:3,Links:2,HasTopo:1,TimeLine:1}};
const policy='sdata-four-field-2026-12-06',batch='baidu-crawler-20261211',member={name:'fixture.json',sha256:sha('member'),inputRecords:6},zip=sha('zip'),city='540100',other='659900';
const panoid=(n)=>String(n).padStart(25,'0')+'AB';
function row(n,kind,owner=city){const id=panoid(n),originalRecord={id,panoId:id,sid:id,lng:91,lat:29,isHidden:true,source:'baidu'};return [id,91,29,'','',null,false,true,'baidu',{sourceFile:member.name,sourceId:member.name+'@'+member.sha256,cityAssignment:{id:owner},sourceType:kind,isHidden:kind==='hidden',extra:{sourceZipSha256:zip,sourceBatch:batch,sourceRecordIndex:n,originalRecord,sdataResponseSha256:sha(id),hiddenAudit:{policy,result:kind==='hidden'?'confirmed':kind,fields:fields[kind],providerPresent:true,providerCode:0}},verification:{sdataFourField:{...fields[kind],policy}}}];}
function fixture(promoted=false){
  const hidden=row(1,'hidden'),tm=row(2,'time-machine'),excluded=row(5,'hidden',other),v=row(4,promoted?'hidden':'unknown'),kind=v[9].sourceType,id=v[0],sourceId=v[9].sourceId;
  const rawSha256=sha(JSON.stringify(stable(v[9].extra.originalRecord))),obs={sourceFile:member.name,sourceId,rawSha256,variant:v};
  const old=[id,92,30,'previous road','2021-07-04',81,false,false,'baidu',{sourceType:kind,isHidden:kind==='hidden',extra:{originalRecord:['historic',id],hiddenAudit:{...v[9].extra.hiddenAudit,responseSha256:v[9].extra.sdataResponseSha256}},observations:[obs]}];
  const detail={city,panoid:id,sourceId,sourceFile:member.name,sourceSha256:member.sha256,sourceRecordIndex:4,rawSha256,sourceVerdict:kind,sourceResponseSha256:v[9].extra.sdataResponseSha256,previous:{category:'regular'},current:{category:kind},primaryOriginalRecordSha256:sha(JSON.stringify(old[9].extra.originalRecord)),primaryCurrentRowSha256:sha(JSON.stringify(old))};
  const confirmed=[hidden,...(promoted?[v]:[]),excluded];
  const tsv='member\tsourceRecordIndex\tpanoid\tarchiveCity\n'+confirmed.map(r=>[member.name,r[9].extra.sourceRecordIndex,r[0],r[9].cityAssignment.id].join('\t')+'\n').join('');
  const r={batch,evidence:{policy,addedVerdicts:{hidden:2,'time-machine':1},inputVerdicts:{hidden:confirmed.length}},confirmedIndex:{records:confirmed.length,sha256:sha(tsv)},archive:{before:10,after:14},source:{sha256:zip},members:[member],added:4,merged:1,archived:5,pendingCity:1,original:6,mergedObservations:[detail],byCity:{
    [city]:{before:4,after:7,added:3,merged:1,typeCounts:{hidden:1,'time-machine':1,unknown:1},addedHiddenIdsSha256:ids([hidden[0]]),addedTimeMachineIdsSha256:ids([tm[0]])},
    [other]:{before:0,after:1,added:1,merged:0,typeCounts:{hidden:1,'time-machine':0,unknown:0},addedHiddenIdsSha256:ids([excluded[0]]),addedTimeMachineIdsSha256:ids([])}
  },addedHiddenIdsSha256:ids([hidden[0],excluded[0]]),addedTimeMachineIdsSha256:ids([tm[0]])};
  return {hidden,tm,excluded,old,obs,r};
}
async function readBack(f,rows,selected=[city],county=false){const gate=newIntakeReadback(f.r,new Set(selected));const compressed=gzipSync(JSON.stringify(rows));for await(const r of streamRecords(Readable.from([compressed]).pipe(createGunzip())))gate.observe(r[9].cityAssignment?.id??city,r,county);return gate.finish();}
test('the independent pinned ZIP catches stripped provenance and altered original records',async t=>{
  const f=fixture(),dir=await mkdtemp(path.join(os.tmpdir(),'1211-zip-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const records=[f.hidden,f.tm,row(3,'unknown'),f.obs.variant,f.excluded,row(6,'unknown')].map(r=>r[9].extra.originalRecord),plain=Buffer.from(JSON.stringify(records)),name=Buffer.from(member.name);
  const local=Buffer.alloc(30),cd=Buffer.alloc(46),eocd=Buffer.alloc(22);local.writeUInt32LE(0x04034b50);local.writeUInt32LE(plain.length,18);local.writeUInt32LE(plain.length,22);local.writeUInt16LE(name.length,26);
  cd.writeUInt32LE(0x02014b50);cd.writeUInt32LE(plain.length,20);cd.writeUInt32LE(plain.length,24);cd.writeUInt16LE(name.length,28);const start=local.length+name.length+plain.length;
  eocd.writeUInt32LE(0x06054b50);eocd.writeUInt16LE(1,8);eocd.writeUInt16LE(1,10);eocd.writeUInt32LE(cd.length+name.length,12);eocd.writeUInt32LE(start,16);
  const bytes=Buffer.concat([local,name,plain,cd,name,eocd]),file=path.join(dir,'original.zip');await writeFile(file,bytes);
  const proof={source:{bytes:bytes.length,sha256:sha(bytes)},members:[{name:member.name,bytes:plain.length,sha256:sha(plain),inputRecords:records.length}],original:records.length,inputIdsSha256:ids(records.map(r=>r.id))};
  const index=await indexOriginalZip(file,proof),gate=newIntakeReadback(f.r,new Set([city]),index);
  const stripped=row(3,'unknown');stripped[9]={sourceType:'unknown'};assert.throws(()=>gate.observe(city,stripped),/stripped/);
  f.tm[9].extra.originalRecord.changed='other';assert.throws(()=>gate.observe(city,f.tm),/original ZIP record/);
  await assert.rejects(indexOriginalZip(file,{...proof,source:{...proof.source,sha256:'0'.repeat(64)}}),/ZIP fingerprint/);
});

test('actual gzip readback distinguishes selected new keys, unhosted and unknown rows, and a merged historical key',async()=>{
  const f=fixture(),report=await readBack(f,[f.hidden,f.tm]);assert.equal(report.added.total,2);assert.equal(report.unhostedEligibleAdditions,1);assert.equal(report.unpublishedIneligibleAdditions,1);assert.equal(report.archiveAdded,4);assert.equal(report.pendingCity,1);assert.equal(report.mergedPublished.total,0);assert.equal(report.merged[0].hosted,false);
  assert.deepEqual(report.byCity[other],{selected:false,hidden:0,timeMachine:0});assert.equal(report.completeHiddenIndex,false);
  const full=await readBack(f,[f.hidden,f.tm,f.excluded],[city,other]);assert.equal(full.added.hidden,2);assert.equal(full.completeHiddenIndex,true);
  f.hidden[9].extra.sourceRecordIndex=6;await assert.rejects(readBack(f,[f.hidden,f.tm,f.excluded],[city,other]),/ordinal index/);
  const p=fixture(true);p.old[9].administrativeArea={cityId:city};const promoted=await readBack(p,[p.hidden,p.tm,p.old],[city],true);assert.equal(promoted.mergedPublished.hidden,1);assert.equal(promoted.merged[0].hosted,true);assert.equal(promoted.added.hidden,1);
});
test('published intake fails closed on same-count ID substitution, missing, duplicate, misplaced, source-label-only, or pending rows',async()=>{
  const reject=async change=>{const f=fixture(),rows=[f.hidden,f.tm];change(f,rows);await assert.rejects(readBack(f,rows));};
  await reject((f,r)=>r[1]=row(7,'time-machine'));await reject((f,r)=>r.pop());await reject((f,r)=>r.push(f.hidden));await reject((f,r)=>r.push(f.excluded));
  await reject((f,r)=>r.push(row(3,'unknown')));await reject(f=>f.tm[9].extra.hiddenAudit.providerPresent=false);await reject(f=>f.hidden[9].extra.hiddenAudit.fields.TimeLine=2);
  await reject(f=>f.tm[9].extra.classificationPending={reason:'timeout'});await reject((f,r)=>r.push(f.old));await reject(f=>f.hidden[9].sourceId='other@'+member.sha256);
});
test('a promoted old primary must have exactly its own observation and unchanged historical payload',async()=>{
  for(const change of [(f,r)=>r.pop(),f=>f.old[4]='2026-12-11',f=>f.old[9].observations=[],f=>f.old[9].observations.push(f.obs),f=>f.obs.variant[9].extra.originalRecord.lng++,f=>f.old[9].extra.sourceBatch=batch]){
    const p=fixture(true),rows=[p.hidden,p.tm,p.old];change(p,rows);await assert.rejects(readBack(p,rows));
  }
});
