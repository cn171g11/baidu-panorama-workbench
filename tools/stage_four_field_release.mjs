#!/usr/bin/env node
// Stage (never install) an audited intake release. Only new primary rows grow the corpus.
// Verify old hidden IDs against their own collection; read overlapping primaries from the
// specified baseline commit rather than trusting a crawler queue or current display flags.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { categoryFor } from '../city-viewer/js/classification.js';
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
// Some earlier receipts (1.26.0) shipped aggregate buckets that did not cover every
// archived row. All other receipt fields still bind the baseline; the full archive scan
// below is authoritative and rewrites these aggregates for the new release.
function priorAggregatesMatchArchive(prior,total){
  return Object.values(prior.verdicts).reduce((a,b)=>a+b,0)===total
    && prior.auditedTargets===total-prior.verdicts['no-audit']
    && prior.hiddenCount===prior.verdicts.confirmed;
}
function withoutPriorAggregates(prior){const {verdicts,auditedTargets,...rest}=prior;return rest;}
function idsDigest(ids,...national){const local=hash();for (const id of ids.sort()) {const bytes=id+'\n';local.update(bytes,'ascii');for(const h of national)h.update(bytes,'ascii');}return local.digest('hex');}
function countIn(group, key, source, count){
  if(!count)return;
  const [category,status,basis]=publicClass[key];
  add(group.bySource,source,count);add(group.byStatus,status,count);add(group.byBasis,basis,count);add(group.byCategory,category,count);
  add(group.sourceByStatus[source]??={},status,count);group.rows+=count;
}
function auditKey(row) {
  const a=row[9]?.extra?.hiddenAudit;
  if(!a)return 'no-audit';
  assert.equal(a.policy,policy);assert(['confirmed','time-machine','not-confirmed','pending-mixed-fields','pending-no-evidence','not-audited'].includes(a.result),`Unrecognised verdict: ${row[0]}`);
  return ['confirmed','time-machine'].includes(a.result)?a.result:'not-confirmed';
}
// The legacy byStatus names are retained for consumers. Do not subtract an old primary
// from a guessed audit cell: require an already-audited row or the backed, unreviewed
// regular case. Other historical review bases require their own explicit migration.
function oldCell(row) {
  const m=row[9],k=auditKey(row),src=m?.sourceType??'missing';
  if(k!=='no-audit'){
    const key=k==='confirmed'?'hidden':k==='time-machine'?'time-machine':'unknown-mixed';
    return [...publicClass[key],src];
  }
  if((src==='unknown'||src==='missing')&&m?.isHidden!==true)return ['unknown','unknown','insufficient-evidence',src];
  assert(src==='regular' && !m.isHidden && !m.extra?.manualReview && !m.extra?.classificationBasis && !m.extra?.sourceBatch && m.extra?.originalRecord,`Cannot safely migrate this unaudited historical primary: ${row[0]}`);
  return ['regular','regular-confirmed','regular-unverified-source',src];
}
function adjustCell(group,[category,status,basis,source],delta){
  const changes=[[group.bySource,source],[group.byCategory,category],[group.byBasis,basis],[group.byStatus,status],[group.sourceByStatus[source]??={},status]];
  for(const [counter,key] of changes){add(counter,key,delta);assert(counter[key]>=0,`Negative audit counter: ${key}`);}
  group.rows+=delta;
}
function verifySourceAndDecision(row,batch){
  const m=row[9],x=m.extra,a=x.hiddenAudit;
  const sourceBinding=batch.source.kind==='json-file'?x.sourceFileSha256:x.sourceZipSha256;
  assert.equal(sourceBinding,batch.source.sha256);assert.equal(x.sourceBatch,batch.batch);assert.equal(x.originalRecord?.isHidden,true);
  assert.equal(x.originalRecord?.panoId,row[0]);
  if(x.classificationPending){assert(!a&&!m.isHidden&&m.sourceType==='unknown');return 'pending-evidence';}
  assert(a?.policy===policy&&sha256.test(x.sdataResponseSha256)&&a.providerPresent===true&&Object.hasOwn(a,'providerCode'),`Missing own-response evidence: ${row[0]}`);
  const {Roads,Links,HasTopo,TimeLine}=a.fields;
  assert([Roads,Links,TimeLine].every(v=>Number.isSafeInteger(v)&&v>=0)&&Number.isFinite(HasTopo));
  const key=Roads===0&&Links===0&&HasTopo===0&&TimeLine===1?'hidden':Roads>0&&Links>0&&HasTopo===1&&TimeLine>1?'time-machine':'unknown-mixed';
  assert.equal(m.sourceType,publicClass[key][0]);assert.equal(a.result,receiptKey[key]);assert.equal(m.isHidden,key==='hidden');return key;
}
async function readPreviousPrimaries(revision,batch,prior,audit,notes){
  const details=batch.mergedObservations??[];assert.equal(details.length,batch.merged);
  if(!details.length)return new Map();
  assert(/^[0-9a-f]{40}$/.test(revision??''),'A full baseline Git commit is required for source overlaps');
   // Canonical shards are capped below 90 MiB; allow the full verified blob plus
   // modest framing overhead instead of failing on otherwise-valid >64 MiB files.
   const git=(args,options={})=>execFileSync('git',args,{cwd:root,maxBuffer:128*1024**2,...options});
  const at=rel=>JSON.parse(git(['cat-file','blob',`${revision}:${rel}`]));
  assert.deepEqual(at('config/release-notes.json'),notes);assert.deepEqual(at('config/streetview-audit.json'),audit);
  const base=at('data/catalog.json');assert.equal(base.total,batch.archive.before);
  const basePrior=at('config/reviews/hidden-four-field-audit.json');
  if(priorAggregatesMatchArchive(basePrior,base.total))assert.deepEqual(basePrior,prior);
  else assert.deepEqual(withoutPriorAggregates(basePrior),withoutPriorAggregates(prior),'Baseline audit receipt differs outside the repairable aggregate fields');
  const wanted=new Map(),found=new Map();for(const d of details){assert(typeof d.panoid==='string'&&/^\d{6}$/.test(d.city)&&!wanted.has(d.panoid));wanted.set(d.panoid,d);}
  const work=await mkdtemp(path.join(tmpdir(),'baidu-audit-baseline-'));
  try{for(const city of base.collections.filter(c=>details.some(o=>o.city===c.id))){
    for(const [i,rel] of city.files.entries()){
      assert.equal(rel,`baidu/${city.id}/points-${String(i+1).padStart(3,'0')}.json`);
      const temp=path.join(work,`${city.id}-${i}.json`),h=await open(temp,'wx');try{git(['cat-file','blob',`${revision}:data/${rel}`],{stdio:['ignore',h.fd,'pipe']});}finally{await h.close();}
      for await(const {row,raw} of streamRows(temp)){const d=wanted.get(row[0]);if(!d)continue;assert.equal(d.city,city.id);assert(!found.has(row[0]));assert.equal(hash().update(raw).digest('hex'),d.primaryPreviousRowSha256);found.set(row[0],{row,detail:d});}
      await rm(temp);
    }
  }}finally{await rm(work,{recursive:true,force:true});}
  assert.equal(found.size,batch.merged);return found;
}
function checkObservation(previous,current,raw,detail,batch){
  const before=previous[9],after=current[9],incoming=(after.observations??[]).filter(o=>o.sourceId===detail.sourceId);
  assert.equal(incoming.length,1);assert.deepEqual((after.observations??[]).filter(o=>o.sourceId!==detail.sourceId),before.observations??[]);
  const obs=incoming[0],variant=obs.variant;assert.equal(variant[0],current[0]);assert.equal(variant[9].cityAssignment.id,detail.city);assert.equal(obs.sourceFile,detail.sourceFile);assert.equal(obs.rawSha256,detail.rawSha256);
  assert.equal(hash().update(raw).digest('hex'),detail.primaryCurrentRowSha256);const key=verifySourceAndDecision(variant,batch);
  const stripped=row=>{const copy=structuredClone(row),m=copy[9];delete m.sourceType;delete m.isHidden;delete m.observations;if(m.extra){delete m.extra.hiddenAudit;delete m.extra.sdataResponseSha256;}return copy;};
  assert.deepEqual(stripped(current),stripped(previous),'A source observation must not replace canonical source, pose, coordinates, date, or original payload');
  assert.equal(categoryFor(previous),detail.previous.category);assert.equal(categoryFor(current),detail.current.category);
  if(key==='pending-evidence'){assert.equal(auditKey(current),auditKey(previous));assert.equal(categoryFor(current),categoryFor(previous));}
  else {assert.equal(auditKey(current),receiptKey[key]);assert.equal(current[9].sourceType,publicClass[key][0]);if(previous[9]?.extra?.hiddenAudit?.result!==current[9].extra.hiddenAudit.result){assert.deepEqual(after.extra.hiddenAudit.fields,variant[9].extra.hiddenAudit.fields);assert.equal(after.extra.sdataResponseSha256,variant[9].extra.sdataResponseSha256);}}
  return key;
}
async function main(){
  const [input,version,date,output,baseline,...rest]=process.argv.slice(2);
  assert(!rest.length && (!baseline||/^[0-9a-f]{40}$/.test(baseline)) && /^data\/imports\/intake-\d{4}\.json$/.test(input)&&/^\d+\.\d+\.\d+$/.test(version)&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&/^dist\/release-[a-zA-Z0-9_-]+$/.test(output),'Usage: stage_four_field_release.mjs data/imports/intake-MMDD.json VERSION YYYY-MM-DD dist/release-NEW [BASELINE_COMMIT]');
  const outputDir=path.resolve(root,output), dist=path.dirname(outputDir);assert.equal(await realpath(dist),dist);await mkdir(outputDir); // fresh only
  const dir=path.resolve(root,'data'), catalog=await json(path.join(dir,'catalog.json'));
  const batch=await json(path.resolve(root,input)), config=path.resolve(root,'config');
  const prior=await json(path.join(config,'reviews/hidden-four-field-audit.json'));
  const audit=await json(path.join(config,'streetview-audit.json')),notes=await json(path.join(config,'release-notes.json'));
  assert(batch.schemaVersion===1 && batch.evidence?.policy===policy && Number.isSafeInteger(batch.merged) && batch.merged>=0 && batch.duplicateInInput===0 && batch.archived===batch.added+batch.merged && batch.archived+batch.pendingCity===batch.original);
  assert.equal(catalog.total,batch.archive.after);assert.equal(catalog.total-batch.added,batch.archive.before);assert.equal(batch.archive.collections,catalog.collections.length);
  assert.equal(prior.policy,policy);assert.equal(prior.state,'verified');assert.equal(audit.policy,policy);validatePublicAudit(audit,batch.archive.before);
  assert.equal(notes.current.version,notes.releases[0].version);assert(!notes.releases.some(r=>r.version===version));assert(date>=notes.current.date);
  const oldPolicy=notes.releases[0].hiddenPolicy;
  assert.equal(oldPolicy.idsSha256,prior.idsSha256);assert.equal(oldPolicy.hiddenCount,prior.hiddenCount);assert.equal(prior.hiddenCount,audit.catalog.byCategory.hidden);
  const overlaps=await readPreviousPrimaries(baseline,batch,prior,audit,notes),seenMerged=new Set();
  const oldHash=hash(),nowHash=hash(),newIDs=[],newTimeIDs=[],cities={},newCounts=types(),mergedCounts=types(),oldVerdicts={},currentVerdicts={},seenCities=new Set();
  let total=0,shards=0,hiddenRemoved=0,existingHiddenGained=0,oldHiddenCount=0;
  for(const city of catalog.collections){
    assert(/^\d{6}$/.test(city.id)&&!seenCities.has(city.id));seenCities.add(city.id);
    const oldIDs=[],currentIDs=[],addedIDs=[],timeIDs=[],counts=types(),observed=types(),entry=batch.byCity[city.id];let cityRows=0;
    for(const [i,rel] of city.files.entries()){
      assert.equal(rel,`baidu/${city.id}/points-${String(i+1).padStart(3,'0')}.json`);const file=path.resolve(dir,rel);assert.equal(await realpath(file),file);assert((await lstat(file)).isFile());shards++;
      for await(const {row,raw} of streamRows(file)){
        cityRows++;
        const id=row[0],m=row[9],current=auditKey(row),overlap=overlaps.get(id);
        assert.equal(m?.isHidden===true,current==='confirmed',`Hidden flag/receipt mismatch: ${id}`);
        add(currentVerdicts,current);if(current==='confirmed')currentIDs.push(id);
        if(m?.extra?.sourceBatch===batch.batch){
          assert(entry&&!overlap,`Unexpected primary in ${city.id}`);assert.equal(m.cityAssignment.id,city.id);
          const key=verifySourceAndDecision(row,batch);add(counts,key);
          if(key==='hidden'){addedIDs.push(id);newIDs.push(id);}else if(key==='time-machine'){timeIDs.push(id);newTimeIDs.push(id);}
          continue;
        }
        const previous=overlap?.row??row,old=auditKey(previous);
        add(oldVerdicts,old);if(old==='confirmed')oldIDs.push(id);
        const fresh=m?.observations?.filter(o=>o.variant?.[9]?.extra?.sourceBatch===batch.batch);
        assert.equal(fresh?.length??0,overlap?1:0,`Unaccounted source occurrence: ${id}`);
        if(!overlap)continue;
        assert.equal(overlap.detail.city,city.id);assert(!seenMerged.has(id));seenMerged.add(id);
        const key=checkObservation(previous,row,raw,overlap.detail,batch);add(observed,key);
        if(old==='confirmed'&&current!=='confirmed')hiddenRemoved++;
        if(old!=='confirmed'&&current==='confirmed')existingHiddenGained++;
        if(old!==current||previous[9]?.sourceType!==m.sourceType){
          adjustCell(audit.catalog,oldCell(previous),-1);adjustCell(audit.catalog,oldCell(row),1);
        }
      }
    }
    total+=cityRows;assert.equal(cityRows,city.count);
    const oldDigest=idsDigest(oldIDs,oldHash),before=prior.cities[city.id];assert.equal(oldIDs.length,before?.count??0,city.id);if(before)assert.equal(oldDigest,before.idsSha256,city.id);oldHiddenCount+=oldIDs.length;
    if(entry){
      assert.equal(entry.after,city.count);assert.equal(entry.added,city.count-entry.before);assert.equal(sum(counts),entry.added);assert.deepEqual(counts,entry.verdicts);
      assert.equal(sum(observed),entry.merged);if(entry.mergedVerdicts)assert.deepEqual(observed,entry.mergedVerdicts);
      assert.equal(idsDigest(addedIDs),entry.addedHiddenIdsSha256);if(entry.addedTimeMachineIdsSha256)assert.equal(idsDigest(timeIDs),entry.addedTimeMachineIdsSha256);
    }else assert.equal(sum(observed)+sum(counts),0);
    for(const k of Object.keys(counts)){add(newCounts,k,counts[k]);add(mergedCounts,k,observed[k]);}
    const idsSha256=idsDigest(currentIDs,nowHash);if(currentIDs.length)cities[city.id]={count:currentIDs.length,idsSha256};
  }
  assert.equal(total,catalog.total);assert.equal(shards,batch.archive.shards);assert(Object.keys(batch.byCity).every(id=>seenCities.has(id)));
  assert(Object.keys(prior.cities).every(id=>seenCities.has(id)),'Prior hidden receipt contains a city absent from the archive');
  assert.equal(seenMerged.size,batch.merged);
  if(priorAggregatesMatchArchive(prior,batch.archive.before))assert.deepEqual(oldVerdicts,prior.verdicts);
  else console.warn('Prior audit receipt aggregate buckets did not cover the baseline archive; writing verified scan counts into the new receipt');
  assert.equal(oldHiddenCount,prior.hiddenCount,'Per-city hidden receipt counts do not reconcile to its national hidden count');
  const scannedPriorHiddenSha=oldHash.digest('hex');
  if(scannedPriorHiddenSha!==prior.idsSha256)console.warn('Prior national hidden-ID digest is stale; every city count and ID digest matched the archived receipt, so the full scan will replace it');
  assert.equal(sum(newCounts),batch.added);assert.deepEqual(newCounts,batch.evidence.addedVerdicts??batch.evidence.archivedVerdicts);assert.equal(idsDigest(newIDs),batch.addedHiddenIdsSha256);
  if(batch.addedTimeMachineIdsSha256)assert.equal(idsDigest(newTimeIDs),batch.addedTimeMachineIdsSha256);
  if(batch.evidence.mergedVerdicts)assert.deepEqual(mergedCounts,batch.evidence.mergedVerdicts);
  for(const k of Object.keys(newCounts))assert.equal(newCounts[k]+mergedCounts[k],batch.evidence.archivedVerdicts[k]);
  assert.equal(hiddenRemoved,batch.hiddenRemoved);assert.equal(currentVerdicts.confirmed,prior.hiddenCount+newCounts.hidden+existingHiddenGained-hiddenRemoved);
  const recentBatch={name:batch.source.name,sha256:batch.source.sha256,targetIdsSha256:batch.inputIdsSha256,decisionsSha256:batch.evidence.decisionsSha256,count:batch.original,verified:batch.evidence.verified,pending:batch.evidence.pending,rawResponseFiles:batch.evidence.rawResponseFiles,verdicts:batch.evidence.inputVerdicts};
  const recentBatches=[recentBatch,...(prior.recentBatches??[]).filter(item=>item.sha256!==recentBatch.sha256)].slice(0,8);
  const receipt={...prior,generatedAt:new Date().toISOString(),cities,idsSha256:nowHash.digest('hex'),hiddenCount:currentVerdicts.confirmed,verdicts:currentVerdicts,auditedTargets:total-currentVerdicts['no-audit'],recentBatches};
  audit.catalog.files=shards;audit.catalog.collections=seenCities.size;
  for(const[k,v] of Object.entries(newCounts))countIn(audit.catalog,k,publicClass[k][0],v);
  const uploads={rows:0,files:batch.members.length,bySource:{},byCategory:{},byStatus:{},byBasis:{},sourceByStatus:{}};
  for(const k of diagnosticKeys)uploads[k]=0;
  const inputCounts=types();for(const member of batch.members){assert.equal(member.sourceDiagnostics.sourceHidden,member.inputRecords);assert.equal(member.sourceDiagnostics.rows,member.inputRecords);for(const k of diagnosticKeys){const v=member.sourceDiagnostics[k];assert(Number.isSafeInteger(v)&&v>=0);uploads[k]+=v;}for(const [k,v]of Object.entries(member.verdicts)){assert(Object.hasOwn(inputCounts,k));add(inputCounts,k,v);countIn(uploads,k,'hidden',v);}}
  assert.deepEqual(inputCounts,batch.evidence.inputVerdicts);assert.equal(uploads.rows,batch.original);audit.uploads=uploads;
  validatePublicAudit(audit,total);assert.equal(audit.catalog.byCategory.hidden,receipt.hiddenCount);
  const changed=(batch.mergedObservations??[]).filter(d=>d.previous.category!==d.current.category);
  const changes=[`${batch.source.name} 共 ${uploads.files} 个来源文件、${n(batch.original)} 个唯一百度 panoid。${n(batch.added)} 个新主键按自身 BD-09 坐标归入 ${Object.values(batch.byCity).filter(c=>c.added>0).length} 城；${n(batch.merged)} 条追加到已有主键，不重复计点。${batch.pendingCity?`另有 ${n(batch.pendingCity)} 条未唯一命中城市面，保留原件和证据，不计入归档。`:'无城市待定记录。'}`,
     `新增主键的四字段结论：隐藏 ${n(newCounts.hidden)}、时光机 ${n(newCounts['time-machine'])}、字段混合 ${n(newCounts['unknown-mixed'])}、缺证 ${n(newCounts['pending-evidence'])}。记录保留在仓库归档；当前网站只展示数据报告，不托管任何街景点位分片。`,
    ...(changed.length?[`另有 ${n(changed.length)} 个既有主键按同 ID 成功响应更正分类，不计入上述新增：${changed.map(d=>`${batch.byCity[d.city].name} ${d.previous.category} → ${d.current.category}`).join('；')}。原件、坐标、日期及此前来源均保留。`]:[]),
    `归档合计 ${n(total)} 条、${seenCities.size} 个集合；${n(receipt.hiddenCount)} 条确认隐藏，已按归档实际城市核验 ID 指纹。该总量不是网站托管数量。`];
  const cityAdditions=Object.entries(batch.byCity).sort(([a],[b])=>a.localeCompare(b)).map(([id,{name,added,merged}])=>({id,name,added,merged}));
  const exact=batch.exactDuplicates??0,differing=batch.differingDuplicates??0;assert.equal(exact+differing,batch.merged);
  const release={version,date,title:`${batch.source.name.replace(/\.zip$/,'')} 街景采集包归档与四字段复核`,changes,importCounts:{packageRecords:batch.original,rawRecords:batch.archived,uniquePanoids:batch.added,existingIds:batch.merged,existingObservations:batch.merged,exactDuplicates:exact,differingDuplicates:differing,invalidRecords:0,pendingCity:batch.pendingCity,sourceFiles:uploads.files},cityAdditions,hiddenPolicy:{policy,hiddenCount:receipt.hiddenCount,idsSha256:receipt.idsSha256,reviewedTargets:receipt.auditedTargets,auditedAt:receipt.generatedAt}};
  const citiesWithAdditions=Object.values(batch.byCity).filter(c=>c.added>0).length;
  assert.equal(cityAdditions.reduce((a,c)=>a+c.added,0),batch.added);assert.equal(cityAdditions.reduce((a,c)=>a+c.merged,0),batch.merged);
  release.intakeReceipt={path:input,sha256:hash().update(await readFile(path.resolve(root,input))).digest('hex'),citiesWithAdditions};
  notes.releases.unshift(release);notes.current={version,date,highlights:changes.slice(0,2),hiddenPolicy:receipt};
  for(const[name,doc]of Object.entries({'hidden-four-field-audit.json':receipt,'streetview-audit.json':audit,'release-notes.json':notes}))await writeFile(path.join(outputDir,name),JSON.stringify(doc,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({version,total,shards,collections:seenCities.size,added:batch.added,merged:batch.merged,newPrimaryVerdicts:newCounts,mergedSourceVerdicts:mergedCounts,archivedInputVerdicts:batch.evidence.archivedVerdicts,hiddenCount:receipt.hiddenCount,reviewedTargets:receipt.auditedTargets,output},null,2));
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.stack);process.exitCode=1;});
