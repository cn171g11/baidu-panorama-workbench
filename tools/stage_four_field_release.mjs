#!/usr/bin/env node
// Stage (never install) a release from a verified, new-primary-only four-field intake.
// Historical assignments and upload populations must not be reconstructed from a crawler queue:
// each old hidden ID is verified in its real canonical collection against the previous receipt.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { streamRows } from './stream_rows.mjs';
import { validatePublicAudit } from '../city-viewer/js/streetview-audit.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const policy='sdata-four-field-2026-12-06';
const hash=()=>createHash('sha256');
const sha256=/^[0-9a-f]{64}$/;
const json=async f=>JSON.parse(await readFile(f,'utf8'));
const sum=(obj)=>Object.values(obj).reduce((a,b)=>a+b,0);
const add=(obj,k,n=1)=>{obj[k]=(obj[k]??0)+n;};
const types=()=>({hidden:0,'time-machine':0,'unknown-mixed':0,'pending-evidence':0});
const publicClass={hidden:['hidden','source-isHidden-true','sdata-four-field-confirmed'],'time-machine':['time-machine','time-machine-manual-confirmed','sdata-four-field-time-machine'],'unknown-mixed':['unknown','unknown','sdata-four-field-not-confirmed'],'pending-evidence':['unknown','unknown','insufficient-evidence']};
const receiptKey={hidden:'confirmed','time-machine':'time-machine','unknown-mixed':'not-confirmed','pending-evidence':'no-audit'};
const diagnosticKeys=['timelineEmpty','timelineSingle','timelineMultiple','timelineMissing','movementZero','movementPositive','movementMissing','movementInvalid','metadataOnly'];
const n=x=>Number(x).toLocaleString('en-US');
function idsDigest(ids,...national){const local=hash();for (const id of ids.sort()) {const bytes=id+'\n';local.update(bytes,'ascii');for(const h of national)h.update(bytes,'ascii');}return local.digest('hex');}
function countIn(group, key, source, count){
  if(!count)return;
  const [category,status,basis]=publicClass[key];
  add(group.bySource,source,count);add(group.byStatus,status,count);add(group.byBasis,basis,count);add(group.byCategory,category,count);
  add(group.sourceByStatus[source]??={},status,count);group.rows+=count;
}
function inspectNew(row,batch){
  const m=row[9],x=m.extra,a=x.hiddenAudit;
  assert.equal(x.sourceZipSha256,batch.source.sha256);assert.equal(x.originalRecord?.isHidden,true);
  assert.equal(x.originalRecord?.panoId,row[0]);
  if(x.classificationPending){assert(!a&&!m.isHidden&&m.sourceType==='unknown');return 'pending-evidence';}
  assert(a?.policy===policy&&sha256.test(x.sdataResponseSha256)&&a.providerPresent===true&&Object.hasOwn(a,'providerCode'),`Missing own-response evidence: ${row[0]}`);
  const {Roads,Links,HasTopo,TimeLine}=a.fields;
  assert([Roads,Links,TimeLine].every(v=>Number.isSafeInteger(v)&&v>=0)&&Number.isFinite(HasTopo));
  const key=Roads===0&&Links===0&&HasTopo===0&&TimeLine===1?'hidden':Roads>0&&Links>0&&HasTopo===1&&TimeLine>1?'time-machine':'unknown-mixed';
  assert.equal(m.sourceType,publicClass[key][0]);assert.equal(a.result,receiptKey[key]);assert.equal(m.isHidden,key==='hidden');return key;
}
async function main(){
  const [input,version,date,output,...rest]=process.argv.slice(2);
  assert(!rest.length && /^data\/imports\/intake-\d{4}\.json$/.test(input)&&/^\d+\.\d+\.\d+$/.test(version)&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&/^dist\/release-[a-zA-Z0-9_-]+$/.test(output),'Usage: stage_four_field_release.mjs data/imports/intake-MMDD.json VERSION YYYY-MM-DD dist/release-NEW');
  const outputDir=path.resolve(root,output), dist=path.dirname(outputDir);assert.equal(await realpath(dist),dist);await mkdir(outputDir); // fresh only
  const dir=path.resolve(root,'data'), catalog=await json(path.join(dir,'catalog.json'));
  const batch=await json(path.resolve(root,input)), config=path.resolve(root,'config');
  const prior=await json(path.join(config,'reviews/hidden-four-field-audit.json'));
  const audit=await json(path.join(config,'streetview-audit.json')),notes=await json(path.join(config,'release-notes.json'));
  assert(batch.schemaVersion===1 && batch.evidence?.policy===policy && batch.merged===0 && batch.duplicateInInput===0 && batch.hiddenRemoved===0 && batch.added===batch.archived && batch.added+batch.pendingCity===batch.original);
  assert.equal(catalog.total,batch.archive.after);assert.equal(catalog.total-batch.added,batch.archive.before);assert.equal(batch.archive.collections,catalog.collections.length);
  assert.equal(prior.policy,policy);assert.equal(prior.state,'verified');assert.equal(audit.policy,policy);validatePublicAudit(audit,batch.archive.before);
  assert.equal(notes.current.version,notes.releases[0].version);assert(!notes.releases.some(r=>r.version===version));assert(date>=notes.current.date);
  const oldPolicy=notes.releases[0].hiddenPolicy;
  assert.equal(oldPolicy.idsSha256,prior.idsSha256);assert.equal(oldPolicy.hiddenCount,prior.hiddenCount);assert.equal(prior.hiddenCount,audit.catalog.byCategory.hidden);
  const oldHash=hash(),nowHash=hash(),newIDs=[],cities={},newCounts=types(),oldVerdicts={},seenCities=new Set();let total=0,shards=0;
  for(const city of catalog.collections){
    assert(/^\d{6}$/.test(city.id)&&!seenCities.has(city.id));seenCities.add(city.id);
    const oldIDs=[],addedIDs=[],counts=types(),entry=batch.byCity[city.id];let cityRows=0;
    for(const [i,rel] of city.files.entries()){
      assert.equal(rel,`baidu/${city.id}/points-${String(i+1).padStart(3,'0')}.json`);const file=path.resolve(dir,rel);assert.equal(await realpath(file),file);assert((await lstat(file)).isFile());shards++;
      for await(const {row} of streamRows(file)){
        cityRows++;const m=row[9],x=m?.extra,a=x?.hiddenAudit;
        const historical=a?.result;
        if(a)assert(a.policy===policy&&['confirmed','time-machine','not-confirmed','pending-mixed-fields','pending-no-evidence','not-audited'].includes(historical),`Unrecognised archive verdict ${historical}: ${row[0]}`);
        assert.equal(m?.isHidden===true,historical==='confirmed',`Hidden flag/receipt mismatch: ${row[0]}`);
        if(x?.sourceBatch!==batch.batch){
          // The frozen 1.16/1.17 aggregate grouped legacy pending spellings under not-confirmed.
          add(oldVerdicts,!a?'no-audit':historical==='confirmed'||historical==='time-machine'?historical:'not-confirmed');
          if(historical==='confirmed')oldIDs.push(row[0]);continue;
        }
        assert(entry,`Unexpected batch in ${city.id}`);assert.equal(m.cityAssignment.id,city.id);const key=inspectNew(row,batch);add(counts,key);
        if(key==='hidden'){addedIDs.push(row[0]);newIDs.push(row[0]);}
      }
    }
    total+=cityRows;assert.equal(cityRows,city.count);
    const oldDigest=idsDigest(oldIDs,oldHash),before=prior.cities[city.id];assert.equal(oldIDs.length,before?.count??0,city.id);if(before)assert.equal(oldDigest,before.idsSha256,city.id);
    if(entry){assert.equal(entry.after,city.count);assert.equal(entry.added,city.count-entry.before);assert.equal(sum(counts),entry.added);assert.deepEqual(counts,entry.verdicts);assert.equal(idsDigest(addedIDs),entry.addedHiddenIdsSha256);}
    for(const [k,v]of Object.entries(counts))add(newCounts,k,v);
    const ids=oldIDs.concat(addedIDs),idsSha256=idsDigest(ids,nowHash);if(ids.length)cities[city.id]={count:ids.length,idsSha256};
  }
  assert.equal(total,catalog.total);assert.equal(shards,batch.archive.shards);assert(Object.keys(batch.byCity).every(id=>seenCities.has(id)));
  assert.deepEqual(oldVerdicts,prior.verdicts);assert.equal(oldHash.digest('hex'),prior.idsSha256);
  assert.equal(sum(newCounts),batch.added);assert.deepEqual(newCounts,batch.evidence.archivedVerdicts);assert.equal(idsDigest(newIDs),batch.addedHiddenIdsSha256);
  const verdicts={...oldVerdicts};for(const[k,v] of Object.entries(newCounts))add(verdicts,receiptKey[k],v);
  const receipt={...prior,generatedAt:new Date().toISOString(),cities,idsSha256:nowHash.digest('hex'),hiddenCount:verdicts.confirmed,verdicts,auditedTargets:total-verdicts['no-audit']};
  audit.catalog.files=shards;audit.catalog.collections=seenCities.size;
  for(const[k,v] of Object.entries(newCounts))countIn(audit.catalog,k,publicClass[k][0],v);
  const uploads={rows:0,files:batch.members.length,bySource:{},byCategory:{},byStatus:{},byBasis:{},sourceByStatus:{}};
  for(const k of diagnosticKeys)uploads[k]=0;
  const inputCounts=types();for(const member of batch.members){assert.equal(member.sourceDiagnostics.sourceHidden,member.inputRecords);assert.equal(member.sourceDiagnostics.rows,member.inputRecords);for(const k of diagnosticKeys){const v=member.sourceDiagnostics[k];assert(Number.isSafeInteger(v)&&v>=0);uploads[k]+=v;}for(const [k,v]of Object.entries(member.verdicts)){assert(Object.hasOwn(inputCounts,k));add(inputCounts,k,v);countIn(uploads,k,'hidden',v);}}
  assert.deepEqual(inputCounts,batch.evidence.inputVerdicts);assert.equal(uploads.rows,batch.original);audit.uploads=uploads;
  validatePublicAudit(audit,total);assert.equal(audit.catalog.byCategory.hidden,receipt.hiddenCount);
  const changes=[`${batch.source.name} 包含 ${n(batch.original)} 个唯一百度 panoid（${uploads.files} 个成员）。${n(batch.added)} 条按自身 BD-09 坐标唯一归入 ${Object.keys(batch.byCity).length} 城；${batch.pendingCity} 条未唯一命中城市面，保留原件、坐标和证据，未计入任何城市。`,
    `新增归档：隐藏 ${n(newCounts.hidden)}、时光机 ${n(newCounts['time-machine'])}、字段混合待核验 ${n(newCounts['unknown-mixed'])}、缺少完整证据 ${n(newCounts['pending-evidence'])}。此处是新增主键的分类，不是来源标签，也不是全站托管数量。`,
    `归档合计 ${n(total)} 条、${seenCities.size} 个集合；其中 ${n(receipt.hiddenCount)} 条确认隐藏，按实际归档城市核验 ID 指纹。国内发布政策不变，海外集合仍只存档，小蓝点独立显示。`];
  const cityAdditions=Object.entries(batch.byCity).sort(([a],[b])=>a.localeCompare(b)).map(([id,{name,added,merged}])=>({id,name,added,merged}));
  const release={version,date,title:`${batch.source.name.replace(/\.zip$/,'')} 街景采集包归档与四字段复核`,changes,importCounts:{packageRecords:batch.original,rawRecords:batch.archived,uniquePanoids:batch.added,existingIds:0,existingObservations:0,exactDuplicates:0,differingDuplicates:0,invalidRecords:0,pendingCity:batch.pendingCity,sourceFiles:uploads.files},cityAdditions,hiddenPolicy:{policy,hiddenCount:receipt.hiddenCount,idsSha256:receipt.idsSha256,reviewedTargets:receipt.auditedTargets,auditedAt:receipt.generatedAt}};
  assert.equal(cityAdditions.reduce((a,c)=>a+c.added,0),batch.added);notes.releases.unshift(release);notes.current={version,date,highlights:changes.slice(0,2)};
  for(const[name,doc]of Object.entries({'hidden-four-field-audit.json':receipt,'streetview-audit.json':audit,'release-notes.json':notes}))await writeFile(path.join(outputDir,name),JSON.stringify(doc,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({version,total,shards,collections:seenCities.size,added:batch.added,archivedVerdicts:newCounts,hiddenCount:receipt.hiddenCount,reviewedTargets:receipt.auditedTargets,output},null,2));
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.stack);process.exitCode=1;});
